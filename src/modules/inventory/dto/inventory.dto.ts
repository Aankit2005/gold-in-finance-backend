import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';

export class DepositInventoryDto {
  @ApiProperty({
    enum: ['OWNER_INITIAL_CAPITAL', 'OWNER_REPLENISHMENT'],
    description: 'Inventory movement type: OWNER_INITIAL_CAPITAL or OWNER_REPLENISHMENT',
  })
  @IsIn(['OWNER_INITIAL_CAPITAL', 'OWNER_REPLENISHMENT'], {
    message: 'type must be OWNER_INITIAL_CAPITAL or OWNER_REPLENISHMENT',
  })
  type: 'OWNER_INITIAL_CAPITAL' | 'OWNER_REPLENISHMENT';

  @ApiProperty({ description: 'Gold quantity in grams as a positive decimal string (e.g. "20" or "20.000000000000")' })
  @IsString()
  @Matches(/^\d{1,15}(\.\d{1,12})?$/, { message: 'grams must be a positive decimal string' })
  grams: string;

  @ApiPropertyOptional({ default: '24K', description: 'Gold purity, defaults to 24K' })
  @IsOptional()
  @IsString()
  @Length(2, 20)
  purity?: string;

  @ApiPropertyOptional({ description: 'Optional bar or serial reference' })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  barRef?: string;

  @ApiPropertyOptional({ default: 'PRIMARY_VAULT', description: 'Vault location identifier' })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  vaultLocation?: string;

  @ApiProperty({ description: 'Mandatory explanatory note detailing the physical gold deposit' })
  @IsString()
  @Length(3, 500, { message: 'notes must be between 3 and 500 characters' })
  notes: string;
}

export class ListInventoryMovementsDto {
  @ApiOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

function ApiOptional() {
  return ApiPropertyOptional({ default: 1 });
}
