const $ = id => document.getElementById(id);
const money = paise => new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'}).format((Number(paise)||0)/100);
let inventory = [];
let account = null;
let activePage = 'overview';
let editingSku = null;
let dirty = false;
let pendingImport = [];
let prescriptions = [];

function notify(message = '', error = false) {
  const box = $('notice');
  box.textContent = message;
  box.className = error ? 'notice error' : 'notice';
  box.hidden = !message;
}
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (className) node.className = className;
  return node;
}
async function api(path, method = 'GET', data) {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: {
      ...(data !== undefined ? {'Content-Type':'application/json'} : {})
    },
    ...(data !== undefined ? {body:JSON.stringify(data)} : {})
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Request failed');
  return result;
}
const inventoryEndpoint = () => '/api/inventory';
function setDirty(value = true) {
  dirty = value;
  $('saveInventory').disabled = !dirty;
  $('connectionState').innerHTML = '';
  const dot = element('span', undefined, 'status-dot');
  $('connectionState').append(dot, document.createTextNode(dirty ? 'Unsaved changes' : 'Inventory loaded'));
  if (dirty) dot.style.background = '#d39a40';
}
function showWorkspace() {
  $('loginView').hidden = true;
  $('workspace').hidden = false;
  $('logout').hidden = false;
  $('currentPharmacy').hidden = false;
  $('currentPharmacy').textContent = account?.pharmacy?.name || '';
  setPage('overview');
  renderAll();
}
function showLogin() {
  $('loginView').hidden = false;
  $('workspace').hidden = true;
  $('logout').hidden = true;
  $('currentPharmacy').hidden = true;
  account = null;
  inventory = [];
  prescriptions = [];
  dirty = false;
  $('saveInventory').disabled = true;
  $('loginPassword').value = '';
  $('registerPassword').value = '';
  $('confirmPassword').value = '';
  closeEditor();
  closeImport();
  showAuthMode('login');
  notify('');
}
function showAuthMode(mode) {
  const registering = mode === 'register';
  $('loginForm').hidden = registering;
  $('registerForm').hidden = !registering;
  $('loginTab').classList.toggle('active', !registering);
  $('registerTab').classList.toggle('active', registering);
  $('loginTab').setAttribute('aria-selected', String(!registering));
  $('registerTab').setAttribute('aria-selected', String(registering));
  notify('');
}
function setPage(page) {
  activePage = page;
  $('overviewPage').hidden = page !== 'overview';
  $('inventoryPage').hidden = page !== 'inventory';
  $('prescriptionsPage').hidden = page !== 'prescriptions';
  document.querySelectorAll('[data-page]').forEach(button => button.classList.toggle('active', button.dataset.page === page));
  $('pageTitle').textContent = page === 'overview' ? 'Overview' : page === 'inventory' ? 'Inventory' : 'Prescriptions';
  $('pageEyebrow').textContent = page === 'overview' ? 'YOUR PHARMACY' : page === 'inventory' ? 'CATALOGUE MANAGEMENT' : 'PHARMACIST REVIEW';
  $('pageDescription').textContent = page === 'overview'
    ? 'A quick view of your pharmacy inventory.'
    : page === 'inventory' ? 'Manage medicine details, stock quantities and selling prices.' : 'Review AI draft lines before any future inventory matching.';
  notify('');
}
function statusFor(item) {
  if (item.stock === 0) return 'out';
  if (item.stock <= 5) return 'low';
  return 'available';
}
function renderOverview() {
  const totalUnits = inventory.reduce((sum, item) => sum + item.stock, 0);
  const low = inventory.filter(item => item.stock > 0 && item.stock <= 5);
  const out = inventory.filter(item => item.stock === 0);
  const value = inventory.reduce((sum, item) => sum + item.stock * item.pricePaise, 0);
  $('statSkus').textContent = inventory.length.toLocaleString('en-IN');
  $('statUnits').textContent = totalUnits.toLocaleString('en-IN');
  $('statLow').textContent = low.length.toLocaleString('en-IN');
  $('statOut').textContent = out.length.toLocaleString('en-IN');
  $('stockValue').textContent = money(value);
  $('snapshotCount').textContent = inventory.length.toLocaleString('en-IN');
  $('snapshotAvailable').textContent = inventory.filter(item => item.stock > 0).length.toLocaleString('en-IN');
  const list = $('lowStockList');
  list.replaceChildren();
  const attention = [...out, ...low].slice(0, 6);
  if (!attention.length) {
    list.append(element('div', 'No low or out-of-stock medicines. Your catalogue looks healthy.', 'empty-inline'));
    return;
  }
  attention.forEach(item => {
    const row = element('div', undefined, 'low-stock-row');
    const details = element('div');
    details.append(element('div', item.name, 'medicine-primary'));
    details.append(element('div', [item.strength, item.form].filter(Boolean).join(' · ') + ' · ' + item.sku, 'medicine-secondary'));
    const stock = element('span', item.stock === 0 ? 'Out of stock' : item.stock + ' left', 'stock-count' + (item.stock === 0 ? ' zero' : ''));
    row.append(details, stock, element('span', money(item.pricePaise), 'price-text'));
    list.append(row);
  });
}
function renderInventory() {
  const search = $('searchInventory').value.trim().toLowerCase();
  const filter = $('stockFilter').value;
  const rows = $('inventoryRows');
  rows.replaceChildren();
  const visible = inventory.filter(item => {
    const matchesSearch = [item.sku,item.name,item.strength,item.form,item.unit].some(value => String(value).toLowerCase().includes(search));
    const status = statusFor(item);
    return matchesSearch && (filter === 'all' || filter === status || (filter === 'available' && status === 'available'));
  });
  visible.forEach(item => {
    const row = document.createElement('tr');
    const medicine = element('td');
    medicine.append(element('span', item.name, 'table-medicine'));
    medicine.append(element('span', item.strength + ' · ' + item.form, 'table-sub'));
    row.append(medicine);
    row.append(element('td', item.sku, 'sku-cell'));
    row.append(element('td', item.strength));
    row.append(element('td', item.form));
    row.append(element('td', item.unit));
    row.append(element('td', item.stock.toLocaleString('en-IN')));
    row.append(element('td', money(item.pricePaise), 'price-cell'));
    const status = statusFor(item);
    row.append(element('td', status === 'out' ? 'Out of stock' : status === 'low' ? 'Low stock' : 'In stock', 'stock-badge ' + status));
    const actions = element('td');
    const actionWrap = element('div', undefined, 'row-actions');
    const edit = element('button', 'Edit', 'mini-button');
    edit.type = 'button';
    edit.addEventListener('click', () => openEditor(item.sku));
    const remove = element('button', 'Remove', 'mini-button delete');
    remove.type = 'button';
    remove.addEventListener('click', () => removeMedicine(item.sku));
    actionWrap.append(edit, remove);
    actions.append(actionWrap);
    row.append(actions);
    rows.append(row);
  });
  $('inventoryCount').textContent = inventory.length;
  $('tableResultCount').textContent = 'Showing ' + visible.length + ' of ' + inventory.length + ' medicines';
  $('emptyInventory').hidden = visible.length !== 0;
}
function renderAll() {
  renderOverview();
  renderInventory();
  setDirty(dirty);
}
function openEditor(sku = null) {
  editingSku = sku;
  const item = sku ? inventory.find(row => row.sku === sku) : null;
  $('editorTitle').textContent = item ? 'Edit medicine' : 'Add medicine';
  $('fieldSku').value = item?.sku || '';
  $('fieldName').value = item?.name || '';
  $('fieldStrength').value = item?.strength || '';
  $('fieldForm').value = item?.form || '';
  $('fieldUnit').value = item?.unit || '';
  $('fieldStock').value = item?.stock ?? '';
  $('fieldPrice').value = item ? (item.pricePaise / 100).toFixed(2) : '';
  $('medicineEditor').hidden = false;
  $('medicineEditor').scrollIntoView({behavior:'smooth',block:'start'});
  $('fieldSku').focus();
}
function closeEditor() {
  $('medicineEditor').hidden = true;
  $('medicineForm').reset();
  editingSku = null;
}
function removeMedicine(sku) {
  const item = inventory.find(row => row.sku === sku);
  if (!item || !window.confirm('Remove ' + item.name + ' (' + sku + ') from this draft inventory?')) return;
  inventory = inventory.filter(row => row.sku !== sku);
  setDirty(true);
  renderAll();
  notify('Medicine removed from the draft. Select Save changes to update the pharmacy inventory.');
}
function saveMedicine(event) {
  event.preventDefault();
  const sku = $('fieldSku').value.trim();
  const name = $('fieldName').value.trim();
  const strength = $('fieldStrength').value.trim();
  const form = $('fieldForm').value.trim();
  const unit = $('fieldUnit').value.trim();
  const stockText = $('fieldStock').value.trim();
  const priceText = $('fieldPrice').value.trim();
  const stock = Number(stockText);
  const price = Number(priceText);
  if (!sku || !name || !strength || !form || !unit) return notify('Complete all medicine fields.', true);
  if (!/^\d+$/.test(stockText) || !Number.isSafeInteger(stock) || stock < 0) return notify('Stock must be a whole number of zero or more.', true);
  if (!Number.isFinite(price) || price < 0 || !/^\d+(\.\d{1,2})?$/.test(priceText)) return notify('Enter a valid price with up to two decimal places.', true);
  if (price * 100 > 100000000) return notify('Price is above the allowed demo limit.', true);
  const duplicate = inventory.find(row => row.sku.toLowerCase() === sku.toLowerCase() && row.sku !== editingSku);
  if (duplicate) return notify('That SKU already exists. Use a unique SKU for each medicine.', true);
  const item = {sku,name,strength,form,unit,stock,pricePaise:Math.round(price * 100)};
  if (editingSku) {
    const index = inventory.findIndex(row => row.sku === editingSku);
    if (index >= 0) inventory[index] = item;
  } else inventory.push(item);
  closeEditor();
  setDirty(true);
  renderAll();
  notify('Medicine added to your draft. Select Save changes to update the pharmacy inventory.');
}
async function saveInventory() {
  if (!dirty) return;
  $('saveInventory').disabled = true;
  notify('Saving inventory…');
  try {
    const result = await api(inventoryEndpoint(), 'PUT', {items:inventory});
    inventory = result.items;
    setDirty(false);
    renderAll();
    notify('Inventory saved successfully for ' + (account?.pharmacy?.name || 'your pharmacy') + '.');
  } catch (error) {
    setDirty(true);
    notify(error.message, true);
  }
}
async function refreshInventory(showMessage = true) {
  if (dirty && !window.confirm('You have unsaved changes. Refreshing will discard them. Continue?')) return;
  try {
    const result = await api(inventoryEndpoint());
    inventory = result.items;
    setDirty(false);
    renderAll();
    if (showMessage) notify('Inventory refreshed.');
  } catch (error) {
    notify(error.message, true);
  }
}
function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g,'""') + '"';
}
function downloadFile(filename, content, type = 'text/csv;charset=utf-8') {
  const blob = new Blob([content], {type});
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
function downloadTemplate() {
  const header = ['SKU','Name','Strength','Form','Unit','Stock','Price (INR)'];
  downloadFile('rxdesk-inventory-template.csv', header.map(csvCell).join(',') + '\r\n');
}
function exportInventory() {
  const header = ['SKU','Name','Strength','Form','Unit','Stock','Price (INR)'];
  const rows = inventory.map(item => [item.sku,item.name,item.strength,item.form,item.unit,item.stock,(item.pricePaise/100).toFixed(2)]);
  downloadFile('rxdesk-inventory-export.csv',[header,...rows].map(row => row.map(csvCell).join(',')).join('\r\n'));
}
function parseCsv(source) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === '"') {
      if (quoted && source[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (char === ',' && !quoted) {
      row.push(cell); cell = '';
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && source[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some(value => value.trim() !== '')) rows.push(row);
      row = []; cell = '';
    } else cell += char;
  }
  if (quoted) throw new Error('The CSV contains an unfinished quoted field.');
  row.push(cell);
  if (row.some(value => value.trim() !== '')) rows.push(row);
  return rows;
}
function normalizedHeader(value) {
  return String(value).replace(/^\uFEFF/,'').trim().toLowerCase().replace(/[^a-z0-9]/g,'');
}
function prepareImport(source) {
  const rows = parseCsv(source);
  if (rows.length < 2) throw new Error('The CSV must contain a header row and at least one medicine row.');
  const headers = rows[0].map(normalizedHeader);
  const column = aliases => headers.findIndex(header => aliases.includes(header));
  const columns = {
    sku:column(['sku','barcode','itemcode']),
    name:column(['name','medicine','medicinename','brandname']),
    strength:column(['strength']),
    form:column(['form','dosageform']),
    unit:column(['unit','sellingunit','stockunit']),
    stock:column(['stock','stockquantity','quantity']),
    price:column(['price','priceinr','priceperunit','sellingprice'])
  };
  const missing = Object.entries(columns).filter(([,index]) => index < 0).map(([key]) => key);
  if (missing.length) throw new Error('Missing required CSV columns: ' + missing.join(', ') + '. Download the RxDesk template for the correct format.');
  const seen = new Set();
  const valid = [];
  const errors = [];
  rows.slice(1).forEach((cells,index) => {
    const line = index + 2;
    const read = key => String(cells[columns[key]] ?? '').trim();
    const item = {sku:read('sku'),name:read('name'),strength:read('strength'),form:read('form'),unit:read('unit')};
    const stockText = read('stock');
    const priceText = read('price').replace(/^₹\s*/,'');
    const stock = Number(stockText);
    const price = Number(priceText);
    const issues = [];
    for (const key of ['sku','name','strength','form','unit']) if (!item[key]) issues.push(key + ' is required');
    if (!/^\d+$/.test(stockText) || !Number.isSafeInteger(stock) || stock < 0) issues.push('stock must be a whole number of zero or more');
    if (!/^\d+(\.\d{1,2})?$/.test(priceText) || !Number.isFinite(price) || price < 0 || price * 100 > 100000000) issues.push('price must be a valid INR amount with up to 2 decimals');
    const key = item.sku.toLowerCase();
    if (key && seen.has(key)) issues.push('duplicate SKU in CSV');
    if (key) seen.add(key);
    if (issues.length) errors.push('Row ' + line + ': ' + issues.join(', '));
    else {
      item.stock = stock;
      item.pricePaise = Math.round(price * 100);
      const existing = inventory.find(current => current.sku.toLowerCase() === key);
      valid.push({...item,action:existing ? 'Update' : 'Add'});
    }
  });
  return {valid,errors,total:rows.length-1};
}
function closeImport() {
  pendingImport = [];
  $('csvFile').value = '';
  $('importPanel').hidden = true;
  $('importRows').replaceChildren();
  $('importErrors').replaceChildren();
}
function renderImportPreview(result) {
  pendingImport = result.valid;
  $('importPanel').hidden = false;
  $('importSummary').textContent = result.valid.length + ' valid row(s) ready to import; ' + result.errors.length + ' row(s) will be skipped out of ' + result.total + '. Matching SKUs will update existing medicine records.';
  const errors = $('importErrors');
  errors.replaceChildren();
  if (result.errors.length) {
    errors.append(element('strong', 'Rows with issues'));
    const list = element('ul');
    result.errors.slice(0,8).forEach(error => list.append(element('li',error)));
    if (result.errors.length > 8) list.append(element('li','And ' + (result.errors.length-8) + ' more issue(s).'));
    errors.append(list);
  }
  const body = $('importRows');
  body.replaceChildren();
  result.valid.slice(0,12).forEach(item => {
    const row = document.createElement('tr');
    [item.sku,item.name,item.strength,item.stock.toLocaleString('en-IN'),money(item.pricePaise)].forEach(value => row.append(element('td',value)));
    row.append(element('td',item.action,item.action === 'Update' ? 'preview-status update' : 'preview-status'));
    body.append(row);
  });
  if (result.valid.length > 12) {
    const row = document.createElement('tr');
    row.append(element('td', '… ' + (result.valid.length-12) + ' more valid rows', undefined));
    body.append(row);
  }
  $('applyImport').disabled = result.valid.length === 0;
}
function applyImport() {
  if (!pendingImport.length) return;
  const next = new Map(inventory.map(item => [item.sku.toLowerCase(),item]));
  pendingImport.forEach(({action,...item}) => next.set(item.sku.toLowerCase(),item));
  inventory = [...next.values()];
  const imported = pendingImport.length;
  closeImport();
  setDirty(true);
  renderAll();
  notify(imported + ' medicine row(s) imported into the draft. Select Save changes to update the pharmacy inventory.');
}
function renderPrescriptions() {
  const list = $('prescriptionList');
  list.replaceChildren();
  $('emptyPrescriptions').hidden = prescriptions.length !== 0;
  prescriptions.forEach(prescription => {
    const panel = element('article', undefined, 'panel');
    const heading = element('div', undefined, 'panel-heading');
    const title = element('div');
    const sourceLabel = prescription.source === 'whatsapp_test' ? 'WHATSAPP TEST · ' : 'SYNTHETIC TEST · ';
    title.append(element('p', sourceLabel + new Date(prescription.createdAt).toLocaleString(), 'eyebrow'));
    title.append(element('h2', prescription.draftLabel || 'Prescription'));
    const statusText = prescription.deliveryStatus === 'sent' ? 'sent to customer'
      : prescription.deliveryStatus === 'send_failed' ? 'send not confirmed'
      : prescription.deliveryStatus === 'sending' ? 'sending'
      : prescription.status.replaceAll('_',' ');
    heading.append(title, element('span', statusText, 'stock-badge ' + (prescription.deliveryStatus === 'sent' || (!prescription.deliveryStatus && prescription.status === 'verified') ? 'available' : 'low')));
    panel.append(heading);
    prescription.lines.forEach(line => {
      const card = element('div', undefined, 'prescription-line');
      card.append(element('p', 'AI draft: ' + (line.rawDraft || 'Not provided'), 'helper-text'));
      const fields = element('div', undefined, 'form-grid');
      const makeField = (label, value, key) => {
        const wrap = element('label', label, 'form-label');
        const input = element('input'); input.value = value || ''; input.maxLength = key === 'medicineName' ? 150 : 80;
        input.disabled = line.status !== 'pending'; input.dataset.field = key;
        wrap.append(input); fields.append(wrap);
      };
      makeField('Medicine name', line.medicineName, 'medicineName');
      makeField('Strength', line.strength, 'strength');
      makeField('Dosage form', line.form, 'form');
      const quantityWrap = element('label', 'Quantity (optional)', 'form-label');
      const quantity = element('input'); quantity.type='number'; quantity.min='1'; quantity.max='10000'; quantity.step='1'; quantity.value=line.quantity ?? ''; quantity.disabled=line.status !== 'pending'; quantity.dataset.field='quantity';
      quantityWrap.append(quantity); fields.append(quantityWrap);
      card.append(fields);
      const actions = element('div', undefined, 'panel-actions');
      if (line.status === 'pending') {
        const verify = element('button', 'Verify this line', 'button button-primary'); verify.type='button';
        verify.addEventListener('click', () => decidePrescriptionLine(prescription.id, line, card, 'verify'));
        const reject = element('button', 'Reject line', 'button button-secondary'); reject.type='button';
        reject.addEventListener('click', () => decidePrescriptionLine(prescription.id, line, card, 'reject'));
        actions.append(verify, reject);
      } else actions.append(element('span', line.status === 'verified' ? 'Verified by pharmacist' : 'Rejected', 'stock-badge ' + (line.status === 'verified' ? 'available' : 'out')));
      card.append(actions); panel.append(card);
    });
    if (
      prescription.deliveryStatus !== 'sent' &&
      !prescription.deliveryStatus &&
      prescription.status === 'verified' &&
      prescription.lines.length > 0 &&
      prescription.lines.every(line => line.status === 'verified')
    ) {
      const actions = element('div', undefined, 'panel-actions');
      const matchButton = element('button', 'Match Inventory', 'button button-primary');
      matchButton.type = 'button';
      matchButton.dataset.matchButton = 'true';
      matchButton.addEventListener('click', () => matchPrescriptionInventory(prescription.id, panel));
      const resultsBox = element('div');
      resultsBox.dataset.matchResults = 'true';
      resultsBox.hidden = true;
      panel.append(actions, resultsBox);
      actions.append(matchButton);
    }
    if (prescription.deliveryStatus === 'sent') {
      panel.append(element('p', 'The approved test list was sent to the original allowlisted WhatsApp recipient. No order or stock deduction was created.', 'helper-text'));
    } else if (prescription.deliveryStatus === 'send_failed' || prescription.deliveryStatus === 'sending') {
      panel.append(element('p', 'WhatsApp delivery is not confirmed. This prescription is locked to prevent duplicate messages. Check the test chat before taking any further action.', 'helper-text'));
    }
    list.append(panel);
  });
}

async function matchPrescriptionInventory(prescriptionId, panel) {
  const button = panel.querySelector('[data-match-button]');
  const resultsBox = panel.querySelector('[data-match-results]');
  button.disabled = true;
  button.textContent = 'Matching...';
  resultsBox.replaceChildren();
  resultsBox.hidden = true;
  try {
    const result = await api('/api/prescriptions/' + prescriptionId + '/match-inventory', 'POST');
    resultsBox.hidden = false;
    resultsBox.append(element('h3', 'Review exact inventory matches'));
    result.matching.lines.forEach(line => {
      const card = element('div', undefined, 'prescription-line');
      card.append(element('strong', line.medicineName || 'Medicine'));
      if (line.status === 'exact_match_needs_quantity_review') {
        card.append(
          element('p', 'Exact match · SKU: ' + line.sku),
          element('p', 'Available stock: ' + line.stock + ' ' + line.sellingUnit),
          element('p', 'Current price per ' + line.sellingUnit + ': ' + money(line.pricePaise))
        );
        const includeLabel = element('label', 'Include in customer list', 'form-label');
        const include = element('input'); include.type = 'checkbox'; include.checked = true;
        include.dataset.approveLine = line.lineId; include.dataset.sku = line.sku;
        includeLabel.append(include);
        const quantityLabel = element('label', 'Approved quantity', 'form-label');
        const quantity = element('input'); quantity.type = 'number'; quantity.min = '1';
        quantity.max = String(line.stock); quantity.step = '1'; quantity.value = '1';
        quantity.dataset.approveQuantity = line.lineId;
        quantityLabel.append(quantity);
        card.append(includeLabel, quantityLabel);
      } else {
        card.append(element('p', line.status.replaceAll('_', ' '), 'stock-badge low'));
        card.append(element('p', line.reason, 'helper-text'));
      }
      resultsBox.append(card);
    });
    const exact = result.matching.lines.some(line => line.status === 'exact_match_needs_quantity_review');
    const prescription = prescriptions.find(item => item.id === prescriptionId);
    if (exact && prescription?.source === 'whatsapp_test') {
      resultsBox.append(element('p', 'Only exact matches can be sent. Review every selected quantity. The server rechecks pharmacy inventory, stock and current price before sending. This is a list only—not an order; stock is not deducted.', 'helper-text'));
      const approve = element('button', 'Approve & send list to WhatsApp', 'button button-primary');
      approve.type = 'button';
      approve.addEventListener('click', () => approvePrescriptionList(prescriptionId, resultsBox));
      resultsBox.append(approve);
    } else if (exact) {
      resultsBox.append(element('p', 'Preliminary only. Confirm selling quantity and availability manually. No stock reserved; payment disabled.', 'helper-text'));
    } else {
      resultsBox.append(element('p', 'No exact inventory matches are available. No substitutions are suggested.', 'helper-text'));
    }
    notify('Inventory matches loaded. Select the items and quantities you have reviewed.');
  } catch (error) {
    notify(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = 'Match Inventory';
  }
}

async function approvePrescriptionList(prescriptionId, resultsBox) {
  const selected = [...resultsBox.querySelectorAll('[data-approve-line]:checked')];
  const items = selected.map(input => ({
    lineId: input.dataset.approveLine,
    sku: input.dataset.sku,
    quantity: resultsBox.querySelector('[data-approve-quantity="' + input.dataset.approveLine + '"]').value
  }));
  if (!items.length) return notify('Select at least one exact-match medicine.', true);
  const button = [...resultsBox.querySelectorAll('button')].find(item => item.textContent.includes('Approve'));
  button.disabled = true;
  button.textContent = 'Sending approved list…';
  try {
    await api('/api/prescriptions/' + prescriptionId + '/approve-send', 'POST', {items});
    await refreshPrescriptions();
    notify('Pharmacist-approved list sent to the original test customer on WhatsApp.');
  } catch (error) {
    notify(error.message, true);
    button.disabled = false;
    button.textContent = 'Approve & send list to WhatsApp';
  }
}

async function refreshPrescriptions(showMessage = false) {
  try {
    const result = await api('/api/prescriptions');
    prescriptions = result.prescriptions;
    renderPrescriptions();
    if (showMessage) notify('Prescription queue refreshed.');
  } catch (error) { notify(error.message, true); }
}

async function createDemoPrescription() {
  try {
    await api('/api/prescriptions/demo', 'POST', {source:'synthetic_test'});
    await refreshPrescriptions();
    setPage('prescriptions');
    notify('Synthetic test prescription created. Review each line before verifying.');
  } catch (error) { notify(error.message, true); }
}

async function decidePrescriptionLine(prescriptionId, line, card, decision) {
  const values = Object.fromEntries([...card.querySelectorAll('[data-field]')].map(input => [input.dataset.field, input.value]));
  try {
    await api('/api/prescriptions/' + prescriptionId + '/lines/' + line.lineId, 'PATCH', {decision, line:values});
    await refreshPrescriptions();
    notify(decision === 'verify' ? 'Medicine line verified by you.' : 'Medicine line rejected.');
  } catch (error) { notify(error.message, true); }
}
async function enterWorkspace(result) {
  account = result;
  const data = await api(inventoryEndpoint());
  inventory = data.items;
  setDirty(false);
  await refreshPrescriptions();
  showWorkspace();
}

async function login(event) {
  event.preventDefault();
  const button = $('loginForm').querySelector('button[type="submit"]');
  button.disabled = true;
  button.textContent = 'Signing in…';
  try {
    const result = await api('/api/auth/login', 'POST', {
      email: $('loginEmail').value,
      password: $('loginPassword').value
    });
    await enterWorkspace(result);
    notify('Signed in to ' + account.pharmacy.name + '.');
  } catch (error) {
    notify(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = 'Sign in to RxDesk';
  }
}

async function register(event) {
  event.preventDefault();
  const password = $('registerPassword').value;
  if (password !== $('confirmPassword').value) {
    return notify('The passwords do not match.', true);
  }

  const button = $('registerForm').querySelector('button[type="submit"]');
  button.disabled = true;
  button.textContent = 'Creating account…';
  try {
    const result = await api('/api/auth/register', 'POST', {
      pharmacyName: $('pharmacyName').value,
      ownerName: $('ownerName').value,
      email: $('registerEmail').value,
      phone: $('registerPhone').value,
      addressLine1: $('addressLine1').value,
      city: $('city').value,
      state: $('state').value,
      postalCode: $('postalCode').value,
      drugLicenseNumber: $('drugLicenseNumber').value,
      password
    });
    await enterWorkspace(result);
    notify('Pharmacy account created. Your drug licence is recorded as unverified.');
  } catch (error) {
    notify(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = 'Create pharmacy account';
  }
}

async function logout() {
  try {
    await api('/api/auth/logout', 'POST', {});
    showLogin();
  } catch (error) {
    notify(error.message, true);
  }
}

document.querySelectorAll('[data-page]').forEach(button => button.addEventListener('click', () => setPage(button.dataset.page)));
$('loginTab').addEventListener('click', () => showAuthMode('login'));
$('registerTab').addEventListener('click', () => showAuthMode('register'));
$('loginForm').addEventListener('submit', login);
$('registerForm').addEventListener('submit', register);
$('logout').addEventListener('click', logout);
$('refresh').addEventListener('click', () => activePage === 'prescriptions' ? refreshPrescriptions(true) : refreshInventory(true));
$('saveInventory').addEventListener('click', saveInventory);
$('viewInventory').addEventListener('click', () => setPage('inventory'));
$('createDemoPrescription').addEventListener('click', createDemoPrescription);
$('overviewAdd').addEventListener('click', () => { setPage('inventory'); openEditor(); });
$('addMedicine').addEventListener('click', () => openEditor());
$('closeEditor').addEventListener('click', closeEditor);
$('cancelEditor').addEventListener('click', closeEditor);
$('medicineForm').addEventListener('submit', saveMedicine);
$('searchInventory').addEventListener('input', renderInventory);
$('stockFilter').addEventListener('change', renderInventory);
$('downloadTemplate').addEventListener('click', downloadTemplate);
$('exportCsv').addEventListener('click', exportInventory);
$('csvFile').addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) { notify('CSV file must be 5 MB or smaller.', true); event.target.value=''; return; }
  try {
    const result = prepareImport(await file.text());
    renderImportPreview(result);
    notify('CSV preview ready. Review the valid rows and any skipped rows before importing.');
  } catch (error) {
    closeImport();
    notify(error.message, true);
  }
});
$('applyImport').addEventListener('click', applyImport);
$('cancelImport').addEventListener('click', closeImport);
$('cancelImportBottom').addEventListener('click', closeImport);

async function initialize() {
  try {
    await api('/api/config');
    const result = await api('/api/auth/me');
    if (result.authenticated) {
      await enterWorkspace(result);
    } else {
      showLogin();
    }
  } catch (error) {
    notify(error.message, true);
  }
}
initialize();