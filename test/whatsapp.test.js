import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import {
  createWhatsAppServer,
  parseTenants,
  graphSender,
  graphMediaDownloader,
  formatVisionReply
} from '../src/whatsapp.js';

const secret = 'test-secret';
const testImage = 'data:image/png;base64,iVBORw0KGgoAAAAA';
const sampleLines = [{
  name: 'Sample A',
  strength: '10 mg',
  form: 'tablet',
  quantity: 10,
  unit: 'tablet',
  unclear: false
}];
const tenants = parseTenants(JSON.stringify({
  '101': { slug: 'a', name: 'Pharmacy A', testRecipients: ['919999999999'] },
  '202': { slug: 'b', name: 'Pharmacy B', testRecipients: ['918888888888'] }
}));

const event = (phone = '101', from = '919999999999', type = 'text', id = 'm1') => ({
  object: 'whatsapp_business_account',
  entry: [{
    changes: [{
      field: 'messages',
      value: {
        metadata: { phone_number_id: phone },
        messages: [{
          id,
          from,
          type,
          text: { body: 'Hi' },
          image: {
            id: 'private-image',
            mime_type: 'image/png',
            sha256: 'a'.repeat(64)
          }
        }]
      }
    }]
  }]
});

async function run(fn, overrides = {}) {
  const calls = [];
  const downloads = [];
  const readInputs = [];
  const downloadImage = overrides.downloadImage ?? (async metadata => {
    downloads.push(metadata);
    return testImage;
  });
  const readImage = Object.hasOwn(overrides, 'readImage')
    ? overrides.readImage
    : async dataUrl => {
        readInputs.push(dataUrl);
        return sampleLines;
      };

  const server = createWhatsAppServer({
    verifyToken: 'verify',
    appSecret: secret,
    tenants,
    send: overrides.send ?? (async message => calls.push(message)),
    downloadImage,
    readImage,
    savePrescriptionDraft: overrides.savePrescriptionDraft ?? null
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (payload, valid = true) => {
    const body = JSON.stringify(payload);
    return fetch(base + '/webhooks/whatsapp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': 'sha256=' +
          createHmac('sha256', valid ? secret : 'wrong').update(body).digest('hex')
      },
      body
    });
  };

  try {
    await fn({ base, post, calls, downloads, readInputs });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('Meta webhook verification challenge and rejected token', () => run(async ({ base }) => {
  const path = '/webhooks/whatsapp?hub.mode=subscribe&hub.challenge=123&hub.verify_token=';
  const ok = await fetch(base + path + 'verify');
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), '123');
  assert.equal((await fetch(base + path + 'wrong')).status, 403);
}));

test('invalid signatures never send', () => run(async ({ post, calls }) => {
  assert.equal((await post(event(), false)).status, 401);
  assert.equal(calls.length, 0);
}));

test('routes by phone ID, deduplicates and ignores unknown or unapproved senders', () =>
  run(async ({ post, calls }) => {
    assert.equal((await post(event())).status, 200);
    await post(event());
    await post(event('999'));
    await post(event('202'));
    await post(event('202', '918888888888'));
    assert.equal(calls.length, 2);
    assert.match(calls[0].text, /Pharmacy A/);
    assert.match(calls[1].text, /Pharmacy B/);
  }));

test('image is retrieved in memory, read by Vision and returned as a draft', () =>
  run(async ({ post, calls, downloads, readInputs }) => {
    assert.equal((await post(event('101', '919999999999', 'image'))).status, 200);
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0].mediaId, 'private-image');
    assert.equal(readInputs[0], testImage);
    assert.match(calls[0].text, /AI draft reading/);
    assert.match(calls[0].text, /Sample A/);
    assert.match(calls[0].text, /Qty 10 tablet/);
    assert.match(calls[0].text, /not a quote or an order/);
    assert.equal(JSON.stringify(calls).includes('private-image'), false);
  }));

