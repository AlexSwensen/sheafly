import { scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export async function verifyLegacyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltB64, keyB64, extra] = stored.split('$');
  if (scheme !== 'scrypt' || !saltB64 || !keyB64 || extra !== undefined) return false;
  const expected = Buffer.from(keyB64, 'base64url');
  if (expected.length !== 64) return false;
  const key = await scryptAsync(password, Buffer.from(saltB64, 'base64url'), expected.length);
  return timingSafeEqual(key, expected);
}
