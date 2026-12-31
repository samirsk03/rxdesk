import { ObjectId } from 'mongodb';
import { connectDatabase } from './database.js';
import { validateLines } from './core.js';
import {
  createWhatsAppServer,
  parseTenants,
  graphSender,
  graphMediaDownloader
} from './whatsapp.js';
import { extract } from './vision.js';

const e = process.env;

async function start() {
  if (e.RXDESK_WHATSAPP_QUEUE_ENABLED !== 'true' || e.NODE_ENV === 'production') {
    throw new Error('The pharmacist queue webhook is development-only. Explicitly enable it outside production.');
  }

  const tenants = parseTenants(e.WHATSAPP_TENANTS_JSON);
  const { client, db } = await connectDatabase(e.MONGO_URI, e.MONGO_DB_NAME || 'rxdesk');
  const pharmacies = db.collection('pharmacies');
  const prescriptions = db.collection('prescriptions');
  const token = e.WHATSAPP_ACCESS_TOKEN;
  const version = e.WHATSAPP_GRAPH_VERSION;

  const savePrescriptionDraft = async ({ pharmacySlug, sourceMessageKey, sourcePhoneNumberId, customerPhone, lines }) => {
    const pharmacy = await pharmacies.findOne({ slug: pharmacySlug, status: 'active' });
    if (!pharmacy) throw new Error('The configured test pharmacy is not registered or active.');

    const safeLines = validateLines(lines);
    const now = new Date();
    const record = {
      pharmacyId: pharmacy._id,
      source: 'whatsapp_test',
      status: 'pending_review',
      draftLabel: 'WhatsApp test prescription',
      sourceMessageKey,
      sourcePhoneNumberId,
      customerPhone,
      lines: safeLines.map(line => ({
        lineId: new ObjectId().toString(),
        rawDraft: [line.name, line.strength, line.form, line.quantity == null ? '' : String(line.quantity) + ' ' + (line.unit || '')]
          .filter(Boolean).join(' '),
        medicineName: line.name,
        strength: line.strength,
        form: line.form,
        quantity: line.quantity,
        status: 'pending'
      })),
      createdBy: null,
      createdAt: now,
      updatedAt: now,
      audit: [{ action: 'created_whatsapp_test_draft', userId: null, at: now }]
    };

    try {
      await prescriptions.insertOne(record);
    } catch (error) {
      if (error?.code !== 11000) throw error;
    }
  };

  const server = createWhatsAppServer({
    verifyToken: e.WHATSAPP_VERIFY_TOKEN,
    appSecret: e.META_APP_SECRET,
    tenants,
    send: graphSender({ token, version }),
    downloadImage: graphMediaDownloader({ token, version }),
    readImage: e.OPENAI_API_KEY && e.OPENAI_MODEL ? extract : null,
    savePrescriptionDraft
  });

  const port = Number(e.WHATSAPP_QUEUE_PORT || 3001);
  server.listen(port, '127.0.0.1', () => {
    console.log(
      'RxDesk WhatsApp pharmacist-queue test listener on 127.0.0.1:' + port +
      '; synthetic test recipients only; no prescription image storage'
    );
  });

  const shutdown = async signal => {
    console.log('RxDesk WhatsApp queue test received ' + signal + '; shutting down.');
    await new Promise(resolve => server.close(resolve));
    await client.close();
    process.exit(0);
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

start().catch(error => {
  console.error('RxDesk WhatsApp queue test could not start:', error?.message || 'Configuration error');
  process.exitCode = 1;
});
