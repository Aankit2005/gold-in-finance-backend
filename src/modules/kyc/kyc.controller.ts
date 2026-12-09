import { Body, Controller, Get, HttpCode, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/auth.decorators';
import { SubmitKycDto } from './dto/kyc.dto';
import { UploadKycDocumentDto } from './dto/kyc-document.dto';
import { KycService, MAX_KYC_FILE_BYTES } from './kyc.service';

@ApiTags('kyc')
@ApiBearerAuth()
@Controller('kyc')
export class KycController {
  constructor(private readonly kyc: KycService) {}

  @Post()
  submit(@CurrentUser() user: AuthUser, @Body() dto: SubmitKycDto) {
    return this.kyc.submit(user.sub, dto);
  }

  /** multipart/form-data: text field "type" (ID_FRONT | ID_BACK | SELFIE) + file field "file" (JPEG/PNG, max 5 MB). */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('documents')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_KYC_FILE_BYTES, files: 1 } }))
  uploadDocument(@CurrentUser() user: AuthUser, @Body() dto: UploadKycDocumentDto, @UploadedFile() file?: Express.Multer.File) {
    return this.kyc.uploadDocument(user.sub, dto.type, file);
  }

  @Get('documents')
  documents(@CurrentUser() user: AuthUser) {
    return this.kyc.listMine(user.sub);
  }

  @Get()
  mine(@CurrentUser() user: AuthUser) {
    return this.kyc.mine(user.sub);
  }
}
