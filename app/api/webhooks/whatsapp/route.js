import { after } from 'next/server';
import { getDatabase } from '../../../../src/vercel-db.js';
import { enqueueWhatsAppWebhook, processWhatsAppQueue, verifyWhatsAppWebhook } from '../../../../src/whatsapp-vercel.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function GET(request) {
  const challenge = verifyWhatsAppWebhook(new URL(request.url), process.env.WHATSAPP_VERIFY_TOKEN);
  if (!challenge) return new Response('Forbidden', { status: 403 });
  return new Response(challenge, { status: 200, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });
}

export async function POST(request) {
  if (process.env.VERCEL_ENV === 'production') {
    return new Response('The WhatsApp test webhook is disabled on production deployments.', { status: 403 });
  }
  try {
    const { db } = await getDatabase();
    const response = await enqueueWhatsAppWebhook(request, db);
    if (response.ok) {
      after(async () => {
        try { await processWhatsAppQueue(db, 5); }
        catch (error) { console.error('RxDesk WhatsApp background processing failed', { name: error?.name || 'Error' }); }
      });
    }
    return response;
  } catch (error) {
    console.error('RxDesk WhatsApp webhook failed', { name: error?.name || 'Error' });
    return new Response('Temporary failure', { status: 503 });
  }
}
