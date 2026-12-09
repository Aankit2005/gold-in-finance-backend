import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Length, Max, Min, MaxLength } from 'class-validator';

export class SetSettingDto {
  @IsString() @MaxLength(100) key: string;
  @IsString() @MaxLength(50) value: string;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class MarkPaidDto {
  @IsString() @Length(3, 100)
  reference: string;
}

export class ListWithdrawalsDto {
  @IsOptional() @IsIn(['PENDING', 'PAID']) status?: 'PENDING' | 'PAID';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit: number = 20;
}

export class ListCustomersDto {
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsIn(['NOT_SUBMITTED', 'PENDING', 'APPROVED', 'REJECTED'])
  kycStatus?: 'NOT_SUBMITTED' | 'PENDING' | 'APPROVED' | 'REJECTED';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit: number = 20;
}
