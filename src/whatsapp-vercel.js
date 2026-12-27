import { ObjectId } from 'mongodb';
import { graphMediaDownloader, graphSender, extractMessages, parseTenants, validSignature } from './whatsapp.js';
import { extract } from './vision.js';
import { validateLines } from './core.js';

const safeTokenEqual=(a,b)=>{
  const x=Buffer.from(String(a||'')),y=Buffer.from(String(b||''));
  return x.length===y.length&&x.length>0&&timingSafeEqual(x,y);
};
import { timingSafeEqual } from 'node:crypto';

export function verifyWhatsAppWebhook(url, expectedToken) {
  const mode=url.searchParams.get('hub.mode'),token=url.searchParams.get('hub.verify_token'),challenge=url.searchParams.get('hub.challenge');
  if(mode!=='subscribe'||!safeTokenEqual(token,expectedToken)||!challenge||!/^\d{1,100}$/.test(challenge))return null;
  return challenge;
}

export async function enqueueWhatsAppWebhook(request, db) {
  if(!(request.headers.get('content-type')||'').toLowerCase().startsWith('application/json'))return new Response('JSON required',{status:415});
  const secret=process.env.META_APP_SECRET;
  if(!secret) return new Response('Webhook is not configured.',{status:503});
  const raw=Buffer.from(await request.arrayBuffer());
  if(raw.length>1024*1024)return new Response('Too large',{status:413});
  if(!validSignature(raw,request.headers.get('x-hub-signature-256'),secret))return new Response('Unauthorized',{status:401});
  let payload;
  try{payload=JSON.parse(raw.toString('utf8'));}catch{return new Response('Invalid JSON',{status:400});}
  let tenants;
  try{tenants=parseTenants(process.env.WHATSAPP_TENANTS_JSON);}catch{return new Response('Webhook tenant routing is not configured.',{status:503});}
  const messages=extractMessages(payload,tenants),events=db.collection('whatsapp_events');
  for(const message of messages){
    const now=new Date();
    try{
      await events.updateOne({messageKey:message.key},{$setOnInsert:{
        messageKey:message.key,kind:message.kind,phone:message.phone,to:message.to,
        pharmacySlug:message.pharmacySlug,image:message.image||null,text:message.text||null,
        status:'pending',attempts:0,createdAt:now,updatedAt:now
      }},{upsert:true});
    }catch(error){if(error?.code!==11000)throw error;}
  }
  return Response.json({received:true,queued:messages.length},{status:200,headers:{'Cache-Control':'no-store'}});
}

export async function processWhatsAppQueue(db, limit=5, pharmacySlug=null) {
  if(process.env.VERCEL_ENV==='production'||process.env.WHATSAPP_TEST_MODE!=='true')throw new Error('WhatsApp queue processing is restricted to Preview test deployments.');
  const events=db.collection('whatsapp_events'),pharmacies=db.collection('pharmacies'),prescriptions=db.collection('prescriptions');
  const token=process.env.WHATSAPP_ACCESS_TOKEN,version=process.env.WHATSAPP_GRAPH_VERSION;
  const send=graphSender({token,version}),download=graphMediaDownloader({token,version});
  const tenants=parseTenants(process.env.WHATSAPP_TENANTS_JSON);
  const results=[];
  for(let i=0;i<limit;i++){
    const now=new Date();
    const event=await events.findOneAndUpdate(
      {status:{$in:['pending','retry']},...(pharmacySlug?{pharmacySlug}:{}),$or:[{nextAttemptAt:{$exists:false}},{nextAttemptAt:{$lte:now}}]},
      {$set:{status:'processing',updatedAt:now},$inc:{attempts:1}},
      {sort:{createdAt:1},returnDocument:'after'}
    );
    if(!event)break;
    try{
      if(event.kind==='text'){
        await send({phone:event.phone,to:event.to,text:event.text});
      }else if(event.kind==='image'){
        if(process.env.VERCEL_ENV==='production'||process.env.WHATSAPP_TEST_MODE!=='true')throw new Error('WhatsApp image processing is restricted to Preview test deployments.');
        const imageData=await download(event.image),lines=validateLines(await extract(imageData));
        const pharmacy=await pharmacies.findOne({slug:event.pharmacySlug,status:'active'});
        if(!pharmacy)throw new Error('Configured test pharmacy is not registered or active.');
        const now=new Date(),record={
          pharmacyId:pharmacy._id,source:'whatsapp_test',status:'pending_review',
          draftLabel:'WhatsApp test prescription',sourceMessageKey:event.messageKey,
          sourcePhoneNumberId:event.phone,customerPhone:event.to,
          lines:lines.map(line=>({lineId:new ObjectId().toString(),rawDraft:[line.name,line.strength,line.form,line.quantity==null?'':String(line.quantity)+' '+(line.unit||'')].filter(Boolean).join(' '),medicineName:line.name,strength:line.strength,form:line.form,quantity:line.quantity,status:'pending'})),
          createdBy:null,createdAt:now,updatedAt:now,audit:[{action:'created_whatsapp_test_draft',userId:null,at:now}]
        };
        await prescriptions.updateOne({sourceMessageKey:event.messageKey},{$setOnInsert:record},{upsert:true});
        await send({phone:event.phone,to:event.to,text:'Your test prescription was received and added to the pharmacist review queue. A pharmacist must verify every line. No quote or order has been created. Synthetic test data only.'});
      }else{
        throw new Error('Unsupported WhatsApp event type.');
      }
      await events.updateOne({_id:event._id,status:'processing'},{$set:{status:'done',completedAt:new Date(),updatedAt:new Date()},$unset:{lastError:1,nextAttemptAt:1}});
      results.push({id:event.messageKey,status:'done'});
    }catch(error){
      const attempts=event.attempts||1,terminal=attempts>=5;
      await events.updateOne({_id:event._id,status:'processing'},{$set:{
        status:terminal?'failed':'retry',lastError:typeof error?.message==='string'?error.message.slice(0,160):'Processing failed',
        nextAttemptAt:terminal?null:new Date(Date.now()+Math.min(60_000*2**(attempts-1),60*60_000)),updatedAt:new Date()
      }});
      results.push({id:event.messageKey,status:terminal?'failed':'retry'});
    }
  }
  return results;
}
