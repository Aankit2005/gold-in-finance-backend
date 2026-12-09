import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Matches } from 'class-validator';

/**
 * `amount` is NPR when mode=MONEY, grams or tola when mode=GRAMS. Always a decimal STRING.
 * `unit` is optional for mode=GRAMS (defaults to GRAMS). If provided, can be 'GRAMS' or 'TOLA'.
 * `unit` is not allowed when mode=MONEY.
 */
export class CreateQuoteDto {
  @ApiProperty({ enum: ['MONEY', 'GRAMS'], description: 'Quote mode: MONEY (fixed amount) or GRAMS (fixed quantity)' })
  @IsIn(['MONEY', 'GRAMS'])
  mode: 'MONEY' | 'GRAMS';

  @ApiProperty({ description: 'Amount string: NPR when mode=MONEY, grams or tola when mode=GRAMS' })
  @IsString()
  @Matches(/^\d{1,15}(\.\d{1,12})?$/, { message: 'amount must be a positive decimal string' })
  amount: string;

  @ApiPropertyOptional({ enum: ['GRAMS', 'TOLA'], description: 'Optional unit when mode=GRAMS. Defaults to GRAMS. Invalid with mode=MONEY.' })
  @IsOptional()
  @IsIn(['GRAMS', 'TOLA'], { message: 'unit must be either GRAMS or TOLA' })
  unit?: 'GRAMS' | 'TOLA';
}
