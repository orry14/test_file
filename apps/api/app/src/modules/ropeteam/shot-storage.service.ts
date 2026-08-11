import { Injectable, Logger } from '@nestjs/common';
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { AppConfigService } from '../config/config.service.js';
import type { SessionShot } from './ropeteam.types.js';

/**
 * Build screenshots in Cloudflare R2.
 *
 * The bucket is PRIVATE — no public r2.dev URL, no custom domain. Reads hand
 * out short-lived presigned URLs, minted only for a caller who already passed
 * the same visibility check that gates the rest of that member's data. So the
 * image is exactly as reachable as the report it sits in, and a leaked URL
 * expires on its own.
 *
 * Unconfigured (local dev, and the first release) this whole service is inert:
 * `configured` is false, ingest keeps storing the base64 inline, and nothing
 * else changes. That fallback is what lets the desktop and web ship ahead of
 * the bucket existing.
 */
@Injectable()
export class ShotStorageService {
  private readonly logger = new Logger(ShotStorageService.name);
  private client: S3Client | null = null;

  constructor(private readonly cfg: AppConfigService) {}

  get configured(): boolean {
    return this.cfg.r2.configured;
  }

  private s3(): S3Client {
    if (this.client) return this.client;
    const { endpoint, accessKeyId, secretAccessKey } = this.cfg.r2;
    // R2 ignores region but the SDK demands one; 'auto' is Cloudflare's own
    // documented placeholder.
    this.client = new S3Client({
      region: 'auto',
      endpoint,
      credentials: { accessKeyId, secretAccessKey },
    });
    this.logger.log('R2 shot storage initialised');
    return this.client;
  }

  /**
   * Object key for a shot. Scoped by org and member so an offboarding sweep
   * can delete by prefix, and carrying the capture timestamp so a re-capture
   * on the same session writes a new object rather than racing the old one.
   */
  key(orgId: string, memberId: string, sessionId: string, ts: string): string {
    const safe = (s: string): string => s.replace(/[^\w.-]/g, '_').slice(0, 80);
    return `shots/${safe(orgId)}/${safe(memberId)}/${safe(sessionId)}-${safe(ts)}.jpg`;
  }

  /**
   * Upload a data-URL shot and return the stored form (key, no bytes). Returns
   * null on any failure — a screenshot is the least important thing in the
   * payload and must never fail an ingest that also carries real work.
   */
  async put(key: string, dataUrl: string): Promise<SessionShot['key'] | null> {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return null;
    const contentType = dataUrl.slice(5, dataUrl.indexOf(';'));
    const body = Buffer.from(dataUrl.slice(comma + 1), 'base64');
    if (!body.length) return null;
    try {
      await this.s3().send(
        new PutObjectCommand({
          Bucket: this.cfg.r2.bucket,
          Key: key,
          Body: body,
          ContentType: contentType || 'image/jpeg',
          // Immutable by construction — the key carries the capture timestamp.
          CacheControl: 'private, max-age=31536000, immutable',
        }),
      );
      return key;
    } catch (e) {
      this.logger.warn(`shot upload failed (${key}): ${(e as Error).message}`);
      return null;
    }
  }

  /** A signed GET, valid long enough to render a page and no longer. */
  async presign(key: string, ttlSeconds = 900): Promise<string | null> {
    try {
      return await getSignedUrl(
        this.s3(),
        new GetObjectCommand({ Bucket: this.cfg.r2.bucket, Key: key }),
        { expiresIn: ttlSeconds },
      );
    } catch (e) {
      this.logger.warn(`shot presign failed (${key}): ${(e as Error).message}`);
      return null;
    }
  }

  /**
   * Delete objects whose sessions are gone — retraction, the history floor, a
   * purge, or simply ageing past MAX_SESSIONS_KEPT. Best-effort and batched;
   * a failure here leaves an orphan object, never a broken request.
   */
  async remove(keys: string[]): Promise<void> {
    const unique = [...new Set(keys.filter(Boolean))];
    if (!unique.length || !this.configured) return;
    try {
      for (let i = 0; i < unique.length; i += 1000) {
        await this.s3().send(
          new DeleteObjectsCommand({
            Bucket: this.cfg.r2.bucket,
            Delete: { Objects: unique.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true },
          }),
        );
      }
    } catch (e) {
      this.logger.warn(`shot delete failed (${unique.length} keys): ${(e as Error).message}`);
    }
  }
}
