import { Module } from '@nestjs/common';
import { KycController } from './kyc.controller';
import { FileStorage } from './file-storage';
import { CloudinaryStorage } from './cloudinary-storage';
import { KycService } from './kyc.service';

@Module({
  controllers: [KycController],
  providers: [
    KycService,
    CloudinaryStorage,
    { provide: FileStorage, useClass: CloudinaryStorage },
  ],
  exports: [KycService],
})
export class KycModule {}
