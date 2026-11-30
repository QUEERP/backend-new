import crypto from 'node:crypto';

const CIPHER_ALGORITHM = 'aes-256-gcm';
const FORMAT_PREFIX = 'v1';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

export class TokenCipherError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'TokenCipherError';
  }
}

function parseHexKey(hexKey: string): Buffer {
  if (!/^[0-9a-fA-F]{64}$/.test(hexKey)) {
    throw new TokenCipherError('ENCRYPTION_KEY must be a 64-character hex string (32 bytes)');
  }
  return Buffer.from(hexKey, 'hex');
}

/**
 * Encrypts a QueERP JWT with AES-256-GCM using a fresh 96-bit random IV per record.
 * Format: `v1:<ivHex>:<authTagHex>:<ciphertextHex>`
 */
export function encryptToken(plaintextToken: string, encryptionKeyHex: string): string {
  if (!plaintextToken) {
    throw new TokenCipherError('Cannot encrypt empty token');
  }

  const key = parseHexKey(encryptionKeyHex);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(CIPHER_ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintextToken, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${FORMAT_PREFIX}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypts and authenticates an AES-256-GCM encrypted QueERP JWT.
 * Throws TokenCipherError on tampering, wrong key, or malformed ciphertext.
 */
export function decryptToken(encryptedPayload: string, encryptionKeyHex: string): string {
  const parts = encryptedPayload.split(':');
  if (parts.length !== 4 || parts[0] !== FORMAT_PREFIX) {
    throw new TokenCipherError('Malformed encrypted token format');
  }

  const [, ivHex, tagHex, ciphertextHex] = parts;
  if (!ivHex || !tagHex || !ciphertextHex) {
    throw new TokenCipherError('Incomplete encrypted token segments');
  }

  const key = parseHexKey(encryptionKeyHex);
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(tagHex, 'hex');
  const ciphertext = Buffer.from(ciphertextHex, 'hex');

  if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES || ciphertext.length === 0) {
    throw new TokenCipherError('Invalid encrypted token segment lengths');
  }

  try {
    const decipher = crypto.createDecipheriv(CIPHER_ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (err) {
    throw new TokenCipherError('Failed to decrypt or authenticate token', err);
  }
}
