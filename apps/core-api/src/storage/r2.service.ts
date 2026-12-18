import { Global, Injectable, Module } from '@nestjs/common';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHash } from 'node:crypto';
import { env } from '../config/env';

/**
 * Private Cloudflare R2 / MinIO client (TRD §1.1 — zero public reads;
 * every access is a time-limited presigned URL or an authenticated server
 * fetch). The server hashes the object itself at commit time so the stored
 * SHA-256 reflects the bytes that actually landed in the bucket.
 */
@Injectable()
export class R2Service {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor() {
    const { endpoint, region, accessKeyId, secretAccessKey, forcePathStyle } =
      env.s3;
    if (!endpoint || !accessKeyId || !secretAccessKey) {
      throw new Error(
        'S3/R2 storage is not configured (S3_ENDPOINT, S3_ACCESS_KEY, S3_SECRET_ACCESS_KEY)',
      );
    }
    this.client = new S3Client({
      region,
      endpoint,
      forcePathStyle,
      credentials: { accessKeyId, secretAccessKey },
    });
    this.bucket = env.s3.bucket;
  }

  /** 5-minute presigned PUT so the PWA uploads bytes past API memory (TRD §2.3). */
  async presignPut(key: string, contentType: string): Promise<string> {
    return getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
      }),
      { expiresIn: env.presignTtlSec },
    );
  }

  /** 15-minute presigned GET for clerk/legal inspection (never public). */
  async presignGet(key: string): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      { expiresIn: env.signedUrlTtlSec },
    );
  }

  /** Full object bytes — SEC-02 magic-byte probe. Only called after the
   *  Content-Length cap, so the read is bounded by MAX_EC8A_BYTES. */
  async getObjectBytes(key: string): Promise<Buffer> {
    const res = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    const body = res.Body;
    if (!body) return Buffer.alloc(0);
    return Buffer.from(await body.transformToByteArray());
  }

  /** Content-Length probe — lets commit reject oversized uploads BEFORE
   *  buffering the object (SEC-02 red-team: hashObject DoS). */
  async headObject(key: string): Promise<{ contentLength: number }> {
    const res = await this.client.send(
      new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    return { contentLength: res.ContentLength ?? 0 };
  }

  /** Sweep an oversized/abused object at commit time. */
  async deleteObject(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Fetch the object and return `{ bytes, sha256 }`. Used at result commit so
   * the evidence hash is computed server-side over the stored object.
   */
  async hashObject(key: string): Promise<{ bytes: number; sha256: string }> {
    const res = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    const bytes = await res.Body?.transformToByteArray();
    if (!bytes) {
      throw new Error(`object ${key} has no body`);
    }
    return {
      bytes: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  }

  /** Store arbitrary bytes (used when a photo arrives after an SMS tally). */
  /** Full object download (legal dossier compilation — server-side only). */
  async getObject(key: string): Promise<Buffer> {
    const result = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    const bytes = await result.Body?.transformToByteArray();
    if (!bytes) throw new Error(`object empty: ${key}`);
    return Buffer.from(bytes);
  }

  async putObject(
    key: string,
    body: Uint8Array | string,
    contentType: string,
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }
}

@Global()
@Module({ providers: [R2Service], exports: [R2Service] })
export class R2Module {}
