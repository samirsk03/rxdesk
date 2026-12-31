import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { createAdminServer } from '../src/server.js';
import { createSessionToken, hashSessionToken } from '../src/auth.js';

function setup({ recipient = '919999999999', stock = 12, alreadySent = false } = {}) {
  const token = createSessionToken();
  const pharmacyId = new ObjectId();
  const userId = new ObjectId();
  const prescriptionId = new ObjectId();
  const lineId = new ObjectId().toString();
  const phoneNumberId = '123456789';
  const pharmacy = {
    _id: pharmacyId, slug: 'green-cross', name: 'Green Cross Pharmacy',
    status: 'active', address: { city: 'Pune', state: 'Maharashtra' }
  };
  const user = { _id: userId, pharmacyId, status: 'active', role: 'owner', name: 'Test Owner', email: 'owner@example.com' };
  const prescription = {
    _id: prescriptionId, pharmacyId, source: 'whatsapp_test', status: 'verified',
    sourcePhoneNumberId: phoneNumberId, customerPhone: recipient,
    lines: [{ lineId, medicineName: 'Paracetamol', strength: '500 mg', form: 'tablet', status: 'verified' }],
    ...(alreadySent ? { delivery: { status: 'sent' } } : {}),
    audit: [], updatedAt: new Date()
  };
  const item = {
    sku: 'MED001', name: 'Paracetamol', strength: '500 mg', form: 'tablet',
    unit: 'strip', stock, pricePaise: 2500
  };
  const sessions = { findOne: async query =>
    query.tokenHash === hashSessionToken(token) ? {
      tokenHash: query.tokenHash, userId, pharmacyId, expiresAt: new Date(Date.now() + 60000)
    } : null
  };
  const users = { findOne: async query => query._id?.equals(userId) ? user : null };
  const pharmacies = { findOne: async query => query._id?.equals(pharmacyId) ? pharmacy : null };
  const inventory = { findOne: async query => query.sku === item.sku ? item : null };
  const prescriptions = {
    findOne: async query => query._id?.equals(prescriptionId) && query.pharmacyId?.equals(pharmacyId) ? prescription : null,
    findOneAndUpdate: async (filter, update) => {
      if (prescription.delivery?.status) return null;
      Object.assign(prescription, update.$set);
      prescription.audit.push(...(update.$push?.audit ? [update.$push.audit] : []));
      return prescription;
    },
    updateOne: async (filter, update) => {
      if (prescription.delivery?.status === filter['delivery.status']) {
        Object.assign(prescription.delivery, {
          status: update.$set['delivery.status'],
          ...(update.$set['delivery.sentAt'] ? { sentAt: update.$set['delivery.sentAt'] } : {}),
          ...(update.$set['delivery.failedAt'] ? { failedAt: update.$set['delivery.failedAt'] } : {})
        });
      }
      return { matchedCount: 1 };
    }
  };
  const collections = { sessions, users, pharmacies, inventory, prescriptions };
  const db = { collection: name => collections[name] };
  const sent = [];
  const server = createAdminServer({
    db, client: {},
    sendWhatsApp: async message => { sent.push(message); },
    whatsappTenants: new Map([[phoneNumberId, {
      slug: 'green-cross', testRecipients: new Set(['919999999999'])
    }]])
  });
  return { server, token, prescription, sent, prescriptionId, lineId, item };
}

async function request(context, body) {
  await new Promise(resolve => context.server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(
      'http://127.0.0.1:' + context.server.address().port +
      '/api/prescriptions/' + context.prescriptionId + '/approve-send',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: 'rxdesk_session=' + context.token
        },
        body: JSON.stringify(body)
      }
    );
    return { status: response.status, body: await response.json() };
  } finally {
    await new Promise(resolve => context.server.close(resolve));
  }
}

test('pharmacist approval sends exact tenant inventory to the original allowlisted WhatsApp recipient once', async () => {
  const context = setup();
  const result = await request(context, {
    items: [{ lineId: context.lineId, sku: context.item.sku, quantity: 2 }]
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.deliveryStatus, 'sent');
  assert.equal(context.sent.length, 1);
  assert.equal(context.sent[0].phone, '123456789');
  assert.equal(context.sent[0].to, '919999999999');
  assert.match(context.sent[0].text, /Paracetamol 500 mg/);
  assert.match(context.sent[0].text, /Total: ₹50.00/);
  assert.equal(context.prescription.delivery.status, 'sent');

  const duplicate = await request(context, {
    items: [{ lineId: context.lineId, sku: context.item.sku, quantity: 2 }]
  });
  assert.equal(duplicate.status, 409);
  assert.equal(context.sent.length, 1);
});

test('approval rejects quantities above stock without sending', async () => {
  const context = setup({ stock: 1 });
  const result = await request(context, {
    items: [{ lineId: context.lineId, sku: context.item.sku, quantity: 2 }]
  });
  assert.equal(result.status, 409);
  assert.equal(context.sent.length, 0);
});

test('approval rejects recipients not on the pharmacy test allowlist', async () => {
  const context = setup({ recipient: '918888888888' });
  const result = await request(context, {
    items: [{ lineId: context.lineId, sku: context.item.sku, quantity: 1 }]
  });
  assert.equal(result.status, 403);
  assert.equal(context.sent.length, 0);
});

test('approval rejects synthetic-only prescriptions', async () => {
  const context = setup();
  context.prescription.source = 'synthetic_test';
  const result = await request(context, {
    items: [{ lineId: context.lineId, sku: context.item.sku, quantity: 1 }]
  });
  assert.equal(result.status, 403);
  assert.equal(context.sent.length, 0);
});

test('approval rejects unverified prescription lines', async () => {
  const context = setup();
  context.prescription.lines[0].status = 'pending';
  const result = await request(context, {
    items: [{ lineId: context.lineId, sku: context.item.sku, quantity: 1 }]
  });
  assert.equal(result.status, 409);
  assert.equal(context.sent.length, 0);
});
