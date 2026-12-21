import {test} from 'node:test';import assert from 'node:assert/strict';import {seed,sample,quote,validateInventory} from '../src/core.js';import {validateImage} from '../src/vision.js';
const inv=seed().get('green-cross').inventory;
test('quote prices use inventory integer paise; unavailable excluded',()=>{const q=quote(inv,sample);assert.equal(q.subtotalPaise,14000);assert.deepEqual(q.lines.map(x=>x.status),['available','available','out_of_stock']);assert.equal(q.paymentAllowed,false);});
test('separate pharmacy stock and prices',()=>{const q=quote(seed().get('city-care').inventory,sample);assert.equal(q.subtotalPaise,0);assert.deepEqual(q.lines.map(x=>x.status),['insufficient_stock','not_found','not_found']);assert.equal(q.lines[0].unitPricePaise,800);});
test('no strength substitution or quantity guessing',()=>{const q=quote(inv,[{...sample[0],strength:'20 mg'},{...sample[0],quantity:null},{...sample[0],unclear:true},{...sample[0],unit:'strip'}]);assert.deepEqual(q.lines.map(x=>x.status),['not_found','review','review','review']);assert.equal(q.subtotalPaise,0);});
test('duplicate prescription lines cannot overcount stock',()=>{const q=quote(inv,[{...sample[0],quantity:60},{...sample[0],quantity:30}]);assert.equal(q.lines[1].status,'insufficient_stock');});
test('ambiguous SKU requires review',()=>{const q=quote([...inv,{...inv[0],sku:'duplicate'}],[sample[0]]);assert.equal(q.lines[0].status,'review');});
test('reject invalid inventory and quantity',()=>{assert.throws(()=>validateInventory([{...inv[0],pricePaise:-1}]));assert.throws(()=>validateInventory([inv[0],inv[0]]));assert.throws(()=>quote(inv,[{...sample[0],quantity:1.5}]));});
test('reject invalid image signatures',()=>assert.throws(()=>validateImage('data:image/png;base64,SGVsbG8gd29ybGQh')));

test('reject duplicate SKUs regardless of letter case',()=>assert.throws(()=>validateInventory([{...inv[0],sku:'med-1'},{...inv[0],sku:'MED-1'}])));
