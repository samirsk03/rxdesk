import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { ObjectId } from 'mongodb';
import {
  clearSessionCookie,
  createSessionToken,
  hashPassword,
  hashSessionToken,
  makePharmacySlug,
  parseCookies,
  SESSION_MAX_AGE_SECONDS,
  sessionCookie,
  validateRegistration,
  verifyPassword
} from './auth.js';
import { connectDatabase } from './database.js';
import { validateInventory } from './core.js';
import { makeSyntheticPrescription, applyLineDecision, publicPrescription } from './prescriptions.js';
import { matchVerifiedPrescription } from './matching.js';
import { parseTenants, graphSender } from './whatsapp.js';

const MAX_BODY_BYTES = 7_100_000;
const staticFiles = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8']
};

const send = (res, status, value, extraHeaders = {}) => {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(JSON.stringify(value));
};

const fail = (status, message) => Object.assign(new Error(message), { status });

async function readJson(req) {
  if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
    throw fail(415, 'JSON is required.');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw fail(413, 'Request is too large.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw fail(400, 'The request contains invalid JSON.');
  }
}

function originIsAllowed(req, publicAppUrl) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const expected = publicAppUrl
      ? new URL(publicAppUrl).origin
      : (req.headers['x-forwarded-proto']?.split(',')[0].trim() || 'http') +
        '://' + req.headers.host;
    return new URL(origin).origin === expected;
  } catch {
    return false;
  }
}

function safeAccount(user, pharmacy) {
  return {
    user: {
      id: user._id.toString(),
      name: user.name,
      email: user.email,
      role: user.role
    },
    pharmacy: {
      id: pharmacy._id.toString(),
      name: pharmacy.name,
      slug: pharmacy.slug,
      city: pharmacy.address.city,
      state: pharmacy.address.state,
      drugLicenseStatus: pharmacy.drugLicenseStatus
    }
  };
}

