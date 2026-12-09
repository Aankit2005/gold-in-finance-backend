import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Length, Matches, Max, MaxLength, Min } from 'class-validator';

export class CreateRedemptionDto {
  /** Grams of gold to receive physically, as a decimal string. */
  @IsString()
  @Matches(/^\d{1,15}(\.\d{1,12})?$/, { message: 'grams must be a positive decimal string' })
  grams: string;

  @IsIn(['PICKUP', 'DELIVERY'])
  method: 'PICKUP' | 'DELIVERY';

  /** Pickup point / city for PICKUP, full address for DELIVERY. */
  @IsString() @Length(3, 300)
  location: string;

  /** Defaults to the account's phone number. */
  @IsOptional() @IsString() @Length(7, 20)
  contactPhone?: string;

  @IsOptional() @IsString() @MaxLength(300)
  note?: string;
}

export class AdminNoteDto {
  @IsOptional() @IsString() @MaxLength(300)
  note?: string;
}

export class RejectRedemptionDto {
  @IsString() @Length(3, 300)
  reason: string;
}

export class ListRedemptionsDto {
  @IsOptional() @IsIn(['PENDING', 'APPROVED', 'COMPLETED', 'REJECTED', 'CANCELLED'])
  status?: 'PENDING' | 'APPROVED' | 'COMPLETED' | 'REJECTED' | 'CANCELLED';

  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit: number = 20;
}
