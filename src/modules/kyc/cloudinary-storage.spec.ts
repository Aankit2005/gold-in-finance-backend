import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary, UploadApiOptions, UploadApiResponse } from 'cloudinary';
import { PassThrough } from 'stream';
import { CloudinaryStorage } from './cloudinary-storage';

describe('CloudinaryStorage', () => {
  let configService: ConfigService;

  const mockConfig = {
    CLOUDINARY_CLOUD_NAME: 'test_cloud',
    CLOUDINARY_API_KEY: 'test_key',
    CLOUDINARY_API_SECRET: 'test_secret',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    configService = {
      get: jest.fn((key: string) => mockConfig[key as keyof typeof mockConfig]),
    } as unknown as ConfigService;
  });

  describe('initialization and security fail-safe', () => {
    it('initializes successfully when all Cloudinary credentials are set without local storage dependency', () => {
      const configSpy = jest.spyOn(cloudinary, 'config');
      const storage = new CloudinaryStorage(configService);
      expect(storage).toBeDefined();
      expect(configSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          cloud_name: 'test_cloud',
          api_key: 'test_key',
          api_secret: 'test_secret',
          secure: true,
        }),
      );
    });

    it('fails safely and throws if CLOUDINARY_CLOUD_NAME is missing', () => {
      const brokenConfig = { ...mockConfig, CLOUDINARY_CLOUD_NAME: undefined };
      const brokenService = {
        get: jest.fn((key: string) => brokenConfig[key as keyof typeof brokenConfig]),
      } as unknown as ConfigService;

      expect(() => new CloudinaryStorage(brokenService)).toThrow(/Cloudinary configuration is missing/);
    });

    it('fails safely and throws if CLOUDINARY_API_KEY is missing', () => {
      const brokenConfig = { ...mockConfig, CLOUDINARY_API_KEY: undefined };
      const brokenService = {
        get: jest.fn((key: string) => brokenConfig[key as keyof typeof brokenConfig]),
      } as unknown as ConfigService;

      expect(() => new CloudinaryStorage(brokenService)).toThrow(/Cloudinary configuration is missing/);
    });

    it('fails safely and throws if CLOUDINARY_API_SECRET is missing', () => {
      const brokenConfig = { ...mockConfig, CLOUDINARY_API_SECRET: undefined };
      const brokenService = {
        get: jest.fn((key: string) => brokenConfig[key as keyof typeof brokenConfig]),
      } as unknown as ConfigService;

      expect(() => new CloudinaryStorage(brokenService)).toThrow(/Cloudinary configuration is missing/);
    });
  });

  describe('save (Upload)', () => {
    it('uploads assets strictly with type: "authenticated" and never public', async () => {
      let passedOptions: UploadApiOptions | undefined;
      jest.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation((options?: UploadApiOptions, callback?: any) => {
        passedOptions = options;
        const stream = new PassThrough();
        setTimeout(() => {
          callback?.(undefined, { public_id: options?.public_id } as UploadApiResponse);
        }, 10);
        return stream as any;
      });

      const storage = new CloudinaryStorage(configService);
      const testBuffer = Buffer.from('image-binary-data');
      await storage.save('kyc/user-123/doc-456.jpg', testBuffer);

      expect(passedOptions).toBeDefined();
      expect(passedOptions?.type).toBe('authenticated'); // NEVER 'upload' or public
      expect(passedOptions?.type).not.toBe('upload');
      expect(passedOptions?.resource_type).toBe('image');
      expect(passedOptions?.public_id).toBe('kyc/user-123/doc-456');
      expect(passedOptions?.format).toBe('jpg');
      expect(passedOptions?.overwrite).toBe(false);
    });

    it('rejects if Cloudinary upload_stream encounters an error', async () => {
      jest.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation((_options?: UploadApiOptions, callback?: any) => {
        const stream = new PassThrough();
        setTimeout(() => {
          callback?.(new Error('Cloudinary stream network error'), undefined);
        }, 10);
        return stream as any;
      });

      const storage = new CloudinaryStorage(configService);
      await expect(storage.save('kyc/user-123/doc.png', Buffer.from('test'))).rejects.toThrow(
        /Cloudinary upload failed: Cloudinary stream network error/,
      );
    });
  });

  describe('read (Retrieval)', () => {
    it('generates signed URL and fetches from Cloudinary exclusively', async () => {
      const cloudBuffer = Buffer.from('cloudinary-downloaded-bytes');
      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(cloudBuffer),
      });
      global.fetch = mockFetch as any;

      const urlSpy = jest.spyOn(cloudinary, 'url').mockReturnValue('https://res.cloudinary.com/test_cloud/image/authenticated/s--sig--/kyc/user-123/doc.jpg');

      const storage = new CloudinaryStorage(configService);
      const result = await storage.read('kyc/user-123/doc.jpg');

      expect(urlSpy).toHaveBeenCalledWith(
        'kyc/user-123/doc.jpg',
        expect.objectContaining({
          type: 'authenticated',
          sign_url: true,
          secure: true,
        }),
      );
      expect(mockFetch).toHaveBeenCalledWith('https://res.cloudinary.com/test_cloud/image/authenticated/s--sig--/kyc/user-123/doc.jpg');
      expect(result).toEqual(cloudBuffer);
    });

    it('falls back to private_download_url if signed CDN delivery returns non-ok without local disk access', async () => {
      const cloudBuffer = Buffer.from('cloudinary-private-api-bytes');
      const mockFetch = jest
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 404,
          statusText: 'Not Found',
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          arrayBuffer: () => Promise.resolve(cloudBuffer),
        });
      global.fetch = mockFetch as any;

      const privateDownloadSpy = jest.spyOn(cloudinary.utils, 'private_download_url').mockReturnValue('https://api.cloudinary.com/v1_1/test_cloud/image/download?signed=1');

      const storage = new CloudinaryStorage(configService);
      const result = await storage.read('kyc/user-123/doc.jpg');

      expect(privateDownloadSpy).toHaveBeenCalledWith(
        'kyc/user-123/doc',
        'jpg',
        expect.objectContaining({
          type: 'authenticated',
          resource_type: 'image',
        }),
      );
      expect(result).toEqual(cloudBuffer);
    });

    it('throws an error if Cloudinary retrieval fails, never attempting local storage', async () => {
      const mockFetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 404,
        statusText: 'Not Found',
      });
      global.fetch = mockFetch as any;

      const storage = new CloudinaryStorage(configService);
      await expect(storage.read('kyc/user-123/doc.jpg')).rejects.toThrow(
        /Failed to retrieve authenticated KYC document from Cloudinary: HTTP 404 Not Found/,
      );
    });
  });

  describe('remove (Deletion)', () => {
    it('destroys authenticated asset on Cloudinary exclusively', async () => {
      const destroySpy = jest.spyOn(cloudinary.uploader, 'destroy').mockResolvedValue({ result: 'ok' });

      const storage = new CloudinaryStorage(configService);
      await storage.remove('kyc/user-123/doc.jpg');

      expect(destroySpy).toHaveBeenCalledWith('kyc/user-123/doc', {
        resource_type: 'image',
        type: 'authenticated',
      });
    });

    it('rejects if destroy encounters an error', async () => {
      jest.spyOn(cloudinary.uploader, 'destroy').mockRejectedValue(new Error('API failure'));

      const storage = new CloudinaryStorage(configService);
      await expect(storage.remove('kyc/user-123/doc.jpg')).rejects.toThrow(/Cloudinary removal failed for kyc\/user-123\/doc\.jpg: API failure/);
    });
  });
});
