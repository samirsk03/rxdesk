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

test('WhatsApp webhook queues only allowlisted synthetic recipients', async () => {
  const previousSecret = process.env.META_APP_SECRET;
  const previousTenants = process.env.WHATSAPP_TENANTS_JSON;
  process.env.META_APP_SECRET = 'test-meta-secret';
  process.env.WHATSAPP_TENANTS_JSON = JSON.stringify({
    '123456789': { slug: 'green-cross', name: 'Green Cross Pharmacy', testRecipients: ['919999999999'] }
  });
  try {
    const payload = {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'messages', value: {
        metadata: { phone_number_id: '123456789' },
        messages: [
          { id: 'wamid.allowed', from: '919999999999', type: 'text', text: { body: 'hi' } },
          { id: 'wamid.not-allowed', from: '918888888888', type: 'text', text: { body: 'hi' } }
        ]
      }}]}]
    };
    const raw = Buffer.from(JSON.stringify(payload));
    const signature = 'sha256=' + createHmac('sha256', process.env.META_APP_SECRET).update(raw).digest('hex');
    const queued = [];
    const db = { collection(name) {
      assert.equal(name, 'whatsapp_events');
      return { async updateOne(filter, update, options) {
        queued.push({ filter, document: update.$setOnInsert, options });
      }};
    }};
    const request = new Request('https://rxdesk.example/api/webhooks/whatsapp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': signature },
      body: raw
    });
    const response = await enqueueWhatsAppWebhook(request, db);
    assert.equal(response.status, 200);
    assert.equal(queued.length, 1);
    assert.equal(queued[0].document.messageKey, '123456789:wamid.allowed');
    assert.equal(queued[0].document.pharmacySlug, 'green-cross');
    assert.equal(queued[0].document.status, 'pending');
  } finally {
    if (previousSecret === undefined) delete process.env.META_APP_SECRET;
    else process.env.META_APP_SECRET = previousSecret;
    if (previousTenants === undefined) delete process.env.WHATSAPP_TENANTS_JSON;
    else process.env.WHATSAPP_TENANTS_JSON = previousTenants;
  }
});
