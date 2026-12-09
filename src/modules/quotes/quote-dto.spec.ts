import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { CreateQuoteDto } from './dto/quote.dto';

describe('CreateQuoteDto Validation', () => {
  it('accepts valid MONEY request without unit', async () => {
    const dto = plainToInstance(CreateQuoteDto, { mode: 'MONEY', amount: '1000' });
    const errors = await validate(dto);
    expect(errors.length).toBe(0);
  });

  it('accepts valid GRAMS request without unit', async () => {
    const dto = plainToInstance(CreateQuoteDto, { mode: 'GRAMS', amount: '5.5' });
    const errors = await validate(dto);
    expect(errors.length).toBe(0);
  });

  it('accepts valid GRAMS request with unit GRAMS', async () => {
    const dto = plainToInstance(CreateQuoteDto, { mode: 'GRAMS', amount: '10', unit: 'GRAMS' });
    const errors = await validate(dto);
    expect(errors.length).toBe(0);
  });

  it('accepts valid GRAMS request with unit TOLA', async () => {
    const dto = plainToInstance(CreateQuoteDto, { mode: 'GRAMS', amount: '1', unit: 'TOLA' });
    const errors = await validate(dto);
    expect(errors.length).toBe(0);
  });

  it('rejects invalid unit values', async () => {
    const dto = plainToInstance(CreateQuoteDto, { mode: 'GRAMS', amount: '1', unit: 'OUNCE' });
    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].constraints?.isIn).toContain('unit must be either GRAMS or TOLA');
  });

  it('rejects non-decimal and excessive decimal strings', async () => {
    const dto1 = plainToInstance(CreateQuoteDto, { mode: 'GRAMS', amount: 'abc' });
    const errors1 = await validate(dto1);
    expect(errors1.length).toBeGreaterThan(0);

    const dto2 = plainToInstance(CreateQuoteDto, { mode: 'GRAMS', amount: '1.1234567890123' }); // 13 decimals
    const errors2 = await validate(dto2);
    expect(errors2.length).toBeGreaterThan(0);
  });
});
