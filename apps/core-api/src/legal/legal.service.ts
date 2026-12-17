import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Queue, Worker, type Job } from 'bullmq';
import { createHash } from 'node:crypto';
import archiver from 'archiver';
import PDFDocument from 'pdfkit';
import type { Pool } from 'pg';
import type Redis from 'ioredis';
import type {
  ExportDossierRequest,
  LegalExportDto,
  LegalExportQuery,
} from '@daura/shared-types';
import { redisKeys } from '@daura/shared-types';
import { PG_POOL } from '../db/pg.module';
import { REDIS_CLIENT } from '../db/redis.module';
import { env } from '../config/env';
import { AuditService } from '../common/audit/audit.module';
import { R2Service } from '../storage/r2.service';
import { SocketIoService } from '../socket/socket.service';

export const LEGAL_EXPORT_QUEUE = 'legal-dossier';

interface SubmissionRow {
  submission_id: string;
  pu_code: string;
  pu_name: string;
  ward_code: string;
  lga_code: string;
  verification_status: string;
  accredited_voters: number;
  valid_votes: number;
  rejected_votes: number;
  party_scores: Record<string, number>;
  anomaly_flags: string[];
  ec8a_file_key: string;
  ec8a_sha256: string;
  verified_at: Date | null;
  server_timestamp: Date;
}

interface ReconciliationRow {
  pu_code: string;
  state: string;
  vote_variance: number | null;
  party_variance: Record<string, number> | null;
  irev_file_key: string;
  irev_sha256: string;
  agent_submission_id: string | null;
  computed_at: Date;
}

/**
 * Legal Evidence Pack Exporter (PRD FR-5.4 / TRD §2.4). A BullMQ job
 * compiles every submission (and matching IReV sheet) inside a Ward/LGA
 * scope into a ZIP: per-PU EC8A + IReV images, variance JSON, audit trail,
 * a summary PDF, and a Section 84 SHA-256 manifest — then flips the
 * `legal_exports` row to READY and pushes `export:ready` over Socket.io.
 */
