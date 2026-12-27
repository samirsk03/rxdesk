import test from 'node:test';
import assert from 'node:assert/strict';
import { matchVerifiedPrescription } from '../src/matching.js';

const prescription = {
  status: 'verified',
  lines: [{
    lineId: 'line-1',
    medicineName: 'Paracetamol',
    strength: '500 mg',
    form: 'tablet',
    status: 'verified'
  }]
};

const inventory = [{
  sku: 'MED001',
  name: 'Paracetamol',
  strength: '500 mg',
  form: 'tablet',
  unit: 'strip',
  stock: 20,
  pricePaise: 2500
}];

test('matches an exact verified medicine and returns preliminary details', () => {
  const result = matchVerifiedPrescription(prescription, inventory);
  assert.equal(result.lines[0].status, 'exact_match_needs_quantity_review');
  assert.equal(result.lines[0].sku, 'MED001');
  assert.equal(result.lines[0].sellingUnit, 'strip');
  assert.equal(result.stockReserved, false);
  assert.equal(result.paymentAllowed, false);
});

test('normalizes case and whitespace for exact matching', () => {
  const result = matchVerifiedPrescription({
    ...prescription,
    lines: [{
      ...prescription.lines[0],
      medicineName: '  PARACETAMOL ',
      strength: '500   MG',
      form: ' TABLET '
    }]
  }, inventory);
  assert.equal(result.lines[0].sku, 'MED001');
});

test('does not match a different strength or dosage form', () => {
  for (const change of [{ strength: '650 mg' }, { form: 'capsule' }]) {
    const result = matchVerifiedPrescription({
      ...prescription,
      lines: [{ ...prescription.lines[0], ...change }]
    }, inventory);
    assert.equal(result.lines[0].status, 'not_found');
  }
});

test('flags multiple exact matches instead of choosing one', () => {
  const result = matchVerifiedPrescription(prescription, [
    ...inventory,
    { ...inventory[0], sku: 'MED002' }
  ]);
  assert.equal(result.lines[0].status, 'ambiguous');
  assert.equal('sku' in result.lines[0], false);
});

test('rejects prescriptions that are not fully verified', () => {
  assert.throws(
    () => matchVerifiedPrescription({ ...prescription, status: 'pending_review' }, inventory),
    /fully verified/i
  );
  assert.throws(
    () => matchVerifiedPrescription({
      ...prescription,
      lines: [{ ...prescription.lines[0], status: 'rejected' }]
    }, inventory),
    /every prescription line/i
  );
});

test('does not expose pharmacy or user identifiers', () => {
  const result = matchVerifiedPrescription(prescription, inventory);
  assert.equal('pharmacyId' in result, false);
  assert.equal('createdBy' in result, false);
});
