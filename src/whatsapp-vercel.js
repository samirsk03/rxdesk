import { ObjectId } from 'mongodb';
import { graphMediaDownloader, graphSender, extractMessages, validSignature } from './whatsapp.js';
import { extract } from './vision.js';
import { validateLines } from './core.js';
import { buildMedicineSelectionMessage, buildQuantitySelectionMessage, buildSelectionActionsMessage, parseSelectionReply } from './whatsapp-selection.js';
import { decryptWhatsAppToken, getWhatsAppConnectionByPhoneNumberId } from './whatsapp-connections.js';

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
  const entries=Array.isArray(payload.entry)?payload.entry:[];
  const phoneIds=[...new Set(entries.flatMap(entry=>(Array.isArray(entry?.changes)?entry.changes:[]).filter(change=>change.field==='messages').map(change=>change.value?.metadata?.phone_number_id).filter(id=>typeof id==='string'&&/^\\d{5,30}$/.test(id))))];
  const connections=phoneIds.length?await db.collection('whatsapp_connections').find({phoneNumberId:{$in:phoneIds},status:'connected'}).toArray():[];
  const pharmacies=db.collection('pharmacies');
  const tenants=new Map();
  for(const connection of connections){
    const pharmacy=await pharmacies.findOne({_id:connection.pharmacyId,status:'active'});
    if(pharmacy)tenants.set(connection.phoneNumberId,{slug:pharmacy.slug,name:pharmacy.name,pharmacyId:pharmacy._id});
  }
  const messages=extractMessages(payload,tenants),events=db.collection('whatsapp_events');
  for(const message of messages){
    const now=new Date();
    try{
      await events.updateOne({messageKey:message.key},{$setOnInsert:{
        messageKey:message.key,kind:message.kind,phone:message.phone,to:message.to,
        pharmacySlug:message.pharmacySlug,pharmacyId:message.pharmacyId||null,image:message.image||null,text:message.text||null,interactiveId:message.interactiveId||null,
        status:'pending',attempts:0,createdAt:now,updatedAt:now
      }},{upsert:true});
    }catch(error){if(error?.code!==11000)throw error;}
  }
  return Response.json({received:true,queued:messages.length},{status:200,headers:{'Cache-Control':'no-store'}});
}

