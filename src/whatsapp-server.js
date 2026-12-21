import {
  createWhatsAppServer,
  parseTenants,
  graphSender,
  graphMediaDownloader
} from './whatsapp.js';
import { extract } from './vision.js';

const e = process.env;
const visionConfigured = Boolean(e.OPENAI_API_KEY && e.OPENAI_MODEL);

const server = createWhatsAppServer({
  verifyToken: e.WHATSAPP_VERIFY_TOKEN,
  appSecret: e.META_APP_SECRET,
  tenants: parseTenants(e.WHATSAPP_TENANTS_JSON),
  send: graphSender({
    token: e.WHATSAPP_ACCESS_TOKEN,
    version: e.WHATSAPP_GRAPH_VERSION
  }),
  downloadImage: graphMediaDownloader({
    token: e.WHATSAPP_ACCESS_TOKEN,
    version: e.WHATSAPP_GRAPH_VERSION
  }),
  readImage: visionConfigured ? extract : null
});

const port = Number(e.PORT || 3001);
server.listen(port, '0.0.0.0', () => {
  console.log(
    'WhatsApp test webhook listening on ' + port +
    '; Vision AI ' + (visionConfigured ? 'enabled' : 'not configured') +
    '; no server-side image storage'
  );
});
