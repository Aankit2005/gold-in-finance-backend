import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary, UploadApiOptions } from 'cloudinary';
import { FileStorage } from './file-storage';

@Injectable()
export class CloudinaryStorage extends FileStorage {
  constructor(config: ConfigService) {
    super();
    const cloudName = config.get<string>('CLOUDINARY_CLOUD_NAME');
    const apiKey = config.get<string>('CLOUDINARY_API_KEY');
    const apiSecret = config.get<string>('CLOUDINARY_API_SECRET');

    if (!cloudName || !apiKey || !apiSecret) {
      throw new Error(
        'Cloudinary configuration is missing. CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET must all be configured.',
      );
    }

    cloudinary.config({
      cloud_name: cloudName,
      api_key: apiKey,
      api_secret: apiSecret,
      secure: true,
    });
  }

  /** Splits a key into publicId and optional format extension. */
  private parseKey(key: string): { publicId: string; format?: string } {
    const match = key.match(/^(.*)\.([a-zA-Z0-9]+)$/);
    if (match) {
      return { publicId: match[1], format: match[2] };
    }
    return { publicId: key };
  }

  /**
   * Uploads the file exclusively to Cloudinary as an AUTHENTICATED asset.
   * KYC photos are never stored as public assets or on local disk.
   */
  async save(key: string, data: Buffer): Promise<void> {
    const { publicId, format } = this.parseKey(key);
    const options: UploadApiOptions = {
      public_id: publicId,
      resource_type: 'image',
      type: 'authenticated', // Strictly private/authenticated
      overwrite: false,
    };
    if (format) {
      options.format = format;
    }

    await new Promise<void>((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(options, (error) => {
        if (error) {
          return reject(new Error(`Cloudinary upload failed: ${error.message}`));
        }
        resolve();
      });
      stream.end(data);
    });
  }

  /**
   * Retrieves document bytes for authenticated admin review exclusively from Cloudinary.
   * No local filesystem fallback. If Cloudinary retrieval fails, throws an error.
   */
  async read(key: string): Promise<Buffer> {
    const { publicId, format } = this.parseKey(key);

    // 1. Primary signed delivery URL for authenticated asset
    const signedUrl = cloudinary.url(`${publicId}.${format ?? 'jpg'}`, {
      resource_type: 'image',
      type: 'authenticated',
      sign_url: true,
      secure: true,
    });

    let res = await fetch(signedUrl);
    if (!res.ok) {
      // 2. Fallback signed download API URL
      const privateDownloadUrl = cloudinary.utils.private_download_url(publicId, format ?? 'jpg', {
        resource_type: 'image',
        type: 'authenticated',
        expires_at: Math.floor(Date.now() / 1000) + 300,
      });

      res = await fetch(privateDownloadUrl);
      if (!res.ok) {
        throw new Error(`Failed to retrieve authenticated KYC document from Cloudinary: HTTP ${res.status} ${res.statusText}`);
      }
    }

    return Buffer.from(await res.arrayBuffer());
  }

  /**
   * Deletes an authenticated KYC asset exclusively from Cloudinary.
   */
  async remove(key: string): Promise<void> {
    const { publicId } = this.parseKey(key);
    try {
      await cloudinary.uploader.destroy(publicId, {
        resource_type: 'image',
        type: 'authenticated',
      });
    } catch (error: any) {
      throw new Error(`Cloudinary removal failed for ${key}: ${error?.message ?? error}`);
    }
  }
}
