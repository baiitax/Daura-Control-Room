import type { Pool } from 'pg';
import type {
  IncidentDto,
  IncidentSeverity,
  IncidentStatus,
} from '@daura/shared-types';

interface IncidentRow {
  id: string;
  category: string;
  severity: IncidentSeverity;
  status: IncidentStatus;
  pu_code: string | null;
  ward_code: string | null;
  lga_code: string | null;
  reporter_name: string;
  channel: string;
  description: string;
  gps_lat: number | null;
  gps_lng: number | null;
  media_file_keys: string[] | null;
  assigned_to_name: string | null;
  assigned_to_phone: string | null;
  opened_at: Date;
  dispatched_at: Date | null;
  resolved_at: Date | null;
}

const INCIDENT_SELECT = `
  SELECT i.id, i.category::text AS category, i.severity::text AS severity,
         i.status::text AS status, i.pu_code,
         w.code AS ward_code, l.code AS lga_code,
         COALESCE(u.full_name, 'UNKNOWN SENDER') AS reporter_name,
         i.channel::text AS channel, i.description,
         i.gps_lat, i.gps_lng, i.media_file_keys,
         a.full_name AS assigned_to_name, a.phone_e164 AS assigned_to_phone,
         i.opened_at, i.dispatched_at, i.resolved_at
    FROM incidents i
    LEFT JOIN wards w  ON w.id = i.ward_id
    LEFT JOIN lgas l   ON l.id = i.lga_id
    LEFT JOIN users u  ON u.id = i.reporter_user_id
    LEFT JOIN users a  ON a.id = i.assigned_to`;

/**
 * Load one incident as an `IncidentDto`, resolving `where` on either the
 * primary key or the gateway `client_event_id`. Media keys are returned
 * alongside fresh 15-minute signed preview URLs (FR-5.3 — never public).
 */
export async function loadIncidentDto(
  pool: Pool,
  value: string,
  where: 'id' | 'client_event_id' = 'id',
  presign?: (key: string) => Promise<string>,
): Promise<IncidentDto | null> {
  const { rows } = await pool.query<IncidentRow>(
    `${INCIDENT_SELECT} WHERE i.${where} = $1`,
    [value],
  );
  const row = rows[0];
  if (!row) return null;

  const mediaKeys = (row.media_file_keys ?? []).slice(0, 6);
  const mediaUrls: string[] = [];
  if (presign) {
    for (const key of mediaKeys) {
      try {
        mediaUrls.push(await presign(key));
      } catch {
        // A missing/evicted object must not break the board feed.
      }
    }
  }

  return {
    id: row.id,
    category: row.category as IncidentDto['category'],
    severity: row.severity,
    status: row.status,
    pu_code: row.pu_code,
    ward_code: row.ward_code,
    lga_code: row.lga_code,
    reporter_name: row.reporter_name,
    channel: row.channel as IncidentDto['channel'],
    description: row.description,
    gps_lat: row.gps_lat,
    gps_lng: row.gps_lng,
    media_keys: mediaKeys,
    media_urls: mediaUrls,
    assigned_to_name: row.assigned_to_name,
    assigned_to_phone: row.assigned_to_phone,
    opened_at: row.opened_at.toISOString(),
    dispatched_at: row.dispatched_at ? row.dispatched_at.toISOString() : null,
    resolved_at: row.resolved_at ? row.resolved_at.toISOString() : null,
  };
}

/**
 * Rooms an incident event fans out to (TRD §3.1): the zone incident desk plus
 * the owning LGA and ward rooms for scoped viewers. Keys mirror the socket
 * room naming (`lga:20-10`).
 */
export function incidentFanoutRooms(payload: {
  lga_code?: unknown;
  ward_code?: unknown;
}): string[] {
  const rooms = ['desk:incidents'];
  if (typeof payload.lga_code === 'string' && payload.lga_code) {
    rooms.push(`lga:${payload.lga_code.replace('/', '-')}`);
  }
  if (typeof payload.ward_code === 'string' && payload.ward_code) {
    rooms.push(`ward:${payload.ward_code.replace(/\//g, '-')}`);
  }
  return rooms;
}
