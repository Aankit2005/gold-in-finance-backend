/**
 * Safe One-Time Migration: Local KYC Images -> Cloudinary Authenticated Assets
 *
 * SAFETY RULES:
 * 1. Default mode is DRY RUN. Real uploads require explicit `--execute` argument.
 * 2. Never deletes local files.
 * 3. Never overwrites existing Cloudinary assets.
 * 4. Never modifies identity numbers, user status, or KYC records.
 * 5. Strictly uses Cloudinary `type: 'authenticated'`.
 * 6. Downloads and independently verifies SHA-256 hash against database record.
 * 7. Does not print sensitive personal information or credentials.
 *
 * USAGE:
 *   Dry run:
 *     npx ts-node scripts/migrate-local-kyc-to-cloudinary.ts
 *   Execute migration:
 *     npx ts-node scripts/migrate-local-kyc-to-cloudinary.ts --execute
 */

import { PrismaClient } from '@prisma/client';
import { v2 as cloudinary, UploadApiOptions } from 'cloudinary';
import { createHash } from 'crypto';
import * as dotenv from 'dotenv';
import { readFile } from 'fs/promises';
import { existsSync } from 'fs';
import { resolve } from 'path';

dotenv.config();

const isDryRun = !process.argv.includes('--execute');

function parseKey(key: string): { publicId: string; format?: string } {
  const match = key.match(/^(.*)\.([a-zA-Z0-9]+)$/);
  if (match) {
    return { publicId: match[1], format: match[2] };
  }
  return { publicId: key };
}

function calculateSha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

async function checkAssetExistsInCloudinary(publicId: string): Promise<boolean> {
  try {
    await cloudinary.api.resource(publicId, {
      resource_type: 'image',
      type: 'authenticated',
    });
    return true;
  } catch (error: any) {
    if (error?.error?.http_code === 404 || error?.http_code === 404) {
      return false;
    }
    throw error;
  }
}

async function downloadFromCloudinary(publicId: string, format?: string): Promise<Buffer> {
  const signedUrl = cloudinary.url(`${publicId}.${format ?? 'jpg'}`, {
    resource_type: 'image',
    type: 'authenticated',
    sign_url: true,
    secure: true,
  });

  let response = await fetch(signedUrl);
  if (!response.ok) {
    const fallbackUrl = cloudinary.utils.private_download_url(publicId, format ?? 'jpg', {
      resource_type: 'image',
      type: 'authenticated',
      expires_at: Math.floor(Date.now() / 1000) + 300,
    });
    response = await fetch(fallbackUrl);
    if (!response.ok) {
      throw new Error(`Cloudinary authenticated download failed: HTTP ${response.status} ${response.statusText}`);
    }
  }

  const arrayBuf = await response.arrayBuffer();
  return Buffer.from(arrayBuf);
}

async function uploadToCloudinary(publicId: string, format: string | undefined, buffer: Buffer): Promise<void> {
  const options: UploadApiOptions = {
    public_id: publicId,
    resource_type: 'image',
    type: 'authenticated', // Strictly private/authenticated
    overwrite: false,
  };
  if (format) {
    options.format = format;
  }

  await new Promise<void>((resolvePromise, rejectPromise) => {
    const stream = cloudinary.uploader.upload_stream(options, (error) => {
      if (error) {
        return rejectPromise(new Error(`Cloudinary upload failed: ${error.message}`));
      }
      resolvePromise();
    });
    stream.end(buffer);
  });
}

