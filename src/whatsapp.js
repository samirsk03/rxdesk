import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { validateLines } from './core.js';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const IMAGE_READING_FAILED_REPLY = 'RxDesk could not complete the AI reading. No quote or order was created. Please have a pharmacist review the image. Use synthetic test images only.';
const IMAGE_NOT_CONFIGURED_REPLY = 'The image was received, but AI reading is not configured on this test service yet. No quote or order was created. Use synthetic test images only.';

function codedError(message, code) {
  const error = Error(message);
  error.code = code;
  return error;
}

async function providerError(response, message, code) {
  const error = codedError(message, code);
  error.status = response.status;
  try {
    const payload = await response.json();
    const providerCode = payload?.error?.code;
    const providerSubcode = payload?.error?.error_subcode;
    if (Number.isSafeInteger(providerCode)) error.providerCode = providerCode;
    if (Number.isSafeInteger(providerSubcode)) error.providerSubcode = providerSubcode;
  } catch {
    // Provider bodies are deliberately not retained or logged.
  }
  return error;
}

function safeErrorDetails(error) {
  return {
    errorName: typeof error?.name === 'string' ? error.name.slice(0, 40) : 'Error',
    ...(typeof error?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(error.code)
      ? { errorCode: error.code }
      : {}),
    ...(Number.isInteger(error?.status) ? { status: error.status } : {}),
    ...(Number.isSafeInteger(error?.providerCode) ? { providerCode: error.providerCode } : {}),
    ...(Number.isSafeInteger(error?.providerSubcode) ? { providerSubcode: error.providerSubcode } : {})
  };
}

// Separate from the local prescription demo. Only approved test recipients are accepted.
const safeEqual = (a, b) => {
  const x = Buffer.from(a ?? '');
  const y = Buffer.from(b ?? '');
  return x.length === y.length && timingSafeEqual(x, y);
};

export function validSignature(raw, signature, secret) {
  return !!secret && typeof signature === 'string' &&
    safeEqual(signature, 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex'));
}

export function parseTenants(raw) {
  const parsed = JSON.parse(raw || '{}');
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw Error('Invalid tenant config');
  const result = new Map();
  for (const [phone, t] of Object.entries(parsed)) {
    if (!/^\d+$/.test(phone) || !t || !/^[-a-z0-9]+$/.test(t.slug) ||
      typeof t.name !== 'string' || !t.name.trim() || t.name.length > 80 ||
      !Array.isArray(t.testRecipients) || !t.testRecipients.length ||
      !t.testRecipients.every(x => typeof x === 'string' && /^\d{7,15}$/.test(x))) {
      throw Error('Invalid tenant config');
    }
    result.set(phone, { slug: t.slug, name: t.name, testRecipients: new Set(t.testRecipients) });
  }
  return result;
}

export function replyFor(message, tenant) {
  if (message.type !== 'text') {
    return 'For your privacy, please do not send prescriptions, medical photos or other sensitive information here. This chat is for general store assistance only.';
  }
  const command = message.text?.body?.trim().toLowerCase();
  if (['hi', 'hello', 'hey', 'start', 'help', 'namaste'].includes(command)) {
    return 'Hello! Welcome to ' + tenant.name + '. This is our general store assistance test chat. Please do not share prescriptions or personal medical information here.';
  }
  return 'This chat supports general store assistance only. Please do not send real prescriptions or personal medical information here.';
}

export function extractMessages(payload, tenants) {
  const found = [];
  if (payload?.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) return found;
  for (const entry of payload.entry) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      if (change?.field !== 'messages') continue;
      const value = change.value;
      const phone = value?.metadata?.phone_number_id;
      const tenant = tenants.get(phone);
      if (!tenant) continue;
      for (const message of Array.isArray(value.messages) ? value.messages : []) {
        if (typeof message?.id !== 'string' || !message.id || message.id.length > 512 ||
          typeof message.from !== 'string' || (tenant.testRecipients && !tenant.testRecipients.has(message.from))) continue;

        const base = { key: phone + ':' + message.id, phone, to: message.from, pharmacySlug: tenant.slug, ...(tenant.pharmacyId ? { pharmacyId: tenant.pharmacyId } : {}) };
        if (message.type === 'image') {
          found.push({
            ...base,
            kind: 'image',
            image: {
              mediaId: message.image?.id,
              mimeType: message.image?.mime_type,
              sha256: message.image?.sha256
            }
          });
        } else if (message.type === 'interactive') {
          const reply = message.interactive?.list_reply || message.interactive?.button_reply;
          if (typeof reply?.id === 'string' && reply.id.length <= 200) {
            found.push({ ...base, kind: 'interactive', interactiveId: reply.id });
          }
        } else {
          found.push({ ...base, kind: 'text', text: replyFor(message, tenant) });
        }
      }
    }
  }
  return found;
}