export function createAdminServer({
  db,
  client,
  secureCookies = false,
  publicAppUrl = process.env.PUBLIC_APP_URL || '',
  sendWhatsApp = null,
  whatsappTenants = new Map()
}) {
  if (!db || !client) throw new Error('MongoDB database and client are required.');

  const pharmacies = db.collection('pharmacies');
  const users = db.collection('users');
  const inventory = db.collection('inventory');
  const sessions = db.collection('sessions');
  const prescriptions = db.collection('prescriptions');

  async function findAccount(req) {
    const token = parseCookies(req.headers.cookie).rxdesk_session;
    if (!token || token.length > 256) return null;

    const session = await sessions.findOne({
      tokenHash: hashSessionToken(token),
      expiresAt: { $gt: new Date() }
    });
    if (!session) return null;

    const [user, pharmacy] = await Promise.all([
      users.findOne({ _id: session.userId, status: 'active' }),
      pharmacies.findOne({ _id: session.pharmacyId, status: 'active' })
    ]);
    if (!user || !pharmacy || !user.pharmacyId.equals(pharmacy._id)) return null;
    return { user, pharmacy };
  }

  async function requireAccount(req) {
    const account = await findAccount(req);
    if (!account) throw fail(401, 'Your session has expired. Please sign in again.');
    return account;
  }

  async function issueSession(res, user, pharmacy) {
    const token = createSessionToken();
    const now = new Date();
    await sessions.insertOne({
      tokenHash: hashSessionToken(token),
      userId: user._id,
      pharmacyId: pharmacy._id,
      createdAt: now,
      expiresAt: new Date(now.getTime() + SESSION_MAX_AGE_SECONDS * 1000)
    });
    res.setHeader('Set-Cookie', sessionCookie(token, secureCookies));
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    );

    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;

      if (req.method === 'GET' && staticFiles[path]) {
        const [file, mime] = staticFiles[path];
        res.writeHead(200, {
          'Content-Type': mime,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        });
        return res.end(await readFile(new URL('../public/' + file, import.meta.url)));
      }

      if (req.method === 'GET' && path === '/health') {
        await db.command({ ping: 1 });
        return send(res, 200, { status: 'ok', database: 'connected' });
      }

      if (req.method === 'GET' && path === '/api/config') {
        return send(res, 200, {
          mode: 'mongodb',
          registrationOpen: true,
          visionEnabled: Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_MODEL)
        });
      }

      if (path.startsWith('/api/') &&
          ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) &&
          !originIsAllowed(req, publicAppUrl)) {
        throw fail(403, 'This request origin is not allowed.');
      }

      if (req.method === 'GET' && path === '/api/auth/me') {
        const account = await findAccount(req);
        if (!account) return send(res, 200, { authenticated: false });
        return send(res, 200, { authenticated: true, ...safeAccount(account.user, account.pharmacy) });
      }

      if (req.method === 'POST' && path === '/api/auth/register') {
        const input = validateRegistration(await readJson(req));
        const passwordHash = await hashPassword(input.owner.password);
        const now = new Date();
        const pharmacy = {
          _id: new ObjectId(),
          slug: makePharmacySlug(input.pharmacy.name),
          name: input.pharmacy.name,
          ownerName: input.owner.name,
          email: input.owner.email,
          phone: input.owner.phone,
          address: input.pharmacy.address,
          drugLicenseNumber: input.pharmacy.drugLicenseNumber,
          drugLicenseStatus: 'unverified',
          status: 'active',
          createdAt: now,
          updatedAt: now
        };
        const user = {
          _id: new ObjectId(),
          pharmacyId: pharmacy._id,
          name: input.owner.name,
          email: input.owner.email,
          phone: input.owner.phone,
          passwordHash,
          role: 'owner',
          status: 'active',
          createdAt: now,
          updatedAt: now
        };

        const transaction = client.startSession();
        try {
          await transaction.withTransaction(async () => {
            await pharmacies.insertOne(pharmacy, { session: transaction });
            await users.insertOne(user, { session: transaction });
          });
        } catch (error) {
          if (error.code === 11000) {
            throw fail(409, 'An account with this email already exists. Sign in or use another email.');
          }
          throw error;
        } finally {
          await transaction.endSession();
        }

        await issueSession(res, user, pharmacy);
        return send(res, 201, {
          authenticated: true,
          ...safeAccount(user, pharmacy)
        });
      }

      if (req.method === 'POST' && path === '/api/auth/login') {
        const input = await readJson(req);
        const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
        const password = typeof input?.password === 'string' ? input.password : '';
        if (!email || !password || email.length > 254 || password.length > 128) {
          throw fail(400, 'Enter your email and password.');
        }

        const user = await users.findOne({ email, status: 'active' });
        const passwordMatches = user
          ? await verifyPassword(password, user.passwordHash)
          : false;
        if (!user || !passwordMatches) {
          throw fail(401, 'Invalid email or password.');
        }
        const pharmacy = await pharmacies.findOne({
          _id: user.pharmacyId,
          status: 'active'
        });
        if (!pharmacy) throw fail(403, 'This pharmacy account is not active.');

        await issueSession(res, user, pharmacy);
        return send(res, 200, {
          authenticated: true,
          ...safeAccount(user, pharmacy)
        });
      }

      if (req.method === 'POST' && path === '/api/auth/logout') {
        const token = parseCookies(req.headers.cookie).rxdesk_session;
        if (token) await sessions.deleteOne({ tokenHash: hashSessionToken(token) });
        return send(res, 200, { success: true }, {
          'Set-Cookie': clearSessionCookie(secureCookies)
        });
      }

      if (path === '/api/inventory') {
        const account = await requireAccount(req);
        if (req.method === 'GET') {
          const items = await inventory.find(
            { pharmacyId: account.pharmacy._id },
            { projection: { _id: 0, pharmacyId: 0 } }
          ).sort({ name: 1, sku: 1 }).toArray();
          return send(res, 200, { items });
        }

        if (req.method === 'PUT') {
          const input = await readJson(req);
          let items;
          try {
            items = validateInventory(input.items);
          } catch (error) {
            throw fail(400, error.message);
          }

          const transaction = client.startSession();
          try {
            await transaction.withTransaction(async () => {
              if (items.length) {
                const now = new Date();
                await inventory.bulkWrite(items.map(item => ({
                  updateOne: {
                    filter: { pharmacyId: account.pharmacy._id, sku: item.sku },
                    update: {
                      $set: { ...item, updatedAt: now },
                      $setOnInsert: {
                        pharmacyId: account.pharmacy._id,
                        createdAt: now
                      }
                    },
                    upsert: true
                  }
                })), { ordered: true, session: transaction });
                await inventory.deleteMany({
                  pharmacyId: account.pharmacy._id,
                  sku: { $nin: items.map(item => item.sku) }
                }, { session: transaction });
              } else {
                await inventory.deleteMany(
                  { pharmacyId: account.pharmacy._id },
                  { session: transaction }
                );
              }
            });
          } finally {
            await transaction.endSession();
          }

          return send(res, 200, { items });
        }
      }

      if (path === '/api/prescriptions') {
        const account = await requireAccount(req);
        if (req.method === 'GET') {
          const records = await prescriptions.find({ pharmacyId: account.pharmacy._id },
            { projection: { audit: 0, pharmacyId: 0, createdBy: 0 } }
          ).sort({ createdAt: -1 }).limit(100).toArray();
          return send(res, 200, { prescriptions: records.map(publicPrescription) });
        }
      }

      if (req.method === 'POST' && path === '/api/prescriptions/demo') {
        const account = await requireAccount(req);
        const input = await readJson(req);
        if (input?.source !== 'synthetic_test') throw fail(400, 'Only synthetic test prescriptions can be created in this development build.');
        const record = makeSyntheticPrescription(account.pharmacy._id, account.user._id);
        const result = await prescriptions.insertOne(record);
        record._id = result.insertedId;
        return send(res, 201, { prescription: publicPrescription(record) });
      }

      const inventoryMatchRequest = path.match(
        /^\/api\/prescriptions\/([a-f0-9]{24})\/match-inventory$/i
      );

      if (req.method === 'POST' && inventoryMatchRequest) {
        const account = await requireAccount(req);
        const [, prescriptionId] = inventoryMatchRequest;

        const prescription = await prescriptions.findOne({
          _id: new ObjectId(prescriptionId),
          pharmacyId: account.pharmacy._id
        });

        if (!prescription) throw fail(404, 'Prescription not found.');

        if (
          prescription.status !== 'verified' ||
          !Array.isArray(prescription.lines) ||
          prescription.lines.length === 0 ||
          prescription.lines.some(line => line.status !== 'verified')
        ) {
          throw fail(409, 'Verify every prescription line before matching inventory.');
        }

        const items = await inventory.find(
          { pharmacyId: account.pharmacy._id },
          { projection: { _id: 0, pharmacyId: 0 } }
        ).toArray();

        const matching = matchVerifiedPrescription(prescription, items);
        return send(res, 200, { matching });
      }

      const approvalRequest = path.match(/^\/api\/prescriptions\/([a-f0-9]{24})\/approve-send$/i);
      if (req.method === 'POST' && approvalRequest) {
        const account = await requireAccount(req);
        const [, prescriptionId] = approvalRequest;
        const prescription = await prescriptions.findOne({
          _id: new ObjectId(prescriptionId),
          pharmacyId: account.pharmacy._id
        });
        if (!prescription) throw fail(404, 'Prescription not found.');
        if (prescription.source !== 'whatsapp_test') throw fail(403, 'Only allowlisted WhatsApp test prescriptions can be sent in this development build.');
        if (prescription.status !== 'verified' || !prescription.lines?.length ||
            prescription.lines.some(line => line.status !== 'verified')) {
          throw fail(409, 'Verify every prescription line before approval.');
        }
        if (prescription.delivery?.status) throw fail(409, 'A send attempt already exists for this prescription. Refresh the queue.');
        if (typeof sendWhatsApp !== 'function' || !prescription.sourcePhoneNumberId || !prescription.customerPhone) {
          throw fail(503, 'WhatsApp test sending is not configured for this prescription.');
        }
        const tenant = whatsappTenants.get(prescription.sourcePhoneNumberId);
        if (!tenant || tenant.slug !== account.pharmacy.slug || !tenant.testRecipients.has(prescription.customerPhone)) {
          throw fail(403, 'The original customer is not an allowlisted test recipient for this pharmacy.');
        }
        const input = await readJson(req);
        if (!Array.isArray(input?.items) || input.items.length < 1 || input.items.length > prescription.lines.length) {
          throw fail(400, 'Select at least one verified medicine for the approved list.');
        }
        const selected = [];
        const seen = new Set();
        const requestedBySku = new Map();
        for (const choice of input.items) {
          if (!choice || typeof choice.lineId !== 'string' || typeof choice.sku !== 'string' || seen.has(choice.lineId)) {
            throw fail(400, 'The approved medicine selection is invalid.');
          }
          seen.add(choice.lineId);
          const line = prescription.lines.find(item => item.lineId === choice.lineId && item.status === 'verified');
          if (!line) throw fail(400, 'Only verified prescription lines can be approved.');
          const quantity = Number(choice.quantity);
          if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) {
            throw fail(400, 'Each approved quantity must be a whole number from 1 to 10,000.');
          }
          const item = await inventory.findOne({ pharmacyId: account.pharmacy._id, sku: choice.sku });
          if (!item || item.name.trim().toLowerCase() !== line.medicineName.trim().toLowerCase() ||
              item.strength.trim().toLowerCase() !== line.strength.trim().toLowerCase() ||
              item.form.trim().toLowerCase() !== line.form.trim().toLowerCase()) {
            throw fail(409, 'An approved item no longer matches the verified prescription and inventory. Match inventory again.');
          }
          const combinedQuantity = (requestedBySku.get(item.sku) || 0) + quantity;
          if (combinedQuantity > item.stock) throw fail(409, 'Approved quantity exceeds current stock for ' + item.name + '.');
          requestedBySku.set(item.sku, combinedQuantity);
          selected.push({
            lineId: line.lineId, sku: item.sku, name: item.name, strength: item.strength,
            form: item.form, quantity, unit: item.unit, pricePaise: item.pricePaise
          });
        }
        const totalPaise = selected.reduce((sum, item) => sum + item.quantity * item.pricePaise, 0);
        if (!Number.isSafeInteger(totalPaise)) throw fail(400, 'The approved total is too large.');
        const money = paise => '₹' + (paise / 100).toFixed(2);
        const message = [
          'Pharmacist-reviewed medicine list from ' + account.pharmacy.name + ':',
          '',
          ...selected.map((item, index) =>
            (index + 1) + '. ' + item.name + ' ' + item.strength + ' (' + item.form + ')' +
            '\\n   Qty: ' + item.quantity + ' ' + item.unit +
            ' × ' + money(item.pricePaise) + ' = ' + money(item.quantity * item.pricePaise)
          ),
          '',
          'Total: ' + money(totalPaise),
          '',
          'This is a pharmacist-approved availability and price list, not an order. Reply to the pharmacy to confirm.'
        ].join('\\n');
        const now = new Date();
        const claimed = await prescriptions.findOneAndUpdate(
          { _id: prescription._id, pharmacyId: account.pharmacy._id, status: 'verified', 'delivery.status': { $exists: false } },
          { $set: { delivery: { status: 'sending', approvedItems: selected, totalPaise, approvedBy: account.user._id, approvedAt: now, message }, updatedAt: now },
            $push: { audit: { action: 'whatsapp_test_list_approved', userId: account.user._id, at: now } } },
          { returnDocument: 'after' }
        );
        if (!claimed) throw fail(409, 'This prescription has already been approved or changed. Refresh the queue.');
        try {
          await sendWhatsApp({ phone: prescription.sourcePhoneNumberId, to: prescription.customerPhone, text: message });
        } catch {
          await prescriptions.updateOne(
            { _id: prescription._id, pharmacyId: account.pharmacy._id, 'delivery.status': 'sending' },
            { $set: { 'delivery.status': 'send_failed', 'delivery.failedAt': new Date() } }
          );
          throw fail(502, 'The WhatsApp send could not be confirmed. The prescription is locked against duplicate sends; check the test chat before taking further action.');
        }
        await prescriptions.updateOne(
          { _id: prescription._id, pharmacyId: account.pharmacy._id, 'delivery.status': 'sending' },
          { $set: { 'delivery.status': 'sent', 'delivery.sentAt': new Date() } }
        );
        return send(res, 200, { success: true, deliveryStatus: 'sent' });
      }

      const prescriptionMatch = path.match(/^\/api\/prescriptions\/([a-f0-9]{24})\/lines\/([a-f0-9]{24})$/i);
      if (req.method === 'PATCH' && prescriptionMatch) {
        const account = await requireAccount(req);
        const [, prescriptionId, lineId] = prescriptionMatch;
        const input = await readJson(req);
        const current = await prescriptions.findOne({ _id: new ObjectId(prescriptionId), pharmacyId: account.pharmacy._id });
        if (!current) throw fail(404, 'Prescription not found.');
        if (current.status !== 'pending_review') throw fail(409, 'This prescription is no longer awaiting review.');
        let update;
        try { update = applyLineDecision(current, lineId, input?.decision, input?.line, account.user._id); }
        catch (error) { throw fail(400, error.message); }
        const saved = await prescriptions.findOneAndUpdate(
          { _id: current._id, pharmacyId: account.pharmacy._id, status: 'pending_review', updatedAt: current.updatedAt },
          { $set: update }, { returnDocument: 'after' }
        );
        if (!saved) throw fail(409, 'The prescription changed. Refresh and try again.');
        return send(res, 200, { prescription: publicPrescription(saved) });
      }
      throw fail(404, 'Not found.');
    } catch (error) {
      if (res.headersSent) return;
      if (error?.status) {
        return send(res, error.status, { error: error.message });
      }
      if (error?.code === 11000) {
        return send(res, 409, { error: 'That record already exists.' });
      }
      console.error('RxDesk admin request failed', {
        errorName: typeof error?.name === 'string' ? error.name : 'Error',
        errorCode: typeof error?.code === 'string' || typeof error?.code === 'number'
          ? error.code
          : undefined
      });
      return send(res, 500, { error: 'The request could not be completed. Please try again.' });
    }
  });

  return server;
}

