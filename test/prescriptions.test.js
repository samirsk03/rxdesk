import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import {
  makeSyntheticPrescription,
  normalizePrescriptionLine,
  applyLineDecision,
  publicPrescription
} from '../src/prescriptions.js';

test('synthetic prescription starts pending and keeps draft lines unverified', () => {
  const pharmacyId = new ObjectId();
  const prescription = makeSyntheticPrescription(pharmacyId, new ObjectId());
  assert.equal(prescription.pharmacyId, pharmacyId);
  assert.equal(prescription.source, 'synthetic_test');
  assert.equal(prescription.status, 'pending_review');
  assert.equal(prescription.lines.length, 2);
  assert.ok(prescription.lines.every(line => line.status === 'pending'));
});

test('verification requires medicine name and strength', () => {
  assert.throws(() => normalizePrescriptionLine({medicineName:'Paracetamol'}), /strength/i);
  assert.throws(() => normalizePrescriptionLine({strength:'500 mg'}), /medicine name/i);
});

test('quantity must be a positive whole number within the limit', () => {
  assert.throws(() => normalizePrescriptionLine({
    medicineName:'Paracetamol', strength:'500 mg', quantity:1.5
  }), /whole number/i);
  assert.throws(() => normalizePrescriptionLine({
    medicineName:'Paracetamol', strength:'500 mg', quantity:0
  }), /whole number/i);
});

test('one verified line does not verify the whole prescription', () => {
  const prescription = makeSyntheticPrescription(new ObjectId(), new ObjectId());
  const update = applyLineDecision(
    prescription,
    prescription.lines[0].lineId,
    'verify',
    {medicineName:'Paracetamol',strength:'500 mg',form:'tablet',quantity:'2'},
    new ObjectId()
  );
  assert.equal(update.lines[0].status, 'verified');
  assert.equal(update.lines[1].status, 'pending');
  assert.equal(update.status, 'pending_review');
});

test('prescription becomes verified only after every line is individually verified', () => {
  const prescription = makeSyntheticPrescription(new ObjectId(), new ObjectId());
  let current = {...prescription};
  for (const line of prescription.lines) {
    const update = applyLineDecision(
      current, line.lineId, 'verify',
      {medicineName:line.medicineName,strength:line.strength,form:line.form,quantity:'1'},
      new ObjectId()
    );
    current = {...current, ...update};
  }
  assert.equal(current.status, 'verified');
  assert.ok(current.lines.every(line => line.status === 'verified'));
});

test('a rejected line keeps review open until every line is decided', () => {
  const prescription = makeSyntheticPrescription(new ObjectId(), new ObjectId());
  const first = applyLineDecision(
    prescription, prescription.lines[0].lineId, 'reject', {}, new ObjectId()
  );
  assert.equal(first.lines[0].status, 'rejected');
  assert.equal(first.lines[1].status, 'pending');
  assert.equal(first.status, 'pending_review');
  const final = applyLineDecision(
    {...prescription, ...first}, prescription.lines[1].lineId, 'verify',
    {medicineName:'Cetirizine',strength:'10 mg',form:'tablet',quantity:'1'}, new ObjectId()
  );
  assert.equal(final.status, 'rejected');
});

test('unknown line IDs and unsupported decisions are rejected', () => {
  const prescription = makeSyntheticPrescription(new ObjectId(), new ObjectId());
  assert.throws(() => applyLineDecision(prescription, 'not-a-line', 'verify', {}, new ObjectId()), /not found/i);
  assert.throws(() => applyLineDecision(prescription, prescription.lines[0].lineId, 'approve', {}, new ObjectId()), /verify or reject/i);
});

test('public prescription omits tenant IDs, user IDs and audit details', () => {
  const prescription = makeSyntheticPrescription(new ObjectId(), new ObjectId());
  prescription._id = new ObjectId();
  const output = publicPrescription(prescription);
  assert.equal(output.id, prescription._id.toString());
  assert.equal('pharmacyId' in output, false);
  assert.equal('audit' in output, false);
  assert.equal('createdBy' in output, false);
  assert.equal('customerPhone' in output, false);
  assert.equal('sourcePhoneNumberId' in output, false);
  prescription.delivery = { status: 'sent', sentAt: new Date() };
  const delivered = publicPrescription(prescription);
  assert.equal(delivered.deliveryStatus, 'sent');
  assert.ok(delivered.deliveredAt instanceof Date);
  assert.equal('delivery' in delivered, false);
});