async function readLimitedBody(response, maxBytes) {
  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null) {
    const length = Number(declaredLength);
    if (!Number.isSafeInteger(length) || length < 0 || length > maxBytes) throw codedError('Image is too large', 'IMAGE_TOO_LARGE');
  }
  if (!response.body) throw codedError('Image response is empty', 'IMAGE_RESPONSE_EMPTY');

  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw codedError('Image is too large', 'IMAGE_TOO_LARGE');
      }
      chunks.push(Buffer.from(part.value));
    }
  } catch (error) {
    try { await reader.cancel(); } catch {}
    throw error;
  }
  return Buffer.concat(chunks, size);
}

function hasValidImageSignature(bytes, mimeType) {
  if (mimeType === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mimeType === 'image/png') return bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mimeType === 'image/webp') return bytes.length >= 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  return false;
}

// A webhook checksum is an optional extra cross-check. Meta's authenticated
// media metadata checksum is mandatory and is always checked against the bytes.
function normalizeWebhookSha256(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value.trim())
    ? value.trim().toLowerCase()
    : null;
}

// Retrieves Meta-hosted media into memory and returns a data URL for Vision.
// No local file or database write is performed.
export function graphMediaDownloader({ token, version, fetcher = fetch, maxBytes = MAX_IMAGE_BYTES }) {
  if (!token || !/^v\d+\.\d+$/.test(version)) throw Error('Set WhatsApp access token and Graph API version');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 12 || maxBytes > MAX_IMAGE_BYTES) throw Error('Invalid image size limit');

  return async ({ mediaId, mimeType, sha256 }) => {
    if (typeof mediaId !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(mediaId)) throw codedError('Invalid media ID', 'MEDIA_ID_INVALID');
    if (!IMAGE_TYPES.has(mimeType)) throw codedError('Unsupported image type', 'MEDIA_TYPE_UNSUPPORTED');
    const webhookSha256 = normalizeWebhookSha256(sha256);

    const headers = { Authorization: 'Bearer ' + token };
    const metadataResponse = await fetcher(
      'https://graph.facebook.com/' + version + '/' + encodeURIComponent(mediaId),
      { headers, signal: AbortSignal.timeout(10000) }
    );
    if (!metadataResponse.ok) throw await providerError(metadataResponse, 'Meta media lookup failed', 'META_MEDIA_LOOKUP_FAILED');
    const metadata = await metadataResponse.json();

    if (metadata.mime_type !== mimeType || typeof metadata.url !== 'string' ||
      typeof metadata.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(metadata.sha256)) {
      throw codedError('Meta media metadata is invalid', 'META_MEDIA_METADATA_INVALID');
    }
    if (webhookSha256 && metadata.sha256.toLowerCase() !== webhookSha256) {
      throw codedError('Image checksum mismatch', 'MEDIA_CHECKSUM_MISMATCH');
    }

    const expectedSize = Number(metadata.file_size);
    if (!Number.isSafeInteger(expectedSize) || expectedSize < 12 || expectedSize > maxBytes) {
      throw codedError('Image is too large or has an invalid size', 'MEDIA_SIZE_INVALID');
    }

    const mediaUrl = new URL(metadata.url);
    if (mediaUrl.protocol !== 'https:' || mediaUrl.hostname !== 'lookaside.fbsbx.com') {
      throw codedError('Untrusted Meta media URL', 'MEDIA_URL_UNTRUSTED');
    }

    const mediaResponse = await fetcher(mediaUrl, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(15000)
    });
    if (!mediaResponse.ok) throw await providerError(mediaResponse, 'Meta image download failed', 'META_IMAGE_DOWNLOAD_FAILED');

    const contentType = mediaResponse.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (contentType !== mimeType) throw codedError('Image content type mismatch', 'MEDIA_CONTENT_TYPE_MISMATCH');

    const bytes = await readLimitedBody(mediaResponse, maxBytes);
    if (bytes.length !== expectedSize || bytes.length > maxBytes) throw codedError('Image size mismatch', 'MEDIA_SIZE_MISMATCH');
    const actualHash = createHash('sha256').update(bytes).digest('hex');
    if (actualHash !== metadata.sha256.toLowerCase() ||
      (webhookSha256 && actualHash !== webhookSha256)) {
      throw codedError('Image checksum mismatch', 'MEDIA_CHECKSUM_MISMATCH');
    }
    if (!hasValidImageSignature(bytes, mimeType)) throw codedError('Image file signature is invalid', 'MEDIA_SIGNATURE_INVALID');

    return 'data:' + mimeType + ';base64,' + bytes.toString('base64');
  };
}

