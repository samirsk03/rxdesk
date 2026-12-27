import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const KEY_ENV = 'WHATSAPP_TOKEN_ENCRYPTION_KEY';
const ALGORITHM = 'aes-256-gcm';

function encryptionKey() {
  const encoded = process.env[KEY_ENV];
  if (typeof encoded !== 'string' || !encoded) {
    throw new Error(KEY_ENV + ' is not configured.');
  }
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32 || key.toString('base64') !== encoded) {
    throw new Error(KEY_ENV + ' must be a base64-encoded 32-byte key.');
  }
  return key;
}

export function normalizePhoneNumberId(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!/^\d{5,30}$/.test(id)) throw new Error('Invalid WhatsApp Phone Number ID.');
  return id;
}

export function encryptWhatsAppToken(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 8192) {
    throw new Error('Invalid WhatsApp access token.');
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return {
    version: 1,
    algorithm: ALGORITHM,
    iv: iv.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64')
  };
}

export function decryptWhatsAppToken(envelope) {
  if (!envelope || envelope.version !== 1 || envelope.algorithm !== ALGORITHM) {
    throw new Error('Unsupported WhatsApp token encryption envelope.');
  }
  const iv = Buffer.from(envelope.iv || '', 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext || '', 'base64');
  const authTag = Buffer.from(envelope.authTag || '', 'base64');
  if (iv.length !== 12 || !ciphertext.length || authTag.length !== 16) {
    throw new Error('Invalid WhatsApp token encryption envelope.');
  }
  const decipher = createDecipheriv(ALGORITHM, encryptionKey(), iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function publicWhatsAppConnection(connection) {
  if (!connection) return null;
  return {
    phoneNumberId: connection.phoneNumberId,
    displayPhoneNumber: connection.displayPhoneNumber || null,
    verifiedName: connection.verifiedName || null,
    wabaId: connection.wabaId,
    status: connection.status,
    connectedAt: connection.connectedAt || null,
    updatedAt: connection.updatedAt || null
  };
}

export async function getWhatsAppConnectionByPhoneNumberId(db, phoneNumberId) {
  const id = normalizePhoneNumberId(phoneNumberId);
  const connection = await db.collection('whatsapp_connections').findOne({
    phoneNumberId: id,
    status: 'connected'
  });
  return connection || null;
}

export async function getWhatsAppConnectionByPharmacyId(db, pharmacyId) {
  return db.collection('whatsapp_connections').find({
    pharmacyId,
    status: { $in: ['connected', 'needs_reauth', 'disconnected'] }
  }).sort({ updatedAt: -1 }).limit(20).toArray();
}

export async function createWhatsAppConnection(db, {
  pharmacyId, wabaId, phoneNumberId, displayPhoneNumber, verifiedName, accessToken
}) {
  if (!pharmacyId || typeof pharmacyId.toString !== 'function') throw new Error('A pharmacy is required.');
  const normalizedPhoneId = normalizePhoneNumberId(phoneNumberId);
  if (typeof wabaId !== 'string' || !/^\d{5,30}$/.test(wabaId)) throw new Error('Invalid WhatsApp Business Account ID.');
  if (typeof displayPhoneNumber !== 'string' || displayPhoneNumber.length > 40) throw new Error('Invalid display phone number.');
  if (verifiedName != null && (typeof verifiedName !== 'string' || verifiedName.length > 100)) throw new Error('Invalid verified business name.');

  const collection = db.collection('whatsapp_connections');
  const existing = await collection.findOne({ phoneNumberId: normalizedPhoneId });
  if (existing && !existing.pharmacyId.equals(pharmacyId)) {
    throw new Error('This WhatsApp number is already connected to another pharmacy.');
  }
  const now = new Date();
  const encryptedToken = encryptWhatsAppToken(accessToken);
  const record = {
    pharmacyId,
    wabaId,
    phoneNumberId: normalizedPhoneId,
    displayPhoneNumber,
    verifiedName: verifiedName || null,
    accessToken: encryptedToken,
    status: 'connected',
    connectedAt: existing?.connectedAt || now,
    updatedAt: now
  };
  await collection.updateOne(
    { phoneNumberId: normalizedPhoneId, ...(existing ? { pharmacyId } : {}) },
    { $set: record },
    { upsert: !existing }
  );
  return publicWhatsAppConnection(record);
}
