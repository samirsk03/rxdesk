import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual
} from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const PASSWORD_COST = 32768;
const PASSWORD_BLOCK_SIZE = 8;
const PASSWORD_PARALLELISM = 1;
const PASSWORD_KEY_LENGTH = 64;
const PASSWORD_MAX_MEMORY = 64 * 1024 * 1024;
export const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

const cleanText = value => typeof value === 'string' ? value.trim() : '';

export function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizePhone(value) {
  const compact = typeof value === 'string' ? value.trim().replace(/[()\s-]/g, '') : '';
  if (/^[6-9]\d{9}$/.test(compact)) return '+91' + compact;
  if (/^\+[1-9]\d{7,14}$/.test(compact)) return compact;
  throw new Error('Enter a valid mobile number, including the country code.');
}

export function validateRegistration(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Enter the pharmacy and owner details.');
  }

  const pharmacyName = cleanText(input.pharmacyName);
  const ownerName = cleanText(input.ownerName);
  const email = normalizeEmail(input.email);
  const phone = normalizePhone(input.phone);
  const addressLine1 = cleanText(input.addressLine1);
  const city = cleanText(input.city);
  const state = cleanText(input.state);
  const postalCode = cleanText(input.postalCode);
  const drugLicenseNumber = cleanText(input.drugLicenseNumber);
  const password = typeof input.password === 'string' ? input.password : '';

  if (pharmacyName.length < 2 || pharmacyName.length > 120) throw new Error('Enter a pharmacy name up to 120 characters.');
  if (ownerName.length < 2 || ownerName.length > 100) throw new Error('Enter an owner or authorised contact name up to 100 characters.');
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Enter a valid business email address.');
  }
  if (addressLine1.length < 4 || addressLine1.length > 200) throw new Error('Enter a pharmacy street address up to 200 characters.');
  if (city.length < 2 || city.length > 100 || state.length < 2 || state.length > 100) throw new Error('Enter a valid city and state.');
  if (!/^\d{6}$/.test(postalCode)) throw new Error('Enter a valid 6-digit Indian PIN code.');
  if (drugLicenseNumber.length > 60) throw new Error('Drug licence number must be 60 characters or fewer.');
  if (password.length < 12 || password.length > 128) {
    throw new Error('Use a password between 12 and 128 characters.');
  }

  return {
    pharmacy: {
      name: pharmacyName,
      address: { line1: addressLine1, city, state, postalCode },
      drugLicenseNumber: drugLicenseNumber || null
    },
    owner: { name: ownerName, email, phone, password }
  };
}

export function makePharmacySlug(name) {
  const base = String(name)
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 38) || 'pharmacy';
  return base + '-' + randomBytes(3).toString('hex');
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, PASSWORD_KEY_LENGTH, {
    N: PASSWORD_COST,
    r: PASSWORD_BLOCK_SIZE,
    p: PASSWORD_PARALLELISM,
    maxmem: PASSWORD_MAX_MEMORY
  });
  return [
    'scrypt',
    PASSWORD_COST,
    PASSWORD_BLOCK_SIZE,
    PASSWORD_PARALLELISM,
    salt.toString('base64url'),
    Buffer.from(key).toString('base64url')
  ].join('$');
}

export async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

  const cost = Number(parts[1]);
  const blockSize = Number(parts[2]);
  const parallelism = Number(parts[3]);
  const salt = Buffer.from(parts[4], 'base64url');
  const expected = Buffer.from(parts[5], 'base64url');

  if (!Number.isSafeInteger(cost) || cost < 16384 || cost > 65536 ||
      !Number.isSafeInteger(blockSize) || blockSize < 1 || blockSize > 16 ||
      !Number.isSafeInteger(parallelism) || parallelism < 1 || parallelism > 4 ||
      salt.length !== 16 || expected.length !== PASSWORD_KEY_LENGTH) return false;

  try {
    const actual = await scrypt(password, salt, expected.length, {
      N: cost,
      r: blockSize,
      p: parallelism,
      maxmem: PASSWORD_MAX_MEMORY
    });
    return timingSafeEqual(Buffer.from(actual), expected);
  } catch {
    return false;
  }
}

export function createSessionToken() {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

export function parseCookies(header = '') {
  const result = {};
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try {
      result[key] = decodeURIComponent(value);
    } catch {
      result[key] = '';
    }
  }
  return result;
}

export function sessionCookie(token, secure = false) {
  return 'rxdesk_session=' + encodeURIComponent(token) +
    '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + SESSION_MAX_AGE_SECONDS +
    (secure ? '; Secure' : '');
}

export function clearSessionCookie(secure = false) {
  return 'rxdesk_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' +
    (secure ? '; Secure' : '');
}