export function formatVisionReply(rawLines) {
  const lines = validateLines(rawLines);
  const shown = lines.slice(0, 12).map((line, index) => {
    const name = (line.name || 'Name unclear').slice(0, 60);
    const strength = (line.strength || 'strength unclear').slice(0, 40);
    const form = (line.form || 'form unclear').slice(0, 40);
    const quantity = line.quantity === null
      ? 'quantity unclear'
      : 'Qty ' + line.quantity + ' ' + (line.unit || 'unit unclear').slice(0, 20);
    const needsReview = line.unclear || !line.name || !line.strength || !line.form ||
      line.quantity === null || !line.unit;
    return (index + 1) + '. ' + name + ' — ' + strength + ' — ' + form + ' — ' + quantity +
      (needsReview ? ' (VERIFY)' : '');
  });
  const remaining = lines.length > shown.length
    ? '\nShowing ' + shown.length + ' of ' + lines.length + ' lines. Pharmacist must review the complete prescription.'
    : '';
  return 'RxDesk AI draft reading — TEST ONLY\n\n' + shown.join('\n') + remaining +
    '\n\nA pharmacist must verify every line. This is not a quote or an order.';
}

export function graphSender({ token, version, fetcher = fetch }) {
  if (!token || !/^v\d+\.\d+$/.test(version)) throw Error('Set WhatsApp access token and Graph API version');
  return async ({ phone, to, text, interactive }) => {
    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      ...(interactive ? { type: 'interactive', interactive } : {
        type: 'text',
        text: { preview_url: false, body: text }
      })
    };
    const response = await fetcher('https://graph.facebook.com/' + version + '/' + phone + '/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw await providerError(response, 'Meta message send failed', 'META_MESSAGE_SEND_FAILED');
  };
}

