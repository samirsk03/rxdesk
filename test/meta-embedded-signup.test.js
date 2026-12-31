import test from 'node:test';
import assert from 'node:assert/strict';
import { createSignupState, normalizeEmbeddedSignupResult } from '../src/meta-embedded-signup.js';

test('signup state is random and stored as a SHA-256 digest', () => {
  const a = createSignupState(), b = createSignupState();
  assert.notEqual(a.state, b.state);
  assert.match(a.stateHash, /^[a-f0-9]{64}$/);
  assert.equal(a.stateHash.length, 64);
  assert.equal(a.state.includes('.'), false);
});

test('normalizes successful Embedded Signup v4 result', () => {
  assert.deepEqual(normalizeEmbeddedSignupResult({
    event: 'FINISH',
    data: { phone_number_id: '12345678901', waba_id: '98765432109', business_id: '11223344556' }
  }), {
    event: 'FINISH', phoneNumberId: '12345678901', wabaId: '98765432109',
    businessId: '11223344556', coexistence: false
  });
});

test('recognizes WhatsApp Business App coexistence completion', () => {
  const result = normalizeEmbeddedSignupResult({
    event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
    data: { phone_number_id: '12345678901', waba_id: '98765432109' }
  });
  assert.equal(result.coexistence, true);
});

test('supports current messaging_account_ids session payload', () => {
  const result = normalizeEmbeddedSignupResult({
    event: 'FINISH',
    data: { phone_number_id: '12345678901', messaging_account_ids: ['98765432109'] }
  });
  assert.equal(result.wabaId, '98765432109');
});

test('rejects cancelled or malformed signup results', () => {
  assert.throws(() => normalizeEmbeddedSignupResult({ event: 'CANCEL', data: {} }), /not completed/);
  assert.throws(() => normalizeEmbeddedSignupResult({ event: 'FINISH', data: { phone_number_id: 'abc', waba_id: '12345' } }), /valid WhatsApp/);
});