async function start() {
  const { client, db } = await connectDatabase(
    process.env.MONGO_URI,
    process.env.MONGO_DB_NAME || 'rxdesk'
  );
  const secureCookies = process.env.NODE_ENV === 'production' ||
    process.env.COOKIE_SECURE === 'true';
  const whatsappTenants = process.env.WHATSAPP_TENANTS_JSON
    ? parseTenants(process.env.WHATSAPP_TENANTS_JSON)
    : new Map();
  const sendWhatsApp = process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_GRAPH_VERSION
    ? graphSender({ token: process.env.WHATSAPP_ACCESS_TOKEN, version: process.env.WHATSAPP_GRAPH_VERSION })
    : null;
  const server = createAdminServer({
    db, client, secureCookies,
    publicAppUrl: process.env.PUBLIC_APP_URL || '',
    sendWhatsApp, whatsappTenants
  });
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '127.0.0.1';

  server.listen(port, host, () => {
    console.log('RxDesk pharmacy workspace listening at http://' + host + ':' + port);
    console.log('MongoDB connected. Pharmacy registration is enabled.');
    console.log('Customer experience remains WhatsApp-first.');
  });

  const shutdown = async signal => {
    console.log('RxDesk received ' + signal + '; shutting down.');
    await new Promise(resolve => server.close(resolve));
    await client.close();
    process.exit(0);
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start().catch(error => {
    console.error('RxDesk could not start. Check MONGO_URI, database access and network allowlist.');
    console.error(error?.name || 'Error');
    process.exitCode = 1;
  });
}
