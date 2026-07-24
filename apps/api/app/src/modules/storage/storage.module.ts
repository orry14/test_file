import { Global, Module } from '@nestjs/common';
import { BlobService } from './blob.service.js';

/** Azure Blob uploads (twin media). Global so any module can inject BlobService. */
@Global()
@Module({
  providers: [BlobService],
  exports: [BlobService],
})
export class StorageModule {}
