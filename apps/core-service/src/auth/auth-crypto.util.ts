import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'crypto';

const OTP_HMAC_PREFIX = 'hmac-sha256:';
const TOTP_ENC_PREFIX = 'enc:v1:';
const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_BYTES = 16;

export function parseAuthEncryptionKey(rawKey?: string | null): Buffer {
  const trimmed = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!trimmed) {
    throw new Error(
      'Missing mandatory security configuration: AUTH_ENCRYPTION_KEY must be set (32-byte key in 64-char hex or base64)',
    );
  }

  let decoded: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    decoded = Buffer.from(trimmed, 'hex');
  } else {
    decoded = Buffer.from(trimmed, 'base64');
  }

  if (decoded.length !== 32) {
    throw new Error(
      'Invalid AUTH_ENCRYPTION_KEY configuration: key must decode to exactly 32 bytes',
    );
  }
  return decoded;
}

export function hashResetOtp(otp: string, rawKey?: string | null): string {
  const masterKey = parseAuthEncryptionKey(rawKey);
  const otpSubkey = createHmac('sha256', masterKey)
    .update('gastrowise-reset-otp-v1')
    .digest();
  const digest = createHmac('sha256', otpSubkey)
    .update(String(otp))
    .digest('hex');
  return `${OTP_HMAC_PREFIX}${digest}`;
}

export function verifyResetOtp(
  storedOtp: string,
  providedOtp: string,
  rawKey?: string | null,
): boolean {
  if (!storedOtp || !providedOtp) {
    return false;
  }

  const candidate = storedOtp.startsWith(OTP_HMAC_PREFIX)
    ? hashResetOtp(providedOtp, rawKey)
    : String(providedOtp);

  const a = Buffer.from(storedOtp, 'utf8');
  const b = Buffer.from(candidate, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

export function isEncryptedTotpSecret(value?: string | null): boolean {
  return typeof value === 'string' && value.startsWith(TOTP_ENC_PREFIX);
}

export function encryptTotpSecret(
  plaintextSecret: string,
  rawKey?: string | null,
): string {
  if (!plaintextSecret) {
    throw new Error('Cannot encrypt empty TOTP secret');
  }
  const key = parseAuthEncryptionKey(rawKey);
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintextSecret, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return `${TOTP_ENC_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function parseAuthEncryptionKeyRing(
  primaryRawKey?: string | null,
  previousRawKeys?: string | null,
): { primary: Buffer; allKeys: Buffer[] } {
  const primary = parseAuthEncryptionKey(primaryRawKey);
  const allKeys = [primary];

  if (typeof previousRawKeys === 'string' && previousRawKeys.trim()) {
    const entries = previousRawKeys
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    for (const entry of entries) {
      allKeys.push(parseAuthEncryptionKey(entry));
    }
  }

  return { primary, allKeys };
}

export function decryptTotpSecret(
  storedSecret: string,
  rawKey?: string | null,
  previousRawKeys?: string | null,
): string {
  if (!storedSecret) {
    throw new Error('Missing stored TOTP secret');
  }
  // Legacy plaintext TOTP secret compatibility (pre-Phase 2.1 records)
  if (!storedSecret.startsWith(TOTP_ENC_PREFIX)) {
    return storedSecret;
  }

  const { allKeys } = parseAuthEncryptionKeyRing(rawKey, previousRawKeys);
  const rest = storedSecret.slice(TOTP_ENC_PREFIX.length);
  const parts = rest.split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted TOTP secret payload');
  }

  const [ivB64, tagB64, cipherB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(cipherB64, 'base64');

  if (
    iv.length !== AES_GCM_IV_BYTES ||
    authTag.length !== AES_GCM_TAG_BYTES ||
    ciphertext.length === 0
  ) {
    throw new Error('Invalid encrypted TOTP secret parameters');
  }

  let lastError: unknown;
  for (const key of allKeys) {
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(authTag);
      const decrypted = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]);
      return decrypted.toString('utf8');
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('Unable to decrypt TOTP secret with configured key ring');
}
