import { IsIn, IsString, Matches, MaxLength } from 'class-validator';

export class MockWebhookDto {
  @IsString() @MaxLength(100) eventId: string;
  @IsString() @MaxLength(100) providerRef: string;
  @IsIn(['SUCCEEDED', 'FAILED']) status: 'SUCCEEDED' | 'FAILED';
  @Matches(/^\d{1,18}$/) amountPaisa: string;
}