test('queue mode saves a pharmacist-review draft and does not send the AI transcription to the customer', () =>
  run(async ({ post, calls }) => {
    const response = await post(event('101', '919999999999', 'image', 'queued-message'));
    assert.equal(response.status, 200);
    assert.equal(calls.length, 1);
    assert.match(calls[0].text, /added to the pharmacist review queue/);
    assert.doesNotMatch(calls[0].text, /Sample A/);
  }, {
    savePrescriptionDraft: async draft => {
      assert.equal(draft.pharmacySlug, 'a');
      assert.equal(draft.sourceMessageKey, '101:queued-message');
      assert.equal(draft.sourcePhoneNumberId, '101');
      assert.equal(draft.customerPhone, '919999999999');
      assert.equal(draft.lines[0].name, 'Sample A');
      assert.equal(draft.lines[0].quantity, 10);
    }
  }));

test('queue persistence failure returns 502 so Meta can retry and sends no success acknowledgement', () =>
  run(async ({ post, calls }) => {
    const response = await post(event('101', '919999999999', 'image', 'retry-message'));
    assert.equal(response.status, 502);
    assert.equal(calls.length, 0);
  }, {
    savePrescriptionDraft: async () => { throw Error('private database detail'); }
  }));

test('Vision failure returns a safe reply without exposing provider errors', () =>
  run(async ({ post, calls }) => {
    await post(event('101', '919999999999', 'image'));
    assert.equal(calls.length, 1);
    assert.match(calls[0].text, /could not complete the AI reading/);
    assert.equal(calls[0].text.includes('private provider error'), false);
  }, {
    readImage: async () => { throw Error('private provider error'); }
  }));

test('outgoing WhatsApp send failure is logged safely and returns 502 for Meta retry', () =>
  run(async ({ post }) => {
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => logs.push(args);
    try {
      const response = await post(event('101', '919999999999', 'image'));
      assert.equal(response.status, 502);
      const entry = logs.find(([message]) => message === 'RxDesk WhatsApp reply send failed');
      assert.ok(entry);
      assert.deepEqual(entry[1], {
        stage: 'whatsapp_reply_send',
        errorName: 'Error',
        errorCode: 'META_MESSAGE_SEND_FAILED',
        status: 401,
        providerCode: 190
      });
      assert.equal(JSON.stringify(logs).includes('private provider detail'), false);
    } finally {
      console.error = originalError;
    }
  }, {
    downloadImage: async () => { throw Error('private image detail'); },
    send: async () => {
      const error = Error('private provider detail');
      error.code = 'META_MESSAGE_SEND_FAILED';
      error.status = 401;
      error.providerCode = 190;
      throw error;
    }
  }));

test('when Vision is not configured, image media is not downloaded', () =>
  run(async ({ post, calls, downloads }) => {
    await post(event('101', '919999999999', 'image'));
    assert.equal(calls.length, 1);
    assert.match(calls[0].text, /AI reading is not configured/);
    assert.equal(downloads.length, 0);
  }, { readImage: null }));

test('local prescription demo not exposed by webhook server', () =>
  run(async ({ base }) => {
    assert.equal((await fetch(base + '/api/config')).status, 404);
  }));

test('Graph media downloader verifies Meta metadata and returns an in-memory data URL', async () => {
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const mediaUrl = 'https://lookaside.fbsbx.com/media/test-image';
  const metadata = {
    mime_type: 'image/png',
    url: mediaUrl,
    sha256,
    file_size: String(bytes.length)
  };
  const requests = [];
  const download = graphMediaDownloader({
    token: 'test-token',
    version: 'v25.0',
    fetcher: async (url, options) => {
      requests.push({ url: String(url), options });
      if (String(url).startsWith('https://graph.facebook.com/')) {
        return new Response(JSON.stringify(metadata), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      return new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'image/png' }
      });
    }
  });

  const dataUrl = await download({
    mediaId: 'media123',
    mimeType: 'image/png',
    sha256
  });

  assert.equal(dataUrl, 'data:image/png;base64,' + bytes.toString('base64'));
  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.headers.Authorization, 'Bearer test-token');
  assert.equal(requests[1].options.redirect, 'error');
  assert.equal(requests[1].url, mediaUrl);
});

