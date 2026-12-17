import {createWhatsAppServer,parseTenants,graphSender} from './whatsapp.js';
const e=process.env;
const server=createWhatsAppServer({verifyToken:e.WHATSAPP_VERIFY_TOKEN,appSecret:e.META_APP_SECRET,tenants:parseTenants(e.WHATSAPP_TENANTS_JSON),send:graphSender({token:e.WHATSAPP_ACCESS_TOKEN,version:e.WHATSAPP_GRAPH_VERSION})});
const port=Number(e.PORT||3001);
server.listen(port,'0.0.0.0',()=>console.log(`WhatsApp test webhook listening on ${port}; general support only`));
