import { IsIn, IsString, Length, Matches } from 'class-validator';

export class SubmitKycDto {
  @IsString() @Length(2, 100)
  fullName: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'dateOfBirth must be YYYY-MM-DD' })
  dateOfBirth: string;

  @IsIn(['CITIZENSHIP', 'NATIONAL_ID', 'PASSPORT'])
  idType: string;

  @IsString() @Length(4, 40)
  idNumber: string;
}

export class RejectKycDto {
  @IsString() @Length(3, 300)
  reason: string;
}
