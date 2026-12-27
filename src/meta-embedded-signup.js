import { createHash, randomBytes } from 'node:crypto';

const GRAPH_BASE = version => 'https://graph.facebook.com/' + version;
const cleanId = value => typeof value === 'string' && /^\\d{5,30}$/.test(value) ? value : null;

export function createSignupState() {
  const state = randomBytes(32).toString('base64url');
  return { state, stateHash: createHash('sha256').update(state).digest('hex') };
}

export function normalizeEmbeddedSignupResult(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Meta signup details are missing.');
  const event = typeof value.event === 'string' ? value.event : '';
  if (!['FINISH', 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING'].includes(event)) {
    throw new Error('Meta signup was not completed successfully.');
  }
  const data = value.data && typeof value.data === 'object' ? value.data : {};
  const phoneNumberId = cleanId(data.phone_number_id);
  const wabaId = cleanId(data.waba_id) || cleanId(data.messaging_account_ids?.[0]);
  if (!phoneNumberId || !wabaId) throw new Error('Meta did not return a valid WhatsApp Business Account and phone number.');
  return {
    event,
    phoneNumberId,
    wabaId,
    businessId: cleanId(data.business_id),
    coexistence: event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' || data.is_on_biz_app === true
  };
}

async function graphRequest(version, path, { token, method = 'GET', params = {}, body } = {}) {
  const url = new URL(GRAPH_BASE(version) + '/' + path.replace(/^\\//, ''));
  for (const [key, value] of Object.entries(params)) if (value != null) url.searchParams.set(key, String(value));
  if (token) url.searchParams.set('access_token', token);
  const response = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store'
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) {
    const code = Number(data?.error?.code);
    const error = new Error('Meta Graph API request failed' + (Number.isFinite(code) ? ' (code ' + code + ')' : '') + '.');
    error.metaCode = Number.isFinite(code) ? code : null;
    throw error;
  }
  return data;
}

export async function completeMetaEmbeddedSignup({ code, signupResult, pin, appId, appSecret, graphVersion }) {
  if (typeof code !== 'string' || code.length < 10 || code.length > 4096) throw new Error('Meta authorization code is invalid.');
  if (!/^\\d{5,30}$/.test(appId || '') || typeof appSecret !== 'string' || !appSecret) throw new Error('Meta app credentials are not configured.');
  if (!/^v\\d+\\.\\d+$/.test(graphVersion || '')) throw new Error('WhatsApp Graph API version is not configured.');
  const signup = normalizeEmbeddedSignupResult(signupResult);
  if (!signup.coexistence && !/^\\d{6}$/.test(pin || '')) throw new Error('Enter a six-digit WhatsApp registration PIN.');

  const exchanged = await graphRequest(graphVersion, 'oauth/access_token', {
    params: { client_id: appId, client_secret: appSecret, code }
  });
  const accessToken = exchanged.access_token;
  if (typeof accessToken !== 'string' || accessToken.length < 20) throw new Error('Meta did not return a usable access token.');

  const debug = await graphRequest(graphVersion, 'debug_token', {
    token: appId + '|' + appSecret,
    params: { input_token: accessToken }
  });
  const tokenData = debug.data || {};
  const scopes = new Set([...(tokenData.scopes || []), ...(tokenData.granular_scopes || []).map(x => x.scope).filter(Boolean)]);
  if (tokenData.is_valid !== true || String(tokenData.app_id) !== appId ||
      !scopes.has('whatsapp_business_management') || !scopes.has('whatsapp_business_messaging')) {
    throw new Error('The Meta token is invalid or is missing required WhatsApp permissions.');
  }

  const phoneList = await graphRequest(graphVersion, signup.wabaId + '/phone_numbers', {
    token: accessToken,
    params: { fields: 'id,display_phone_number,verified_name' }
  });
  const phone = (Array.isArray(phoneList.data) ? phoneList.data : []).find(item => String(item.id) === signup.phoneNumberId);
  if (!phone) throw new Error('The selected phone number does not belong to the shared WhatsApp Business Account.');

  if (!signup.coexistence) {
    await graphRequest(graphVersion, signup.phoneNumberId + '/register', {
      token: accessToken,
      method: 'POST',
      body: { messaging_product: 'whatsapp', pin }
    });
  }
  await graphRequest(graphVersion, signup.wabaId + '/subscribed_apps', {
    token: accessToken,
    method: 'POST'
  });

  return {
    accessToken,
    phoneNumberId: signup.phoneNumberId,
    wabaId: signup.wabaId,
    businessId: signup.businessId,
    displayPhoneNumber: typeof phone.display_phone_number === 'string' ? phone.display_phone_number : '',
    verifiedName: typeof phone.verified_name === 'string' ? phone.verified_name : null,
    coexistence: signup.coexistence
  };
}
