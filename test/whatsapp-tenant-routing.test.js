import test from 'node:test';
import assert from 'node:assert/strict';
import { extractMessages, parseTenants } from '../src/whatsapp.js';

test('database-resolved pharmacy routes accept customers without a hardcoded test allowlist', () => {
  const pharmacyId = '65a123456789012345678901';
  const tenants = new Map([['123456789', {
    slug: 'green-cross',
    name: 'Green Cross',
    pharmacyId
  }]]);
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: '123456789' },
      messages: [{ id: 'wamid.real-customer', from: '919876543210', type: 'text', text: { body: 'hi' } }]
    }}]}]
  };
  const events = extractMessages(payload, tenants);
  assert.equal(events.length, 1);
  assert.equal(events[0].pharmacySlug, 'green-cross');
  assert.equal(events[0].pharmacyId, pharmacyId);
  assert.equal(events[0].to, '919876543210');
});

test('legacy test tenant routing continues to enforce its recipient allowlist', () => {
  const tenants = parseTenants(JSON.stringify({
    '123456789': { slug: 'green-cross', name: 'Green Cross', testRecipients: ['919999999999'] }
  }));
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: '123456789' },
      messages: [
        { id: 'wamid.allowed', from: '919999999999', type: 'text', text: { body: 'hi' } },
        { id: 'wamid.blocked', from: '919888888888', type: 'text', text: { body: 'hi' } }
      ]
    }}]}]
  };
  assert.equal(extractMessages(payload, tenants).length, 1);
});
