import { Injectable, Logger } from '@nestjs/common';

/**
 * DEMO sender: prints the OTP to the server console.
 * Replace with a real SMS/email provider adapter before any live use.
 */
@Injectable()
export class OtpSender {
  private readonly logger = new Logger('OtpSender[DEMO]');

  async send(destination: string, code: string): Promise<void> {
    this.logger.warn(`DEMO OTP for ${destination}: ${code}`);
  }
}