test('Graph media downloader relies on authenticated Meta checksum when webhook checksum is missing or non-hex', async () => {
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const mediaUrl = 'https://lookaside.fbsbx.com/media/test-image';
  const metadata = {
    mime_type: 'image/png',
    url: mediaUrl,
    sha256,
    file_size: String(bytes.length)
  };

  for (const webhookSha256 of [undefined, 'not-a-hex-checksum']) {
    let requestCount = 0;
    const download = graphMediaDownloader({
      token: 'test-token',
      version: 'v25.0',
      fetcher: async url => {
        requestCount += 1;
        if (String(url).startsWith('https://graph.facebook.com/')) {
          return new Response(JSON.stringify(metadata), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        return new Response(bytes, {
          status: 200,
          headers: { 'content-type': 'image/png' }
        });
      }
    });

    const dataUrl = await download({
      mediaId: 'media123',
      mimeType: 'image/png',
      sha256: webhookSha256
    });

    assert.equal(dataUrl, 'data:image/png;base64,' + bytes.toString('base64'));
    assert.equal(requestCount, 2);
  }
});

test('Graph media downloader rejects untrusted media hosts', async () => {
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const download = graphMediaDownloader({
    token: 'test-token',
    version: 'v25.0',
    fetcher: async () => new Response(JSON.stringify({
      mime_type: 'image/png',
      url: 'https://example.com/not-meta-media',
      sha256,
      file_size: String(bytes.length)
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  });

  await assert.rejects(
    () => download({ mediaId: 'media123', mimeType: 'image/png', sha256 }),
    /Untrusted Meta media URL/
  );
});

test('Graph media lookup failure keeps safe HTTP and provider error codes', async () => {
  const download = graphMediaDownloader({
    token: 'test-token',
    version: 'v25.0',
    fetcher: async () => new Response(JSON.stringify({
      error: { message: 'private provider detail', code: 190, error_subcode: 123 }
    }), { status: 401, headers: { 'content-type': 'application/json' } })
  });

  const error = await download({
    mediaId: 'media123',
    mimeType: 'image/png',
    sha256: 'a'.repeat(64)
  }).catch(error => error);
  assert.ok(error instanceof Error);
  assert.equal(error.code, 'META_MEDIA_LOOKUP_FAILED');
  assert.equal(error.status, 401);
  assert.equal(error.providerCode, 190);
  assert.equal(error.providerSubcode, 123);
  assert.equal(error.message, 'Meta media lookup failed');
});

test('Graph send request uses configured version and correct recipient', async () => {
  let request;
  const send = graphSender({
    token: 'secret',
    version: 'v99.0',
    fetcher: async (url, options) => {
      request = { url, options };
      return { ok: true };
    }
  });
  await send({ phone: '101', to: '919999999999', text: 'Hello' });
  assert.equal(request.url, 'https://graph.facebook.com/v99.0/101/messages');
  assert.equal(JSON.parse(request.options.body).to, '919999999999');
  assert.equal(request.options.headers.Authorization, 'Bearer secret');
});

test('Graph send failure keeps safe HTTP and provider error codes', async () => {
  const send = graphSender({
    token: 'secret',
    version: 'v25.0',
    fetcher: async () => new Response(JSON.stringify({
      error: { message: 'private provider detail', code: 131047, error_subcode: 10 }
    }), { status: 400, headers: { 'content-type': 'application/json' } })
  });

  const error = await send({
    phone: '101',
    to: '919999999999',
    text: 'Synthetic test reply'
  }).catch(error => error);
  assert.ok(error instanceof Error);
  assert.equal(error.code, 'META_MESSAGE_SEND_FAILED');
  assert.equal(error.status, 400);
  assert.equal(error.providerCode, 131047);
  assert.equal(error.providerSubcode, 10);
  assert.equal(error.message, 'Meta message send failed');
});

test('Vision reply flags unclear fields and caps the number of displayed lines', () => {
  const lines = Array.from({ length: 14 }, (_, index) => ({
    name: 'Medicine ' + index,
    strength: '',
    form: 'tablet',
    quantity: null,
    unit: 'tablet',
    unclear: true
  }));
  const reply = formatVisionReply(lines);
  assert.match(reply, /strength unclear/);
  assert.match(reply, /VERIFY/);
  assert.match(reply, /Showing 12 of 14 lines/);
});
