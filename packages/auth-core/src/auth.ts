import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const SCRYPT_OPTS = { N: 16384, r: 16, p: 1, maxmem: 128 * 16384 * 16 * 2 };

function scryptDerive(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, 64, SCRYPT_OPTS, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export const SESSION_COOKIE_NAME = 'plant_session';
export const SESSION_TTL_SECS = 8 * 60 * 60;

export function publicOrigin() {
  const origin = process.env.PUBLIC_ORIGIN;
  if (!origin || new URL(origin).origin !== origin)
    throw new Error('PUBLIC_ORIGIN harus berupa origin tanpa path.');
  const local =
    process.env.ALLOW_INSECURE_LOCAL_HTTP === 'true' &&
    process.env.NODE_ENV !== 'production' &&
    new URL(origin).hostname === 'localhost';
  if (!origin.startsWith('https://') && !local) throw new Error('HTTPS diwajibkan.');
  return origin;
}

/**
 * Produces scrypt hashes compatible with both legacy Better Auth rows and Rust `plant-auth`
 * (`<32-hex-salt>:<128-hex-key>`, NFKC-normalized password, UTF-8 hex salt string).
 * Rust `plant-auth` automatically upgrades these to Argon2id on login.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const key = await scryptDerive(password, salt);
  return `${salt}:${key.toString('hex')}`;
}

export async function verifyPassword({
  hash,
  password,
}: {
  hash: string;
  password: string;
}): Promise<boolean> {
  const parts = hash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (salt.length !== 32 || expectedHex.length !== 128) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  if (expected.length !== 64) return false;
  const derived = await scryptDerive(password, salt);
  return timingSafeEqual(derived, expected);
}

export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function extractSessionCookie(cookieHeader: string): string | null {
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    if (name !== SESSION_COOKIE_NAME) continue;
    const val = part.slice(idx + 1).trim();
    if (val && val.length <= 256) return val;
  }
  return null;
}

export function buildSessionSetCookie(rawToken: string): string {
  const secure = publicOrigin().startsWith('https://') ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=${rawToken}; Max-Age=${SESSION_TTL_SECS}; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

export function buildSessionClearCookie(): string {
  const secure = publicOrigin().startsWith('https://') ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure}`;
}
