import { BadRequestException } from '@nestjs/common';
import { closeSync, openSync, readSync, unlinkSync } from 'fs';
import { extname, join, resolve } from 'path';

/**
 * Legacy disk location. New avatars are stored in MongoDB GridFS
 * (see avatar-storage.service.ts); this directory is still served
 * read-only under /uploads/ so avatar URLs saved before the switch keep
 * working where the files still exist.
 */
export const UPLOADS_ROOT_DIR = resolve(process.cwd(), 'uploads');
export const AVATAR_UPLOAD_DIR = join(UPLOADS_ROOT_DIR, 'avatars');
export const MAX_AVATAR_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

/** Public path (after the gateway origin) that serves GridFS avatars. */
export const AVATAR_PUBLIC_PATH = '/api/v1/media/avatars';
export const AVATAR_ID_PATTERN = /^[a-f0-9]{24}$/i;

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

/**
 * Detects the image type from the file's own bytes. Returns null when the
 * content is not one of the allowed formats, whatever the client claimed.
 */
export function detectImageMime(header: Buffer): string | null {
  if (!Buffer.isBuffer(header)) return null;
  for (const mime of Object.keys(ALLOWED_AVATAR_MIME_TO_EXT)) {
    if (hasValidImageMagicBytes(header, mime)) return mime;
  }
  return null;
}

export function buildAvatarUrl(
  publicBaseUrl: string,
  avatarId: string,
): string {
  return `${publicBaseUrl.replace(/\/+$/, '')}${AVATAR_PUBLIC_PATH}/${avatarId}`;
}

/** Returns the GridFS id when `picture` points at a stored avatar, else null. */
export function extractStoredAvatarId(
  picture: string | null | undefined,
): string | null {
  if (!picture || typeof picture !== 'string') return null;
  const match = picture.match(
    /\/api\/v1\/media\/avatars\/([a-f0-9]{24})(?:[?#].*)?$/i,
  );
  return match ? match[1].toLowerCase() : null;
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

/**
 * Checks size and real content of an uploaded avatar. The bytes must be an
 * allowed image AND match the MIME type the client declared. Returns the MIME
 * type detected from the bytes, which is the only type the server stores.
 */
export function verifyUploadedAvatarSignature(file: {
  path?: string;
  buffer?: Buffer;
  mimetype?: string;
  size?: number;
}): string {
  if (!file) {
    throw new BadRequestException('File is required');
  }
  const actualSize = Buffer.isBuffer(file.buffer)
    ? file.buffer.length
    : file.size;
  if (
    (typeof file.size === 'number' && file.size > MAX_AVATAR_FILE_SIZE_BYTES) ||
    (typeof actualSize === 'number' && actualSize > MAX_AVATAR_FILE_SIZE_BYTES)
  ) {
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

  const detected = header ? detectImageMime(header) : null;
  if (!detected || !file.mimetype || detected !== file.mimetype.toLowerCase()) {
    if (file.path) {
      try {
        unlinkSync(file.path);
      } catch {
        // ignore cleanup error
      }
    }
    throw new BadRequestException('Invalid image file signature');
  }
  return detected;
}
