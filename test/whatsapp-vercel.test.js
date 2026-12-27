import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { enqueueWhatsAppWebhook, verifyWhatsAppWebhook } from '../src/whatsapp-vercel.js';

test('WhatsApp webhook verification uses the configured verify token', () => {
  const valid = new URL('https://rxdesk.example/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=secret-token&hub.challenge=123456');
  const invalid = new URL('https://rxdesk.example/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=123456');
  assert.equal(verifyWhatsAppWebhook(valid, 'secret-token'), '123456');
  assert.equal(verifyWhatsAppWebhook(invalid, 'secret-token'), null);
});

test('WhatsApp webhook resolves the pharmacy from its connected phone number ID', async () => {
  const previousSecret = process.env.META_APP_SECRET;
  process.env.META_APP_SECRET = 'test-meta-secret';
  try {
    const payload = {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'messages', value: {
        metadata: { phone_number_id: '123456789' },
        messages: [
          { id: 'wamid.customer-one', from: '919999999999', type: 'text', text: { body: 'hi' } },
          { id: 'wamid.customer-two', from: '918888888888', type: 'text', text: { body: 'hello' } }
        ]
      }}]}]
    };
    const raw = Buffer.from(JSON.stringify(payload));
    const signature = 'sha256=' + createHmac('sha256', process.env.META_APP_SECRET).update(raw).digest('hex');
    const queued = [];
    const pharmacyId = { toString: () => 'pharmacy-test-id' };
    const db = { collection(name) {
      if (name === 'whatsapp_connections') return {
        find(filter) {
          assert.deepEqual(filter, { phoneNumberId: { $in: ['123456789'] }, status: 'connected' });
          return { async toArray() { return [{ phoneNumberId: '123456789', pharmacyId }]; } };
        }
      };
      if (name === 'pharmacies') return {
        async findOne(filter) {
          assert.equal(filter._id, pharmacyId);
          assert.equal(filter.status, 'active');
          return { _id: pharmacyId, slug: 'green-cross', name: 'Green Cross Pharmacy' };
        }
      };
      if (name === 'whatsapp_events') return {
        async updateOne(filter, update, options) {
          queued.push({ filter, document: update.$setOnInsert, options });
        }
      };
      throw new Error('Unexpected collection: ' + name);
    }};
    const request = new Request('https://rxdesk.example/api/webhooks/whatsapp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': signature },
      body: raw
    });
    const response = await enqueueWhatsAppWebhook(request, db);
    assert.equal(response.status, 200);
    assert.equal(queued.length, 2);
    assert.equal(queued[0].document.messageKey, '123456789:wamid.customer-one');
    assert.equal(queued[1].document.messageKey, '123456789:wamid.customer-two');
    assert.equal(queued[0].document.pharmacySlug, 'green-cross');
    assert.equal(queued[0].document.pharmacyId, pharmacyId);
    assert.equal(queued[0].document.status, 'pending');
  } finally {
    if (previousSecret === undefined) delete process.env.META_APP_SECRET;
    else process.env.META_APP_SECRET = previousSecret;
  }
});
