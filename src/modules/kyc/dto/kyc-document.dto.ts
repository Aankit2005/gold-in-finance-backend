import { IsIn } from 'class-validator';

export const KYC_DOCUMENT_TYPES = ['ID_FRONT', 'ID_BACK', 'SELFIE'] as const;
export type KycDocumentType = (typeof KYC_DOCUMENT_TYPES)[number];

export class UploadKycDocumentDto {
  @IsIn(KYC_DOCUMENT_TYPES as unknown as string[])
  type: KycDocumentType;
}
