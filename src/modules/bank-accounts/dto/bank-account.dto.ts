import { IsString, Length, Matches } from 'class-validator';

export class CreateBankAccountDto {
  @IsString() @Length(2, 100) bankName: string;
  @IsString() @Length(2, 100) accountName: string;
  @Matches(/^[A-Za-z0-9\-]{6,34}$/, { message: 'accountNumber must be 6-34 letters, digits or dashes' })
  accountNumber: string;
}
