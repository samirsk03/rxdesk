import { createHmac, timingSafeEqual } from 'node:crypto';
import http from 'node:http';

// Separate from the local prescription demo. General support only, test recipients only.
const safeEqual = (a,b) => { const x=Buffer.from(a??''); const y=Buffer.from(b??''); return x.length===y.length && timingSafeEqual(x,y); };
export function validSignature(raw, signature, secret) {
  return !!secret && typeof signature==='string' && safeEqual(signature, 'sha256='+createHmac('sha256',secret).update(raw).digest('hex'));
}
export function parseTenants(raw) {
  const parsed=JSON.parse(raw||'{}');
  if(!parsed || Array.isArray(parsed) || typeof parsed!=='object') throw Error('Invalid tenant config');
  const result=new Map();
  for(const [phone,t] of Object.entries(parsed)) {
    if(!/^\d+$/.test(phone)||!t||!/^[-a-z0-9]+$/.test(t.slug)||typeof t.name!=='string'||!t.name.trim()||t.name.length>80||!Array.isArray(t.testRecipients)||!t.testRecipients.length||!t.testRecipients.every(x=>typeof x==='string'&&/^\d{7,15}$/.test(x))) throw Error('Invalid tenant config');
    result.set(phone,{slug:t.slug,name:t.name,testRecipients:new Set(t.testRecipients)});
  }
  return result;
}
export function replyFor(message,tenant) {
  if(message.type!=='text') return 'For your privacy, please do not send prescriptions, medical photos or other sensitive information here. This chat is for general store assistance only.';
  const command=message.text?.body?.trim().toLowerCase();
  if(['hi','hello','hey','start','help','namaste'].includes(command)) return `Hello! Welcome to ${tenant.name}. This is our general store assistance test chat. Please do not share prescriptions or personal medical information here.`;
  return 'This chat supports general store assistance only. Please do not share medical information or medicine order requests here.';
}
export function extractMessages(payload,tenants) {
  const found=[];
  if(payload?.object!=='whatsapp_business_account'||!Array.isArray(payload.entry)) return found;
  for(const entry of payload.entry) for(const change of Array.isArray(entry?.changes)?entry.changes:[]) {
    if(change?.field!=='messages') continue;
    const v=change.value; const phone=v?.metadata?.phone_number_id; const tenant=tenants.get(phone);
    if(!tenant) continue;
    for(const m of Array.isArray(v.messages)?v.messages:[]) {
      if(typeof m?.id!=='string'||!m.id||m.id.length>512||!tenant.testRecipients.has(m.from)) continue;
      found.push({key:phone+':'+m.id,phone,to:m.from,text:replyFor(m,tenant)});
    }
  }
  return found;
}
export function graphSender({token,version,fetcher=fetch}) {
  if(!token||!/^v\d+\.\d+$/.test(version)) throw Error('Set WhatsApp access token and Graph API version');
  return async ({phone,to,text})=>{
    const res=await fetcher(`https://graph.facebook.com/${version}/${phone}/messages`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({messaging_product:'whatsapp',recipient_type:'individual',to,type:'text',text:{preview_url:false,body:text}}),signal:AbortSignal.timeout(8000)});
    if(!res.ok) throw Error('Meta message send failed');
  };
}
export function createWhatsAppServer({verifyToken,appSecret,tenants,send,now=Date.now}) {
  if(!verifyToken||!appSecret||!tenants?.size||typeof send!=='function') throw Error('WhatsApp test config is incomplete');
  const sent=new Map(), inflight=new Map();
  const response=(res,status,value='')=>{res.writeHead(status,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(value);};
  async function deliver(m){
    if(sent.has(m.key)) return;
    if(inflight.has(m.key)) return inflight.get(m.key);
    const task=Promise.resolve().then(()=>send(m)).then(()=>{sent.set(m.key,now());while(sent.size>10000)sent.delete(sent.keys().next().value);}).finally(()=>inflight.delete(m.key));
    inflight.set(m.key,task);return task;
  }
  return http.createServer(async(req,res)=>{
    try {
      const url=new URL(req.url,'http://localhost');
      if(req.method==='GET'&&url.pathname==='/health')return response(res,200,'ok');
      if(url.pathname!=='/webhooks/whatsapp')return response(res,404,'Not found');
      if(req.method==='GET'){
        const challenge=url.searchParams.get('hub.challenge');
        if(url.searchParams.get('hub.mode')!=='subscribe'||!safeEqual(url.searchParams.get('hub.verify_token'),verifyToken)||!challenge||!/^\d{1,100}$/.test(challenge))return response(res,403,'Forbidden');
        return response(res,200,challenge);
      }
      if(req.method!=='POST')return response(res,405,'Method not allowed');
      if(!req.headers['content-type']?.startsWith('application/json'))return response(res,415,'JSON required');
      const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>1024*1024){return response(res,413,'Too large');}chunks.push(chunk);}
      const raw=Buffer.concat(chunks);
      if(!validSignature(raw,req.headers['x-hub-signature-256'],appSecret))return response(res,401,'Unauthorized');
      let payload;try{payload=JSON.parse(raw.toString('utf8'));}catch{return response(res,400,'Invalid JSON');}
      for(const [key,ts] of sent){if(now()-ts>7*86400000)sent.delete(key);else break;}
      const messages=extractMessages(payload,tenants);
      await Promise.all(messages.map(deliver));
      return response(res,200,'ok');
    }catch{return response(res,502,'Temporary failure');}
  });
}
