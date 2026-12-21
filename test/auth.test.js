import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearSessionCookie,
  hashPassword,
  hashSessionToken,
  makePharmacySlug,
  normalizeEmail,
  parseCookies,
  sessionCookie,
  validateRegistration,
  verifyPassword
} from '../src/auth.js';

const registration = {
  pharmacyName: 'Green Cross Pharmacy',
  ownerName: 'Test Owner',
  email: '  OWNER@EXAMPLE.COM ',
  phone: '9876543210',
  addressLine1: 'Shop 4, Main Road',
  city: 'Pune',
  state: 'Maharashtra',
  postalCode: '411001',
  drugLicenseNumber: 'DL-TEST-123',
  password: 'a-long-test-password'
};

test('registration validates details and normalizes email and Indian mobile number', () => {
  const result = validateRegistration(registration);
  assert.equal(result.owner.email, 'owner@example.com');
  assert.equal(result.owner.phone, '+919876543210');
  assert.equal(result.pharmacy.name, 'Green Cross Pharmacy');
  assert.equal(result.pharmacy.address.postalCode, '411001');
  assert.equal(result.pharmacy.drugLicenseNumber, 'DL-TEST-123');
});

test('registration rejects invalid email, phone, PIN code and short passwords', () => {
  assert.throws(() => validateRegistration({ ...registration, email: 'not-an-email' }), /email/i);
  assert.throws(() => validateRegistration({ ...registration, phone: '12345' }), /mobile/i);
  assert.throws(() => validateRegistration({ ...registration, postalCode: '41100' }), /PIN/i);
  assert.throws(() => validateRegistration({ ...registration, password: 'short' }), /12 and 128/i);
});

test('email normalization is stable', () => {
  assert.equal(normalizeEmail('  OWNER@Example.COM '), 'owner@example.com');
});

test('passwords are salted, hashed and verified without storing plaintext', async () => {
  const hash = await hashPassword(registration.password);
  assert.notEqual(hash, registration.password);
  assert.match(hash, /^scrypt\$/);
  assert.equal(await verifyPassword(registration.password, hash), true);
  assert.equal(await verifyPassword('a-different-password', hash), false);
  assert.equal(await verifyPassword(registration.password, 'invalid-hash'), false);
});

test('pharmacy slugs are URL-safe and collision-resistant', () => {
  const first = makePharmacySlug('Green Cross Pharmacy');
  const second = makePharmacySlug('Green Cross Pharmacy');
  assert.match(first, /^green-cross-pharmacy-[a-f0-9]{6}$/);
  assert.notEqual(first, second);
});

test('session cookie is HTTP-only, same-site and secure when requested', () => {
  const cookie = sessionCookie('opaque-token', true);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /Path=\//);
  assert.match(clearSessionCookie(true), /Max-Age=0/);
});

test('cookie parser safely extracts the RxDesk session cookie', () => {
  const cookies = parseCookies('theme=dark; rxdesk_session=opaque-token; other=value');
  assert.equal(cookies.rxdesk_session, 'opaque-token');
  assert.equal(hashSessionToken(cookies.rxdesk_session).length, 64);
});
