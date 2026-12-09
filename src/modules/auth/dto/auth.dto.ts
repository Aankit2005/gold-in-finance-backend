import { IsEmail, IsString, Length, Matches, MaxLength, MinLength } from 'class-validator';

export class RegisterDto {
  @IsEmail() @MaxLength(254)
  email: string;

  /** Required. Nepal mobile (9812345678) or international with + (e.g. +14155552671). */
  @IsString() @Length(7, 20, { message: 'A valid phone number is required.' })
  phone: string;

  @IsString() @MinLength(10, { message: 'Password must be at least 10 characters.' }) @MaxLength(128)
  password: string;

  @IsString() @Length(2, 100)
  fullName: string;
}

/** `identifier` is the account's phone number OR email. */
export class VerifyOtpDto {
  @IsString() @Length(3, 254) identifier: string;
  @IsString() @Matches(/^\d{6}$/) code: string;
}

export class ResendOtpDto {
  @IsString() @Length(3, 254) identifier: string;
}

export class LoginDto {
  /** Phone number OR email. */
  @IsString() @Length(3, 254) identifier: string;
  @IsString() @MaxLength(128) password: string;
}

export class RefreshDto {
  @IsString() @MinLength(20) @MaxLength(200)
  refreshToken: string;
}

export class ForgotPasswordDto {
  @IsString() @Length(3, 254) identifier: string;
}

export class ResetPasswordDto {
  @IsString() @Length(3, 254) identifier: string;
  @IsString() @Matches(/^\d{6}$/) code: string;
  @IsString() @MinLength(10, { message: 'Password must be at least 10 characters.' }) @MaxLength(128)
  newPassword: string;
}
