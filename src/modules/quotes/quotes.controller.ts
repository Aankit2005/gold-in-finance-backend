import { Body, Controller, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/auth.decorators';
import { CreateQuoteDto } from './dto/quote.dto';
import { QuotesService } from './quotes.service';

@ApiTags('quotes')
@ApiBearerAuth()
@Controller('gold/quotes')
export class QuotesController {
  constructor(private readonly quotes: QuotesService) {}

  @Post('buy')
  buy(@CurrentUser() user: AuthUser, @Body() dto: CreateQuoteDto) {
    return this.quotes.createBuyQuote(user.sub, dto);
  }

  @Post('sell')
  sell(@CurrentUser() user: AuthUser, @Body() dto: CreateQuoteDto) {
    return this.quotes.createSellQuote(user.sub, dto);
  }
}
