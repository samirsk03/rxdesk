const money = value => '₹' + (value / 100).toFixed(2);

const rowTitle = value => String(value || '').trim().slice(0, 24) || 'Medicine';

export function buildMedicineSelectionMessage(prescriptionId, items) {
  if (typeof prescriptionId !== 'string' || !/^[a-f0-9]{24}$/i.test(prescriptionId)) throw Error('Invalid prescription ID.');
  if (!Array.isArray(items) || items.length < 1 || items.length > 10) throw Error('WhatsApp selection lists require 1 to 10 approved items.');
  const rows = items.map(item => {
    if (!item || typeof item.lineId !== 'string' || !/^[a-f0-9]{24}$/i.test(item.lineId) ||
      typeof item.sku !== 'string' || !Number.isSafeInteger(item.stock) || item.stock < 0 ||
      !Number.isSafeInteger(item.pricePaise) || item.pricePaise < 0) throw Error('Invalid approved inventory item.');
    return {
      id: 'rxsel:' + prescriptionId + ':' + item.lineId,
      title: rowTitle(item.name),
      description: (String(item.strength || '') + ' ' + String(item.form || '') + ' · Stock ' + item.stock + ' · ' + money(item.pricePaise)).trim().slice(0, 72)
    };
  });
  return {
    type: 'list',
    header: { type: 'text', text: 'Choose medicines' },
    body: { text: 'Select one medicine to add. You can repeat this step to add more items.' },
    footer: { text: 'Pharmacist approval required' },
    action: { button: 'View medicines', sections: [{ title: 'Verified availability', rows }] }
  };
}

export function buildQuantitySelectionMessage(prescriptionId, lineId, item) {
  if (!/^[a-f0-9]{24}$/i.test(prescriptionId) || !/^[a-f0-9]{24}$/i.test(lineId)) throw Error('Invalid selection.');
  const maximum = Math.min(10, item.stock);
  if (!Number.isSafeInteger(maximum) || maximum < 1) throw Error('This medicine is no longer available.');
  return {
    type: 'list',
    body: { text: 'Choose quantity for ' + String(item.name).slice(0, 80) + '. Available stock: ' + item.stock + '.' },
    footer: { text: 'This is a request, not an order' },
    action: {
      button: 'Choose quantity',
      sections: [{ title: 'Quantity', rows: Array.from({ length: maximum }, (_, index) => ({
        id: 'rxqty:' + prescriptionId + ':' + lineId + ':' + (index + 1),
        title: String(index + 1),
        description: 'Add ' + (index + 1) + ' ' + item.unit
      })) }]
    }
  };
}

export function buildSelectionActionsMessage(prescriptionId, selectedCount) {
  if (!/^[a-f0-9]{24}$/i.test(prescriptionId) || !Number.isSafeInteger(selectedCount) || selectedCount < 1) throw Error('Invalid selection state.');
  return {
    type: 'button',
    body: { text: selectedCount + ' medicine item(s) added. What would you like to do next?' },
    action: { buttons: [
      { type: 'reply', reply: { id: 'rxact:' + prescriptionId + ':add', title: 'Add another' } },
      { type: 'reply', reply: { id: 'rxact:' + prescriptionId + ':submit', title: 'Submit selection' } },
      { type: 'reply', reply: { id: 'rxact:' + prescriptionId + ':cancel', title: 'Cancel' } }
    ] }
  };
}

export function parseSelectionReply(message) {
  if (message?.type !== 'interactive') return null;
  const interactive = message.interactive;
  const id = interactive?.type === 'list_reply' ? interactive.list_reply?.id
    : interactive?.type === 'button_reply' ? interactive.button_reply?.id : null;
  if (typeof id !== 'string' || id.length > 200) return null;
  let match = id.match(/^rxsel:([a-f0-9]{24}):([a-f0-9]{24})$/i);
  if (match) return { action: 'choose_medicine', prescriptionId: match[1], lineId: match[2] };
  match = id.match(/^rxqty:([a-f0-9]{24}):([a-f0-9]{24}):(\d{1,2})$/i);
  if (match) return { action: 'choose_quantity', prescriptionId: match[1], lineId: match[2], quantity: Number(match[3]) };
  match = id.match(/^rxact:([a-f0-9]{24}):(add|submit|cancel)$/i);
  if (match) return { action: match[2], prescriptionId: match[1] };
  return null;
}
