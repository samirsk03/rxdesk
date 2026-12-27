const normalize = value =>
  String(value ?? '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

export function matchVerifiedPrescription(prescription, inventory) {
  if (prescription?.status !== 'verified') {
    throw new Error('Only fully verified prescriptions can be matched.');
  }

  if (
    !Array.isArray(prescription.lines) ||
    prescription.lines.length === 0 ||
    prescription.lines.some(line => line.status !== 'verified')
  ) {
    throw new Error('Every prescription line must be verified.');
  }

  if (!Array.isArray(inventory)) throw new Error('Invalid inventory.');

  const lines = prescription.lines.map(line => {
    const matches = inventory.filter(item =>
      normalize(item.name) === normalize(line.medicineName) &&
      normalize(item.strength) === normalize(line.strength) &&
      normalize(item.form) === normalize(line.form)
    );

    if (matches.length === 0) {
      return {
        lineId: line.lineId,
        medicineName: line.medicineName,
        status: 'not_found',
        reason: 'No exact inventory match. Manual review required.'
      };
    }

    if (matches.length > 1) {
      return {
        lineId: line.lineId,
        medicineName: line.medicineName,
        status: 'ambiguous',
        reason: 'Multiple exact matches. Pharmacist must choose the correct SKU.'
      };
    }

    const item = matches[0];
    return {
      lineId: line.lineId,
      medicineName: line.medicineName,
      status: 'exact_match_needs_quantity_review',
      sku: item.sku,
      inventoryName: item.name,
      strength: item.strength,
      form: item.form,
      sellingUnit: item.unit,
      stock: item.stock,
      pricePaise: item.pricePaise,
      reason: 'Exact catalog match. Selling quantity and availability still need pharmacist review.'
    };
  });

  return {
    status: 'PRELIMINARY_ONLY',
    lines,
    stockReserved: false,
    paymentAllowed: false
  };
}