async function main() {
  console.log('='.repeat(70));
  console.log(' Gold In Finance — Local KYC to Cloudinary Migration Tool');
  console.log('='.repeat(70));
  console.log(`Execution Mode: ${isDryRun ? '>>> DRY RUN (No changes will be made) <<<' : '>>> LIVE EXECUTION <<<'}`);

  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;

  if (!cloudName || !apiKey || !apiSecret) {
    console.error('ERROR: Cloudinary credentials missing in environment.');
    console.error('Please ensure CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET are set.');
    process.exit(1);
  }

  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
    secure: true,
  });

  const uploadDir = resolve(process.env.UPLOAD_DIR || './storage');
  console.log(`Local Storage Root: ${uploadDir}`);

  const prisma = new PrismaClient();
  let documents;
  try {
    documents = await prisma.kycDocument.findMany({
      select: {
        id: true,
        userId: true,
        type: true,
        contentType: true,
        sizeBytes: true,
        sha256: true,
        storageKey: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });
  } catch (err: any) {
    console.error('ERROR: Failed to connect to database or query KycDocument table:', err.message);
    await prisma.$disconnect();
    process.exit(1);
  }

  console.log(`Total KYC Documents Found in Database: ${documents.length}`);
  console.log('-'.repeat(70));

  let successCount = 0;
  let skippedCount = 0;
  let failCount = 0;

  for (let i = 0; i < documents.length; i++) {
    const doc = documents[i];
    const prefix = `[Doc ${i + 1}/${documents.length}] [${doc.type}] (ID: ${doc.id.slice(0, 8)}...)`;

    console.log(`\n${prefix}`);
    console.log(`  Storage Key : ${doc.storageKey}`);
    console.log(`  Expected SHA: ${doc.sha256.slice(0, 16)}...`);
    console.log(`  Expected Size: ${doc.sizeBytes} bytes`);

    const localPath = resolve(uploadDir, doc.storageKey);
    if (!existsSync(localPath)) {
      console.error(`  FAIL: Local file not found at: ${localPath}`);
      failCount++;
      continue;
    }

    let localBuffer: Buffer;
    try {
      localBuffer = await readFile(localPath);
    } catch (err: any) {
      console.error(`  FAIL: Could not read local file: ${err.message}`);
      failCount++;
      continue;
    }

    const localHash = calculateSha256(localBuffer);
    if (localHash !== doc.sha256) {
      console.error(`  FAIL: Local file SHA-256 hash mismatch!`);
      console.error(`    Database : ${doc.sha256}`);
      console.error(`    Local File: ${localHash}`);
      failCount++;
      continue;
    }
    console.log(`  PASS: Local file exists and SHA-256 hash verified.`);

    const { publicId, format } = parseKey(doc.storageKey);
    console.log(`  Cloudinary Public ID : ${publicId}`);
    console.log(`  Cloudinary Format    : ${format ?? '(auto)'}`);
    console.log(`  Cloudinary Type      : authenticated`);

    let existsInCloud = false;
    try {
      existsInCloud = await checkAssetExistsInCloudinary(publicId);
    } catch (err: any) {
      console.warn(`  WARN: Could not verify if asset exists in Cloudinary: ${err.message}`);
    }

    if (existsInCloud) {
      console.log(`  INFO: Asset already exists in Cloudinary. Verifying integrity...`);
      try {
        const cloudBuffer = await downloadFromCloudinary(publicId, format);
        const cloudHash = calculateSha256(cloudBuffer);
        if (cloudHash === doc.sha256) {
          console.log(`  PASS: Existing Cloudinary asset matches database SHA-256 perfectly!`);
          skippedCount++;
          continue;
        } else {
          console.error(`  FAIL: Existing Cloudinary asset SHA-256 mismatch!`);
          console.error(`    Database   : ${doc.sha256}`);
          console.error(`    Cloudinary : ${cloudHash}`);
          failCount++;
          continue;
        }
      } catch (err: any) {
        console.error(`  FAIL: Could not download existing Cloudinary asset: ${err.message}`);
        failCount++;
        continue;
      }
    }

    if (isDryRun) {
      console.log(`  DRY RUN: Document is verified locally and READY for upload.`);
      console.log(`  DRY RUN: Target -> Cloudinary [authenticated] public_id="${publicId}"`);
      successCount++;
      continue;
    }

    // --- LIVE EXECUTION ---
    try {
      console.log(`  UPLOADING to Cloudinary (type: authenticated)...`);
      await uploadToCloudinary(publicId, format, localBuffer);
      console.log(`  Upload complete. Downloading back for independent verification...`);

      const downloadedBuffer = await downloadFromCloudinary(publicId, format);
      const downloadedHash = calculateSha256(downloadedBuffer);

      if (downloadedHash !== doc.sha256) {
        console.error(`  CRITICAL: Uploaded Cloudinary asset SHA-256 mismatch!`);
        console.error(`    Database   : ${doc.sha256}`);
        console.error(`    Downloaded : ${downloadedHash}`);
        failCount++;
        continue;
      }

      console.log(`  VERIFIED: Downloaded asset matches database SHA-256 perfectly.`);
      console.log(`  SUCCESS: Document migrated and verified.`);
      successCount++;
    } catch (err: any) {
      console.error(`  FAIL: Migration failed for this document: ${err.message}`);
      failCount++;
    }
  }

  await prisma.$disconnect();

  console.log('\n' + '='.repeat(70));
  console.log(' Migration Summary');
  console.log('='.repeat(70));
  console.log(`Mode     : ${isDryRun ? 'DRY RUN' : 'LIVE EXECUTION'}`);
  console.log(`Total    : ${documents.length}`);
  console.log(`Verified : ${successCount}`);
  console.log(`Existing : ${skippedCount}`);
  console.log(`Failed   : ${failCount}`);

  if (isDryRun) {
    console.log('\nNo files or database records were modified.');
    console.log('To execute the actual migration, run with the --execute flag:');
    console.log('  npx ts-node scripts/migrate-local-kyc-to-cloudinary.ts --execute');
  } else {
    console.log('\nMigration complete.');
    console.log('Local files have been retained as backup.');
  }
}

main().catch((err) => {
  console.error('Fatal script error:', err);
  process.exit(1);
});
