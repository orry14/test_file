import {
  BlobServiceClient,
  BlobSASPermissions,
  generateBlobSASQueryParameters,
  StorageSharedKeyCredential,
} from '@azure/storage-blob';
import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { extension as mimeExtension } from 'mime-types';
import { v4 as uuidv4 } from 'uuid';
import { AppConfigService } from '../config/config.service.js';

/**
 * Azure Blob uploads for twin media. We host the photo/voice here and hand
 * Omniagent a time-boxed SAS URL — its `POST /public/digital-twins` takes URLs,
 * not file bytes.
 *
 * Config: container name in coder.json (`storage.containerName`); the account
 * connection string in `process.env.BLOB_CONNECTION_STRING` (secret). Mirrors
 * connect-api's BlobService, trimmed to buffer-upload + SAS.
 */
@Injectable()
export class BlobService {
  private readonly logger = new Logger(BlobService.name);
  private client: BlobServiceClient | null = null;
  private credential: StorageSharedKeyCredential | null = null;
  private containerReady = false;

  constructor(private readonly cfg: AppConfigService) {}

  isConfigured(): boolean {
    return this.cfg.isStorageConfigured();
  }

  private ensureClient(): BlobServiceClient {
    if (this.client) return this.client;
    const connectionString = process.env.BLOB_CONNECTION_STRING;
    if (!connectionString || !this.cfg.storage.containerName) {
      throw new ServiceUnavailableException(
        'Blob storage is not configured — set storage.containerName in coder.json ' +
          'and BLOB_CONNECTION_STRING in the environment.',
      );
    }
    this.client = BlobServiceClient.fromConnectionString(connectionString);
    // Extract the shared key so we can sign SAS URLs (local + shared-key auth).
    const key = /AccountKey=([^;]+)/.exec(connectionString)?.[1];
    const name = /AccountName=([^;]+)/.exec(connectionString)?.[1];
    if (key && name) this.credential = new StorageSharedKeyCredential(name, key);
    return this.client;
  }

  /**
   * Upload a buffer and return a 24h read-only SAS URL. `folder` groups files
   * (e.g. 'twin-photos'); the blob name is uniquified so uploads never clash.
   */
  async uploadBuffer(buffer: Buffer, contentType: string, folder: string): Promise<string> {
    const container = this.ensureClient().getContainerClient(this.cfg.storage.containerName);
    // First use bootstraps the container. Private (no public access) — reads go
    // through the signed SAS URL we return, so the account key never leaks.
    if (!this.containerReady) {
      await container.createIfNotExists();
      this.containerReady = true;
    }
    const ext = mimeExtension(contentType) || 'bin';
    const blobName = `${folder}/${uuidv4()}.${ext}`;
    const blob = container.getBlockBlobClient(blobName);

    await blob.upload(buffer, buffer.length, {
      blobHTTPHeaders: { blobContentType: contentType },
    });

    return this.sasUrl(blob.url, blobName);
  }

  /** Read-only SAS URL for an already-uploaded blob (or unsigned URL if no key). */
  private sasUrl(blobUrl: string, blobName: string): string {
    if (!this.credential) {
      this.logger.warn('No shared key available — returning unsigned blob URL');
      return blobUrl;
    }
    const startsOn = new Date();
    const expiresOn = new Date(startsOn.valueOf() + 24 * 60 * 60 * 1000);
    const sas = generateBlobSASQueryParameters(
      {
        containerName: this.cfg.storage.containerName,
        blobName,
        permissions: BlobSASPermissions.parse('r'),
        startsOn,
        expiresOn,
      },
      this.credential,
    ).toString();
    return `${blobUrl}?${sas}`;
  }
}
