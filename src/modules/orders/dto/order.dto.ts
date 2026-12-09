import { IsUUID } from 'class-validator';

export class PlaceBuyOrderDto {
  @IsUUID() quoteId: string;
}

export class PlaceSellOrderDto {
  @IsUUID() quoteId: string;
  /** Bank account that will receive the sale proceeds. */
  @IsUUID() bankAccountId: string;
}
