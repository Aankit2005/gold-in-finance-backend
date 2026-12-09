import { IsBoolean, IsOptional, IsString, Matches } from 'class-validator';

export class PublishRateDto {
  /** FENEGOSIDA 24K fine gold price per tola, in NPR (up to 2 decimals). */
  @IsString()
  @Matches(/^\d{1,9}(\.\d{1,2})?$/, { message: 'perTolaNpr must be a positive decimal string like "284000"' })
  perTolaNpr: string;

  /** Required when the new rate differs from the previous one by more than 10% (typo guard). */
  @IsOptional()
  @IsBoolean()
  confirmLargeChange?: boolean;
}
