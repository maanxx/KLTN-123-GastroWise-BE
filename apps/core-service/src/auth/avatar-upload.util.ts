import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { closeSync, mkdirSync, openSync, readSync, unlinkSync } from 'fs';
import { extname, join, resolve } from 'path';

export const UPLOADS_ROOT_DIR = resolve(process.cwd(), 'uploads');
export const AVATAR_UPLOAD_DIR = join(UPLOADS_ROOT_DIR, 'avatars');
export const MAX_AVATAR_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

export const ALLOWED_AVATAR_MIME_TO_EXT: Readonly<Record<string, string>> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
};

const ALLOWED_AVATAR_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.gif',
  '.webp',
]);

export function ensureAvatarUploadDir(): string {
  mkdirSync(AVATAR_UPLOAD_DIR, { recursive: true });
  return AVATAR_UPLOAD_DIR;
}

export function isAllowedAvatarFile(
  originalname: string | undefined,
  mimetype: string | undefined,
): boolean {
  if (!mimetype || !ALLOWED_AVATAR_MIME_TO_EXT[mimetype.toLowerCase()]) {
    return false;
  }
  if (!originalname || typeof originalname !== 'string') {
    return false;
  }
  if (
    originalname.includes('..') ||
    originalname.includes('/') ||
    originalname.includes('\\')
  ) {
    return false;
  }
  const ext = extname(originalname).toLowerCase();
  return ALLOWED_AVATAR_EXTENSIONS.has(ext);
}

export function generateSafeAvatarFilename(mimetype: string): string {
  const ext = ALLOWED_AVATAR_MIME_TO_EXT[mimetype.toLowerCase()];
  if (!ext) {
    throw new BadRequestException('Unsupported image MIME type');
  }
  return `${randomUUID()}${ext}`;
}

export function hasValidImageMagicBytes(
  header: Buffer,
  expectedMime?: string,
): boolean {
  if (!Buffer.isBuffer(header) || header.length < 3) {
    return false;
  }

  const isJpeg =
    header.length >= 3 &&
    header[0] === 0xff &&
    header[1] === 0xd8 &&
    header[2] === 0xff;
  const isPng =
    header.length >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a;
  const isGif =
    header.length >= 6 &&
    (header.subarray(0, 6).toString('ascii') === 'GIF87a' ||
      header.subarray(0, 6).toString('ascii') === 'GIF89a');
  const isWebp =
    header.length >= 12 &&
    header.subarray(0, 4).toString('ascii') === 'RIFF' &&
    header.subarray(8, 12).toString('ascii') === 'WEBP';

  if (expectedMime) {
    const normalized = expectedMime.toLowerCase();
    if (normalized === 'image/jpeg') return isJpeg;
    if (normalized === 'image/png') return isPng;
    if (normalized === 'image/gif') return isGif;
    if (normalized === 'image/webp') return isWebp;
    return false;
  }

  return isJpeg || isPng || isGif || isWebp;
}

export function verifyUploadedAvatarSignature(file: {
  path?: string;
  buffer?: Buffer;
  mimetype?: string;
  size?: number;
}): void {
  if (!file) {
    throw new BadRequestException('File is required');
  }
  if (typeof file.size === 'number' && file.size > MAX_AVATAR_FILE_SIZE_BYTES) {
    if (file.path) {
      try {
        unlinkSync(file.path);
      } catch {
        // ignore cleanup error
      }
    }
    throw new BadRequestException('File size exceeds the 5MB limit');
  }

  let header: Buffer | undefined;
  if (Buffer.isBuffer(file.buffer)) {
    header = file.buffer.subarray(0, 12);
  } else if (file.path) {
    const fd = openSync(file.path, 'r');
    try {
      const buf = Buffer.alloc(12);
      const bytesRead = readSync(fd, buf, 0, 12, 0);
      header = buf.subarray(0, bytesRead);
    } finally {
      closeSync(fd);
    }
  }

  if (!header || !hasValidImageMagicBytes(header, file.mimetype)) {
    if (file.path) {
      try {
        unlinkSync(file.path);
      } catch {
        // ignore cleanup error
      }
    }
    throw new BadRequestException('Invalid image file signature');
  }
}