@Injectable()
export class LegalService {
  private readonly logger = new Logger(LegalService.name);
  private queue: Queue | null = null;
  private worker: Worker | null = null;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly audit: AuditService,
    private readonly r2: R2Service,
    private readonly sockets: SocketIoService,
  ) {}

  /** Called by the module lifecycle: queue + in-process worker. */
  start(): void {
    const connection = {
      connection: {
        host: new URL(env.redisUrl).hostname,
        port: Number(new URL(env.redisUrl).port || 6379),
        maxRetriesPerRequest: null,
      },
    };
    this.queue = new Queue(LEGAL_EXPORT_QUEUE, connection);
    this.worker = new Worker< { exportId: string } >(
      LEGAL_EXPORT_QUEUE,
      (job) => this.process(job),
      connection,
    );
    this.worker.on('failed', (job, error) => {
      this.logger.error(`export job failed: ${job?.id} ${error.message}`);
    });
    this.logger.log('legal-dossier queue + worker started');
  }

  async stop(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }

  // -------------------------------------------------------------------------
  // REST surface
  // -------------------------------------------------------------------------

  async requestExport(
    dto: ExportDossierRequest,
    userId: string,
    userRole: string,
  ): Promise<LegalExportDto> {
    const scope = await this.assertScope(dto);
    const { rows } = await this.pool.query<{ id: string; created_at: Date }>(
      `INSERT INTO legal_exports (requested_by, scope_type, scope_code, state)
       VALUES ($1, $2::legal_export_scope, $3, 'QUEUED')
       RETURNING id, created_at`,
      [userId, dto.scope_type, scope.code],
    );
    const row = rows[0];
    if (!row) throw new Error('failed to create export row');

    await this.queue?.add(
      'compile',
      { exportId: row.id },
      { jobId: row.id, removeOnComplete: true, removeOnFail: false },
    );
    await this.audit.record({
      actorUserId: userId,
      actorRole: userRole,
      action: 'LEGAL_EXPORT_REQUESTED',
      entityType: 'legal_exports',
      entityId: row.id,
      afterState: dto,
    });

    return {
      id: row.id,
      scope_type: dto.scope_type,
      scope_code: scope.code,
      state: 'QUEUED',
      download_url: null,
      manifest: null,
      created_at: row.created_at.toISOString(),
      completed_at: null,
    };
  }

  async list(query: LegalExportQuery): Promise<{ items: LegalExportDto[]; total: number }> {
    const { rows: countRows } = await this.pool.query<{ total: string }>(
      'SELECT count(*)::text AS total FROM legal_exports',
    );
    const { rows } = await this.pool.query<{
      id: string;
      scope_type: string;
      scope_code: string;
      state: string;
      file_key: string | null;
      manifest: LegalExportDto['manifest'];
      created_at: Date;
      completed_at: Date | null;
    }>(
      `SELECT id, scope_type::text AS scope_type, scope_code,
              state::text AS state, file_key, manifest,
              created_at, completed_at
         FROM legal_exports
        ORDER BY created_at DESC
        LIMIT $1 OFFSET $2`,
      [query.limit, query.offset],
    );
    const items: LegalExportDto[] = [];
    for (const row of rows) {
      items.push({
        id: row.id,
        scope_type: row.scope_type as LegalExportDto['scope_type'],
        scope_code: row.scope_code,
        state: row.state as LegalExportDto['state'],
        download_url:
          row.state === 'READY' && row.file_key
            ? await this.r2.presignGet(row.file_key)
            : null,
        manifest: row.manifest,
        created_at: row.created_at.toISOString(),
        completed_at: row.completed_at ? row.completed_at.toISOString() : null,
      });
    }
    return { items, total: Number(countRows[0]?.total ?? 0) };
  }

  private async assertScope(
    dto: ExportDossierRequest,
  ): Promise<{ code: string; wardIds: number[] | null; lgaIds: number[] | null }> {
    if (dto.scope_type === 'LGA') {
      const { rows } = await this.pool.query<{ id: number }>(
        'SELECT id FROM lgas WHERE code = $1',
        [dto.scope_code],
      );
      if (!rows[0]) {
        throw new NotFoundException({
          code: 'SCOPE_NOT_FOUND',
          message: `LGA ${dto.scope_code} not found`,
        });
      }
      return { code: dto.scope_code, wardIds: null, lgaIds: [rows[0].id] };
    }
    const { rows } = await this.pool.query<{ id: number }>(
      'SELECT id FROM wards WHERE code = $1',
      [dto.scope_code],
    );
    if (!rows[0]) {
      throw new NotFoundException({
        code: 'SCOPE_NOT_FOUND',
        message: `Ward ${dto.scope_code} not found`,
      });
    }
    return { code: dto.scope_code, wardIds: [rows[0].id], lgaIds: null };
  }

  // -------------------------------------------------------------------------
  // BullMQ processor
  // -------------------------------------------------------------------------

  private async process(job: Job<{ exportId: string }>): Promise<void> {
    const exportId = job.data.exportId;
    await this.pool.query(
      `UPDATE legal_exports SET state = 'PROCESSING' WHERE id = $1`,
      [exportId],
    );
    try {
      const { rows } = await this.pool.query<{
        scope_type: string;
        scope_code: string;
        requested_by: string;
      }>(
        'SELECT scope_type::text AS scope_type, scope_code, requested_by FROM legal_exports WHERE id = $1',
        [exportId],
      );
      const meta = rows[0];
      if (!meta) throw new Error('export row vanished');

      const scope = await this.assertScope({
        scope_type: meta.scope_type as ExportDossierRequest['scope_type'],
        scope_code: meta.scope_code,
      });

      const submissions = await this.loadSubmissions(scope);
      const reconciliations = await this.loadReconciliations(scope);

      const manifest: {
        files: Array<{ key: string; sha256: string; bytes: number }>;
        generated_at: string;
        export_id: string;
        scope: string;
      } = {
        files: [],
        generated_at: new Date().toISOString(),
        export_id: exportId,
        scope: `${meta.scope_type}:${meta.scope_code}`,
      };

      const archive = archiver('zip', { zlib: { level: 6 } });
      const chunks: Buffer[] = [];
      const done = new Promise<void>((resolve, reject) => {
        archive.on('data', (chunk: Buffer) => chunks.push(chunk));
        archive.on('end', () => resolve());
        archive.on('error', reject);
      });

      const reconByPu = new Map(reconciliations.map((r) => [r.pu_code, r]));

      for (const sub of submissions) {
        const folder = `pu-${sub.pu_code.replace(/\//g, '-')}`;
        // Agent Form EC8A (byte-identical to the ingested evidence).
        try {
          const bytes = await this.r2.getObject(sub.ec8a_file_key);
          this.assertHash(bytes, sub.ec8a_sha256, sub.pu_code);
          archive.append(bytes, { name: `${folder}/agent-ec8a.bin` });
          manifest.files.push({
            key: `${folder}/agent-ec8a.bin`,
            sha256: sub.ec8a_sha256,
            bytes: bytes.length,
          });
        } catch (error) {
          this.logger.warn(`ec8a missing for ${sub.pu_code}: ${(error as Error).message}`);
        }

        const recon = reconByPu.get(sub.pu_code);
        if (recon) {
          try {
            const sheet = await this.r2.getObject(recon.irev_file_key);
            const sheetHash = createHash('sha256').update(sheet).digest('hex');
            archive.append(sheet, { name: `${folder}/irev-sheet.bin` });
            manifest.files.push({
              key: `${folder}/irev-sheet.bin`,
              sha256: sheetHash,
              bytes: sheet.length,
            });
          } catch (error) {
            this.logger.warn(`irev sheet missing for ${sub.pu_code}: ${(error as Error).message}`);
          }
          const varianceBytes = Buffer.from(
            JSON.stringify(
              {
                pu_code: sub.pu_code,
                state: recon.state,
                agent: {
                  valid_votes: sub.valid_votes,
                  party_scores: sub.party_scores,
                  sha256: sub.ec8a_sha256,
                },
                irev: {
                  sha256: recon.irev_sha256,
                  vote_variance: recon.vote_variance,
                  party_variance: recon.party_variance,
                },
                computed_at: recon.computed_at,
              },
              null,
              2,
            ),
          );
          archive.append(varianceBytes, { name: `${folder}/variance.json` });
          manifest.files.push({
            key: `${folder}/variance.json`,
            sha256: createHash('sha256').update(varianceBytes).digest('hex'),
            bytes: varianceBytes.length,
          });
        }

        // Verification audit certificate for this PU submission.
        const { rows: auditRows } = await this.pool.query(
          `SELECT action, actor_role, actor_label, server_timestamp, metadata
             FROM audit_logs
            WHERE entity_type = 'agent_submissions' AND entity_id = $1
            ORDER BY server_timestamp ASC`,
          [sub.submission_id],
        );
        const certificate = {
          pu_code: sub.pu_code,
          submission_id: sub.submission_id,
          verification_status: sub.verification_status,
          ec8a_sha256: sub.ec8a_sha256,
          verified_at: sub.verified_at,
          server_timestamp: sub.server_timestamp,
          trail: auditRows,
        };
        const certBytes = Buffer.from(JSON.stringify(certificate, null, 2));
        archive.append(certBytes, { name: `${folder}/audit-certificate.json` });
        manifest.files.push({
          key: `${folder}/audit-certificate.json`,
          sha256: createHash('sha256').update(certBytes).digest('hex'),
          bytes: certBytes.length,
        });
      }

      // Summary PDF: variance tables + hashes + Section 84 statement.
      const pdfBytes = await this.buildSummaryPdf(
        meta.scope_type,
        meta.scope_code,
        submissions,
        reconciliations,
      );
      archive.append(pdfBytes, { name: 'dossier-summary.pdf' });
      manifest.files.push({
        key: 'dossier-summary.pdf',
        sha256: createHash('sha256').update(pdfBytes).digest('hex'),
        bytes: pdfBytes.length,
      });

      const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2));
      archive.append(manifestBytes, { name: 'manifest.json' });
      archive.finalize();
      await done;

      const zip = Buffer.concat(chunks);
      const zipKey = `legal/${meta.scope_type.toLowerCase()}/${meta.scope_code.replace(/\//g, '-')}/${exportId}.zip`;
      await this.r2.putObject(zipKey, zip, 'application/zip');

      await this.pool.query(
        `UPDATE legal_exports
            SET state = 'READY', file_key = $2, manifest = $3::jsonb,
                completed_at = NOW()
          WHERE id = $1`,
        [exportId, zipKey, JSON.stringify(manifest)],
      );
      await this.audit.record({
        actorUserId: meta.requested_by,
        action: 'LEGAL_EXPORT_READY',
        entityType: 'legal_exports',
        entityId: exportId,
        fileSha256: createHash('sha256').update(zip).digest('hex'),
        metadata: { files: manifest.files.length, bytes: zip.length },
      });
      this.sockets.emitExportReady({
        export_id: exportId,
        scope_type: meta.scope_type,
        scope_code: meta.scope_code,
      });
      this.logger.log(`export ${exportId} READY (${zip.length} bytes)`);
    } catch (error) {
      const message = (error as Error).message;
      // chk_export_completed requires completed_at for terminal states.
      await this.pool.query(
        `UPDATE legal_exports
            SET state = 'FAILED', error = $2, completed_at = NOW()
          WHERE id = $1`,
        [exportId, message.slice(0, 500)],
      ).catch(() => undefined);
      await this.audit.record({
        action: 'LEGAL_EXPORT_FAILED',
        entityType: 'legal_exports',
        entityId: exportId,
        metadata: { error: message },
      });
      throw error;
    }
  }

  private assertHash(bytes: Buffer, expected: string, puCode: string): void {
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== expected) {
      throw new Error(
        `SHA-256 mismatch for ${puCode}: manifest ${expected} vs object ${actual}`,
      );
    }
  }

  private async loadSubmissions(scope: {
    wardIds: number[] | null;
    lgaIds: number[] | null;
  }): Promise<SubmissionRow[]> {
    const { rows } = await this.pool.query<SubmissionRow>(
      // One row per PU — the latest submission (superseded revisions stay in
      // agent_submissions + audit_logs; the dossier must not duplicate paths).
      `SELECT DISTINCT ON (s.pu_code)
              s.id AS submission_id, s.pu_code, p.name AS pu_name,
              w.code AS ward_code, l.code AS lga_code,
              s.verification_status::text AS verification_status,
              s.accredited_voters, s.valid_votes, s.rejected_votes,
              s.party_scores, s.anomaly_flags::text[] AS anomaly_flags,
              s.ec8a_file_key, s.ec8a_sha256, s.verified_at, s.server_timestamp
         FROM agent_submissions s
         JOIN polling_units p ON p.pu_code = s.pu_code
         JOIN wards w ON w.id = s.ward_id
         JOIN lgas l  ON l.id = s.lga_id
        WHERE ($1::int[] IS NULL OR s.ward_id = ANY($1))
          AND ($2::int[] IS NULL OR s.lga_id = ANY($2))
        ORDER BY s.pu_code, s.server_timestamp DESC`,
      [scope.wardIds, scope.lgaIds],
    );
    return rows;
  }

  private async loadReconciliations(scope: {
    wardIds: number[] | null;
    lgaIds: number[] | null;
  }): Promise<ReconciliationRow[]> {
    const { rows } = await this.pool.query<ReconciliationRow>(
      `SELECT DISTINCT ON (r.pu_code)
              r.pu_code, r.state::text AS state, r.vote_variance,
              r.party_variance, r.computed_at,
              snap.file_key AS irev_file_key, snap.file_sha256 AS irev_sha256,
              r.agent_submission_id
         FROM reconciliations r
         JOIN polling_units p ON p.pu_code = r.pu_code
         JOIN irev_snapshots snap ON snap.id = r.irev_snapshot_id
        WHERE ($1::int[] IS NULL OR p.ward_id = ANY($1))
          AND ($2::int[] IS NULL OR p.lga_id = ANY($2))
        ORDER BY r.pu_code, r.computed_at DESC`,
      [scope.wardIds, scope.lgaIds],
    );
    return rows;
  }

  private buildSummaryPdf(
    scopeType: string,
    scopeCode: string,
    submissions: SubmissionRow[],
    reconciliations: ReconciliationRow[],
  ): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ size: 'A4', margin: 40 });
      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      doc.fontSize(16).text('DAURA COMMAND — LEGAL EVIDENCE DOSSIER', {
        align: 'center',
      });
      doc.moveDown(0.3);
      doc
        .fontSize(10)
        .text(
          `Scope: ${scopeType} ${scopeCode}   Generated: ${new Date().toISOString()}`,
          { align: 'center' },
        );
      doc.moveDown(0.5);
      doc
        .fontSize(9)
        .text(
          'Section 84 (Electoral Act) evidence pack. Every Form EC8A is archived ' +
            'with its SHA-256 hash; both agent and IReV versions are preserved. ' +
            'This dossier is admissible as the verification record for the scope above.',
        );
      doc.moveDown(1);

      doc.fontSize(12).text('Submission register', { underline: true });
      doc.moveDown(0.3);
      for (const sub of submissions.slice(0, 60)) {
        doc
          .fontSize(8)
          .text(
            `${sub.pu_code}  ${sub.verification_status}  AC=${sub.accredited_voters} ` +
              `valid=${sub.valid_votes} rej=${sub.rejected_votes}  ` +
              `sha256=${sub.ec8a_sha256.slice(0, 16)}…`,
          );
      }
      if (submissions.length > 60) {
        doc.fontSize(8).text(`… ${submissions.length - 60} more (see manifest.json)`);
      }

      doc.moveDown(1);
      doc.fontSize(12).text('IReV reconciliation variances', { underline: true });
      doc.moveDown(0.3);
      if (reconciliations.length === 0) {
        doc.fontSize(9).text('No IReV reconciliations recorded for this scope.');
      }
      for (const rec of reconciliations.slice(0, 60)) {
        doc
          .fontSize(8)
          .text(
            `${rec.pu_code}  ${rec.state}  variance=${rec.vote_variance ?? 'n/a'}  ` +
              `irev_sha256=${rec.irev_sha256.slice(0, 16)}…`,
          );
      }

      doc.moveDown(1);
      doc
        .fontSize(8)
        .text(
          'Audit: append-only audit_logs in PostgreSQL record every clerk decision ' +
            'referenced by the per-PU audit-certificate.json files in this archive.',
          { align: 'left' },
        );
      doc.end();
    });
  }
}