export function createWhatsAppServer({ verifyToken, appSecret, tenants, send, downloadImage, readImage = null, savePrescriptionDraft = null, now = Date.now }) {
  if (!verifyToken || !appSecret || !tenants?.size || typeof send !== 'function' ||
    typeof downloadImage !== 'function' || (readImage !== null && typeof readImage !== 'function') ||
    (savePrescriptionDraft !== null && typeof savePrescriptionDraft !== 'function') ||
    (savePrescriptionDraft && !readImage)) {
    throw Error('WhatsApp test config is incomplete');
  }

  const sent = new Map();
  const inflight = new Map();
  const response = (res, status, value = '') => {
    res.writeHead(status, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(value);
  };

  async function sendReply(message) {
    try {
      await send(message);
    } catch (error) {
      console.error('RxDesk WhatsApp reply send failed', {
        stage: 'whatsapp_reply_send',
        ...safeErrorDetails(error)
      });
      throw error;
    }
  }

  async function deliver(message) {
    if (sent.has(message.key)) return;
    if (inflight.has(message.key)) return inflight.get(message.key);

    const task = Promise.resolve().then(async () => {
      if (message.kind === 'image') {
        let reply = IMAGE_NOT_CONFIGURED_REPLY;
        if (readImage) {
          let stage = 'meta_media_download';
          try {
            const imageDataUrl = await downloadImage(message.image);
            stage = 'openai_vision_read';
            const medicines = await readImage(imageDataUrl);
            stage = 'format_vision_reply';
            if (savePrescriptionDraft) {
              stage = 'save_pharmacist_queue_draft';
              await savePrescriptionDraft({
                pharmacySlug: message.pharmacySlug,
                sourceMessageKey: message.key,
                sourcePhoneNumberId: message.phone,
                customerPhone: message.to,
                lines: medicines
              });
              reply = 'Your test prescription was received and added to the pharmacist review queue. A pharmacist must verify every line. No quote or order has been created. Synthetic test data only.';
            } else {
              reply = formatVisionReply(medicines);
            }
          } catch (error) {
            // Log only the failed stage, error class and HTTP status. Never log
            // provider response bodies, image data, tokens or patient content.
            console.error('RxDesk image processing failed', {
              stage,
              ...safeErrorDetails(error)
            });
            if (savePrescriptionDraft && stage === 'save_pharmacist_queue_draft') throw error;
            reply = IMAGE_READING_FAILED_REPLY;
          }
        }
        await sendReply({ phone: message.phone, to: message.to, text: reply });
      } else {
        await sendReply(message);
      }
    }).then(() => {
      sent.set(message.key, now());
      while (sent.size > 10000) sent.delete(sent.keys().next().value);
    }).finally(() => inflight.delete(message.key));

    inflight.set(message.key, task);
    return task;
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/health') return response(res, 200, 'ok');
      if (url.pathname !== '/webhooks/whatsapp') return response(res, 404, 'Not found');
      if (req.method === 'GET') {
        const challenge = url.searchParams.get('hub.challenge');
        if (url.searchParams.get('hub.mode') !== 'subscribe' ||
          !safeEqual(url.searchParams.get('hub.verify_token'), verifyToken) ||
          !challenge || !/^\d{1,100}$/.test(challenge)) return response(res, 403, 'Forbidden');
        return response(res, 200, challenge);
      }
      if (req.method !== 'POST') return response(res, 405, 'Method not allowed');
      if (!req.headers['content-type']?.startsWith('application/json')) return response(res, 415, 'JSON required');

      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1024 * 1024) return response(res, 413, 'Too large');
        chunks.push(chunk);
      }
      const raw = Buffer.concat(chunks);
      if (!validSignature(raw, req.headers['x-hub-signature-256'], appSecret)) return response(res, 401, 'Unauthorized');

      let payload;
      try { payload = JSON.parse(raw.toString('utf8')); } catch { return response(res, 400, 'Invalid JSON'); }

      for (const [key, timestamp] of sent) {
        if (now() - timestamp > 7 * 86400000) sent.delete(key);
        else break;
      }
      const messages = extractMessages(payload, tenants);
      await Promise.all(messages.map(deliver));
      return response(res, 200, 'ok');
    } catch {
      return response(res, 502, 'Temporary failure');
    }
  });
}
