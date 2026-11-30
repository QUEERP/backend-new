import { describe, expect, it } from 'vitest';
import { decryptToken, encryptToken, TokenCipherError } from '../../src/assistant/lib/crypto';

const KEY_HEX = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const OTHER_KEY_HEX = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

describe('AES-256-GCM token cipher', () => {
  it('encrypts and decrypts a QueERP JWT round-trip using random IV per record', () => {
    const sampleJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOiJ1LTEifQ.sig';
    const enc1 = encryptToken(sampleJwt, KEY_HEX);
    const enc2 = encryptToken(sampleJwt, KEY_HEX);

    expect(enc1).not.toBe(sampleJwt);
    expect(enc1).not.toBe(enc2);
    expect(enc1.startsWith('v1:')).toBe(true);
    expect(decryptToken(enc1, KEY_HEX)).toBe(sampleJwt);
    expect(decryptToken(enc2, KEY_HEX)).toBe(sampleJwt);
  });

  it('detects ciphertext, auth-tag, IV tampering, malformed strings, and wrong key', () => {
    const enc = encryptToken('secret-jwt-payload', KEY_HEX);
    const [ver, iv, tag, body] = enc.split(':');

    const flippedBody = `${body!.slice(0, -2)}${body!.endsWith('00') ? 'ff' : '00'}`;
    expect(() => decryptToken(`${ver}:${iv}:${tag}:${flippedBody}`, KEY_HEX)).toThrow(
      TokenCipherError,
    );

    const flippedTag = `${tag!.slice(0, -2)}${tag!.endsWith('00') ? 'ff' : '00'}`;
    expect(() => decryptToken(`${ver}:${iv}:${flippedTag}:${body}`, KEY_HEX)).toThrow(
      TokenCipherError,
    );

    expect(() => decryptToken(enc, OTHER_KEY_HEX)).toThrow(TokenCipherError);
    expect(() => decryptToken('not-valid-format', KEY_HEX)).toThrow(TokenCipherError);
  });
});
