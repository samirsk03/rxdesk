import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMedicineSelectionMessage,
  buildQuantitySelectionMessage,
  buildSelectionActionsMessage,
  parseSelectionReply
} from '../src/whatsapp-selection.js';

const prescriptionId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const lineId = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const item = {
  lineId,
  sku: 'RX-1',
  name: 'Paracetamol 500 mg',
  strength: '500 mg',
  form: 'tablet',
  unit: 'tablet',
  stock: 12,
  pricePaise: 250
};

const listReply = id => ({
  type: 'interactive',
  interactive: { type: 'list_reply', list_reply: { id } }
});
const buttonReply = id => ({
  type: 'interactive',
  interactive: { type: 'button_reply', button_reply: { id } }
});

test('medicine picker is a WhatsApp single-choice list with approved inventory details', () => {
  const message = buildMedicineSelectionMessage(prescriptionId, [item]);
  assert.equal(message.type, 'list');
  assert.equal(message.action.button, 'View medicines');
  assert.equal(message.action.sections[0].rows[0].id, 'rxsel:' + prescriptionId + ':' + lineId);
  assert.match(message.action.sections[0].rows[0].description, /Stock 12/);
});

test('quantity picker offers no more than available stock or ten options', () => {
  const message = buildQuantitySelectionMessage(prescriptionId, lineId, item);
  assert.equal(message.type, 'list');
  assert.equal(message.action.sections[0].rows.length, 10);
  assert.equal(message.action.sections[0].rows[9].id, 'rxqty:' + prescriptionId + ':' + lineId + ':10');
  assert.equal(
    buildQuantitySelectionMessage(prescriptionId, lineId, { ...item, stock: 2 }).action.sections[0].rows.length,
    2
  );
});

test('selection actions offer add another, submit, and cancel', () => {
  const message = buildSelectionActionsMessage(prescriptionId, 2);
  assert.equal(message.type, 'button');
  assert.deepEqual(message.action.buttons.map(button => button.reply.id), [
    'rxact:' + prescriptionId + ':add',
    'rxact:' + prescriptionId + ':submit',
    'rxact:' + prescriptionId + ':cancel'
  ]);
});

test('only known RxDesk interactive reply identifiers are parsed', () => {
  assert.deepEqual(
    parseSelectionReply(listReply('rxsel:' + prescriptionId + ':' + lineId)),
    { action: 'choose_medicine', prescriptionId, lineId }
  );
  assert.deepEqual(
    parseSelectionReply(listReply('rxqty:' + prescriptionId + ':' + lineId + ':3')),
    { action: 'choose_quantity', prescriptionId, lineId, quantity: 3 }
  );
  assert.deepEqual(
    parseSelectionReply(buttonReply('rxact:' + prescriptionId + ':submit')),
    { action: 'submit', prescriptionId }
  );
  assert.equal(parseSelectionReply(listReply('arbitrary')), null);
  assert.equal(parseSelectionReply({ type: 'text', text: { body: 'submit' } }), null);
});

test('invalid prescription ids and unavailable inventory are rejected', () => {
  assert.throws(() => buildMedicineSelectionMessage('bad', [item]));
  assert.throws(() => buildMedicineSelectionMessage(prescriptionId, []));
  assert.throws(() => buildMedicineSelectionMessage(prescriptionId, [{ ...item, stock: -1 }]));
  assert.throws(() => buildQuantitySelectionMessage(prescriptionId, lineId, { ...item, stock: 0 }));
});