export async function processWhatsAppQueue(db, limit=5, pharmacySlug=null) {
  if(process.env.VERCEL_ENV==='production'||process.env.WHATSAPP_TEST_MODE!=='true')throw new Error('WhatsApp queue processing is restricted to Preview test deployments.');
  const events=db.collection('whatsapp_events'),pharmacies=db.collection('pharmacies'),prescriptions=db.collection('prescriptions'),inventory=db.collection('inventory');
  const version=process.env.WHATSAPP_GRAPH_VERSION;
  if(!/^v\\d+\\.\\d+$/.test(version||''))throw new Error('WhatsApp Graph API version is not configured.');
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
      const connection=await getWhatsAppConnectionByPhoneNumberId(db,event.phone);
      if(!connection||!event.pharmacyId||!connection.pharmacyId.equals(event.pharmacyId))throw new Error('No active WhatsApp connection belongs to this pharmacy.');
      const token=decryptWhatsAppToken(connection.accessToken);
      const send=graphSender({token,version}),download=graphMediaDownloader({token,version});
      if(event.kind==='text'){
        await send({phone:event.phone,to:event.to,text:event.text});
      }else if(event.kind==='interactive'){
        const isActionButton=String(event.interactiveId||'').startsWith('rxact:');
        const reply=parseSelectionReply({type:'interactive',interactive:isActionButton?{type:'button_reply',button_reply:{id:event.interactiveId}}:{type:'list_reply',list_reply:{id:event.interactiveId}}});
        if(!reply) throw new Error('Unsupported interactive selection.');
        const prescription=await prescriptions.findOne({_id:new ObjectId(reply.prescriptionId),source:'whatsapp_test',sourcePhoneNumberId:event.phone,customerPhone:event.to,pharmacyId:{$exists:true},'delivery.status':'sent'});
        const pharmacy=prescription?await pharmacies.findOne({_id:prescription.pharmacyId,slug:event.pharmacySlug,status:'active'}):null;
        if(!prescription||!pharmacy||prescription.pharmacyId.toString()!==pharmacy._id.toString()) throw new Error('Selection is not linked to an active test prescription for this pharmacy.');
        const approved=prescription.delivery.approvedItems||[];
        const selectionKey=event.phone+':'+event.to+':'+reply.prescriptionId;
        const selections=db.collection('whatsapp_selections');
        let state=await selections.findOne({_id:selectionKey,pharmacyId:pharmacy._id});
        if(!state){
          if(reply.action!=='choose_medicine') throw new Error('Start by choosing a medicine.');
          await selections.updateOne({_id:selectionKey},{$setOnInsert:{pharmacyId:pharmacy._id,pharmacySlug:event.pharmacySlug,phoneNumberId:event.phone,customerPhone:event.to,prescriptionId:prescription._id,status:'selecting',items:[],createdAt:new Date(),updatedAt:new Date()}},{upsert:true});
          state=await selections.findOne({_id:selectionKey,pharmacyId:pharmacy._id});
        }
        if(state.status!=='selecting') throw new Error('This selection is no longer open.');
        if(reply.action==='choose_medicine'){
          const item=approved.find(x=>x.lineId===reply.lineId);
          if(!item||!Number.isSafeInteger(item.stock)||item.stock<1) throw new Error('That medicine is not available in the approved list.');
          await selections.updateOne({_id:selectionKey,status:'selecting'},{$set:{pendingLineId:item.lineId,updatedAt:new Date()}});
          await send({phone:event.phone,to:event.to,interactive:buildQuantitySelectionMessage(reply.prescriptionId,item.lineId,item)});
        }else if(reply.action==='choose_quantity'){
          const item=approved.find(x=>x.lineId===reply.lineId),quantity=reply.quantity;
          if(!item||state.pendingLineId!==reply.lineId||quantity<1||quantity>Math.min(10,item.stock)) throw new Error('That quantity choice is invalid or expired.');
          const liveItem=await inventory.findOne({pharmacyId:pharmacy._id,sku:item.sku});
          if(!liveItem||liveItem.name!==item.name||liveItem.strength!==item.strength||liveItem.form!==item.form||liveItem.pricePaise!==item.pricePaise||quantity>liveItem.stock) throw new Error('Inventory or price changed. Please contact the pharmacy for an updated list.');
          const chosen={lineId:item.lineId,sku:item.sku,name:item.name,strength:item.strength,form:item.form,quantity,unit:item.unit,pricePaise:item.pricePaise};
          const items=[...(state.items||[]).filter(x=>x.lineId!==item.lineId),chosen];
          await selections.updateOne({_id:selectionKey,status:'selecting',pendingLineId:item.lineId},{$set:{items,pendingLineId:null,updatedAt:new Date()}});
          await send({phone:event.phone,to:event.to,interactive:buildSelectionActionsMessage(reply.prescriptionId,items.length)});
        }else if(reply.action==='add'){
          if(!(state.items||[]).length) throw new Error('Choose at least one medicine first.');
          await send({phone:event.phone,to:event.to,interactive:buildMedicineSelectionMessage(reply.prescriptionId,approved)});
        }else if(reply.action==='submit'){
          if(!(state.items||[]).length||state.pendingLineId) throw new Error('Finish choosing a quantity before submitting.');
          const saved=await selections.findOneAndUpdate({_id:selectionKey,status:'selecting',pendingLineId:null},{$set:{status:'pending_pharmacist_review',submittedAt:new Date(),updatedAt:new Date()}},{returnDocument:'after'});
          if(!saved) throw new Error('Selection changed. Please try again.');
          await send({phone:event.phone,to:event.to,text:'Your medicine selection has been sent to the pharmacist for review. This is not an order yet. No stock has been reserved and no payment has been taken.'});
        }else if(reply.action==='cancel'){
          await selections.updateOne({_id:selectionKey,status:'selecting'},{$set:{status:'cancelled',cancelledAt:new Date(),updatedAt:new Date()}});
          await send({phone:event.phone,to:event.to,text:'Your medicine selection was cancelled. No order was created.'});
        }
      }else if(event.kind==='image'){
        if(process.env.VERCEL_ENV==='production'||process.env.WHATSAPP_TEST_MODE!=='true')throw new Error('WhatsApp image processing is restricted to Preview test deployments.');
        const imageData=await download(event.image),lines=validateLines(await extract(imageData));
        const pharmacy=await pharmacies.findOne({_id:event.pharmacyId,slug:event.pharmacySlug,status:'active'});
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
