import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptWhatsAppToken,
  encryptWhatsAppToken,
  normalizePhoneNumberId,
  publicWhatsAppConnection
} from '../src/whatsapp-connections.js';

const originalKey = process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY;
const validKey = Buffer.alloc(32, 7).toString('base64');

test('WhatsApp access tokens are encrypted and can be decrypted with the configured key', () => {
  process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY = validKey;
  try {
    const token = 'EAA-test-token-value-that-is-long-enough';
    const encrypted = encryptWhatsAppToken(token);
    assert.notEqual(encrypted.ciphertext, Buffer.from(token).toString('base64'));
    assert.equal(decryptWhatsAppToken(encrypted), token);
  } finally {
    if (originalKey === undefined) delete process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY;
    else process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY = originalKey;
  }
});

test('WhatsApp token encryption rejects missing or incorrectly sized keys', () => {
  delete process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY;
  assert.throws(() => encryptWhatsAppToken('EAA-test-token-value-that-is-long-enough'), /not configured/);
  process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY = Buffer.alloc(16).toString('base64');
  assert.throws(() => encryptWhatsAppToken('EAA-test-token-value-that-is-long-enough'), /32-byte key/);
  if (originalKey === undefined) delete process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY;
  else process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY = originalKey;
});

test('tampered encrypted WhatsApp tokens fail authentication', () => {
  process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY = validKey;
  try {
    const encrypted = encryptWhatsAppToken('EAA-test-token-value-that-is-long-enough');
    encrypted.ciphertext = Buffer.from('tampered').toString('base64');
    assert.throws(() => decryptWhatsAppToken(encrypted));
  } finally {
    if (originalKey === undefined) delete process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY;
    else process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY = originalKey;
  }
});

test('phone number IDs are normalized and validated', () => {
  assert.equal(normalizePhoneNumberId(' 123456789 '), '123456789');
  assert.throws(() => normalizePhoneNumberId('+123456789'));
  assert.throws(() => normalizePhoneNumberId('abc123'));
});

test('public connection view never exposes the encrypted token envelope', () => {
  const view = publicWhatsAppConnection({
    phoneNumberId: '123456789',
    wabaId: '987654321',
    displayPhoneNumber: '+91 90000 00000',
    status: 'connected',
    accessToken: { ciphertext: 'secret' }
  });
  assert.equal(view.phoneNumberId, '123456789');
  assert.equal(Object.hasOwn(view, 'accessToken'), false);
});
