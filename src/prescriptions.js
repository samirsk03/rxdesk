import { ObjectId } from 'mongodb';

const clean = (value, max = 160) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

export function makeSyntheticPrescription(pharmacyId, createdBy) {
  const now = new Date();
  return {
    pharmacyId,
    source: 'synthetic_test',
    status: 'pending_review',
    draftLabel: 'Synthetic test prescription',
    lines: [
      { lineId: new ObjectId().toString(), rawDraft: 'Paracetamol 500 mg tablet', medicineName: 'Paracetamol', strength: '500 mg', form: 'tablet', quantity: null, status: 'pending' },
      { lineId: new ObjectId().toString(), rawDraft: 'Cetirizine 10 mg', medicineName: 'Cetirizine', strength: '10 mg', form: '', quantity: null, status: 'pending' }
    ],
    createdBy,
    createdAt: now,
    updatedAt: now,
    audit: [{ action: 'created_synthetic_test', userId: createdBy, at: now }]
  };
}

export function normalizePrescriptionLine(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('A medicine line is required.');
  }
  const medicineName = clean(input.medicineName, 150);
  const strength = clean(input.strength, 80);
  const form = clean(input.form, 80);
  const quantity = input.quantity == null || input.quantity === '' ? null : Number(input.quantity);
  if (!medicineName) throw new Error('Enter the medicine name before verifying this line.');
  if (!strength) throw new Error('Enter the strength before verifying this line.');
  if (quantity !== null && (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000)) {
    throw new Error('Quantity must be a whole number between 1 and 10,000.');
  }
  return { medicineName, strength, form, quantity };
}

export function applyLineDecision(prescription, lineId, decision, input, userId) {
  if (!['verify', 'reject'].includes(decision)) throw new Error('Choose verify or reject.');
  const lines = prescription.lines.map(line => ({ ...line }));
  const index = lines.findIndex(line => line.lineId === lineId);
  if (index < 0) throw new Error('Prescription line not found.');
  const now = new Date();
  if (decision === 'verify') {
    const corrected = normalizePrescriptionLine(input);
    lines[index] = {
      ...lines[index],
      ...corrected,
      status: 'verified',
      verifiedBy: userId,
      verifiedAt: now
    };
  } else {
    lines[index] = {
      ...lines[index],
      status: 'rejected',
      rejectedBy: userId,
      rejectedAt: now
    };
  }
  const allReviewed = lines.every(line => line.status === 'verified' || line.status === 'rejected');
  const status = !allReviewed ? 'pending_review'
    : lines.some(line => line.status === 'rejected') ? 'rejected' : 'verified';
  return {
    lines,
    status,
    updatedAt: now,
    audit: [...(prescription.audit || []), {
      action: decision === 'verify' ? 'line_verified' : 'line_rejected',
      lineId,
      userId,
      at: now
    }]
  };
}

export function publicPrescription(prescription) {
  return {
    id: prescription._id.toString(),
    status: prescription.status,
    source: prescription.source,
    draftLabel: prescription.draftLabel,
    lines: prescription.lines.map(line => ({
      lineId: line.lineId,
      rawDraft: line.rawDraft,
      medicineName: line.medicineName,
      strength: line.strength,
      form: line.form,
      quantity: line.quantity,
      status: line.status,
      verifiedAt: line.verifiedAt || null
    })),
    createdAt: prescription.createdAt,
    deliveryStatus: prescription.delivery?.status || null,
    deliveredAt: prescription.delivery?.sentAt || null
  };
}
