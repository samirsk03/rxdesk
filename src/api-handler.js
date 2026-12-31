import { ObjectId } from 'mongodb';
import { createHash } from 'node:crypto';
import {
  clearSessionCookie, createSessionToken, hashPassword, hashSessionToken,
  makePharmacySlug, parseCookies, SESSION_MAX_AGE_SECONDS, sessionCookie,
  validateRegistration, verifyPassword
} from './auth.js';
import { validateInventory } from './core.js';
import { makeSyntheticPrescription, applyLineDecision, publicPrescription } from './prescriptions.js';
import { matchVerifiedPrescription } from './matching.js';
import { getDatabase } from './vercel-db.js';
import { graphSender, parseTenants } from './whatsapp.js';
import { decryptWhatsAppToken, getWhatsAppConnectionByPhoneNumberId, getWhatsAppConnectionByPharmacyId, publicWhatsAppConnection, normalizePhoneNumberId } from './whatsapp-connections.js';
import { processWhatsAppQueue } from './whatsapp-vercel.js';
import { buildMedicineSelectionMessage } from './whatsapp-selection.js';
import { createSignupState, completeMetaEmbeddedSignup, normalizeEmbeddedSignupResult } from './meta-embedded-signup.js';

const fail=(status,message)=>Object.assign(new Error(message),{status});
const json=(status,data,headers={})=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});
const secureCookies=()=>process.env.NODE_ENV==='production';
async function readJson(request){
  const length=Number(request.headers.get('content-length')||0);
  if(length>7_100_000)throw fail(413,'Request is too large.');
  if(!(request.headers.get('content-type')||'').toLowerCase().startsWith('application/json'))throw fail(415,'JSON is required.');
  try{return await request.json();}catch{throw fail(400,'The request contains invalid JSON.');}
}
function safeAccount(user,pharmacy){return {user:{id:user._id.toString(),name:user.name,email:user.email,role:user.role},pharmacy:{id:pharmacy._id.toString(),name:pharmacy.name,slug:pharmacy.slug,city:pharmacy.address.city,state:pharmacy.address.state,drugLicenseStatus:pharmacy.drugLicenseStatus}};}
function originAllowed(request){
  const origin=request.headers.get('origin');
  if(!origin)return true;
  try{return new URL(origin).origin===new URL(request.url).origin;}catch{return false;}
}
async function getContext(request){
  const {db,client}=await getDatabase();
  const pharmacies=db.collection('pharmacies'),users=db.collection('users'),sessions=db.collection('sessions');
  async function findAccount(){
    const token=parseCookies(request.headers.get('cookie')||'').rxdesk_session;
    if(!token||token.length>256)return null;
    const session=await sessions.findOne({tokenHash:hashSessionToken(token),expiresAt:{$gt:new Date()}});
    if(!session)return null;
    const [user,pharmacy]=await Promise.all([
      users.findOne({_id:session.userId,status:'active'}),
      pharmacies.findOne({_id:session.pharmacyId,status:'active'})
    ]);
    if(!user||!pharmacy||!user.pharmacyId.equals(pharmacy._id))return null;
    return {user,pharmacy};
  }
  async function requireAccount(){const account=await findAccount();if(!account)throw fail(401,'Your session has expired. Please sign in again.');return account;}
  async function issueSession(user,pharmacy){
    const token=createSessionToken(),now=new Date();
    await sessions.insertOne({tokenHash:hashSessionToken(token),userId:user._id,pharmacyId:pharmacy._id,createdAt:now,expiresAt:new Date(now.getTime()+SESSION_MAX_AGE_SECONDS*1000)});
    return sessionCookie(token,secureCookies());
  }
  return {db,client,pharmacies,users,sessions,findAccount,requireAccount,issueSession};
}

export async function handleApiRequest(request){
  try{
    const url=new URL(request.url),path=url.pathname.replace(/^\/api\/?/,'');
    const method=request.method;
    if(method==='GET'&&path==='health'){
      const {db}=await getDatabase();await db.command({ping:1});return json(200,{status:'ok',database:'connected',runtime:'vercel'});
    }
    if(method==='GET'&&path==='config')return json(200,{mode:'mongodb',registrationOpen:true,visionEnabled:Boolean(process.env.OPENAI_API_KEY&&process.env.OPENAI_MODEL)});
    if(['POST','PUT','PATCH','DELETE'].includes(method)&&!originAllowed(request))throw fail(403,'This request origin is not allowed.');

    const ctx=await getContext(request);
    const {db,client,pharmacies,users,sessions,findAccount,requireAccount,issueSession}=ctx;
    if(method==='GET'&&path==='auth/me'){
      const account=await findAccount();return json(200,account?{authenticated:true,...safeAccount(account.user,account.pharmacy)}:{authenticated:false});
    }
    if(method==='POST'&&path==='auth/register'){
      let input;try{input=validateRegistration(await readJson(request));}catch(error){throw fail(400,error.message);}
      const passwordHash=await hashPassword(input.owner.password),now=new Date();
      const pharmacy={_id:new ObjectId(),slug:makePharmacySlug(input.pharmacy.name),name:input.pharmacy.name,ownerName:input.owner.name,email:input.owner.email,phone:input.owner.phone,address:input.pharmacy.address,drugLicenseNumber:input.pharmacy.drugLicenseNumber,drugLicenseStatus:'unverified',status:'active',createdAt:now,updatedAt:now};
      const user={_id:new ObjectId(),pharmacyId:pharmacy._id,name:input.owner.name,email:input.owner.email,phone:input.owner.phone,passwordHash,role:'owner',status:'active',createdAt:now,updatedAt:now};
      const transaction=client.startSession();
      try{await transaction.withTransaction(async()=>{await pharmacies.insertOne(pharmacy,{session:transaction});await users.insertOne(user,{session:transaction});});}
      catch(error){if(error.code===11000)throw fail(409,'An account with this email already exists. Sign in or use another email.');throw error;}
      finally{await transaction.endSession();}
      const cookie=await issueSession(user,pharmacy);return json(201,{authenticated:true,...safeAccount(user,pharmacy)},{'Set-Cookie':cookie});
    }
    if(method==='POST'&&path==='auth/login'){
      const input=await readJson(request),email=typeof input?.email==='string'?input.email.trim().toLowerCase():'',password=typeof input?.password==='string'?input.password:'';
      if(!email||!password||email.length>254||password.length>128)throw fail(400,'Enter your email and password.');
      const user=await users.findOne({email,status:'active'}),matches=user?await verifyPassword(password,user.passwordHash):false;
      if(!user||!matches)throw fail(401,'Invalid email or password.');
      const pharmacy=await pharmacies.findOne({_id:user.pharmacyId,status:'active'});if(!pharmacy)throw fail(403,'This pharmacy account is not active.');
      const cookie=await issueSession(user,pharmacy);return json(200,{authenticated:true,...safeAccount(user,pharmacy)},{'Set-Cookie':cookie});
    }
    if(method==='POST'&&path==='auth/logout'){
      const token=parseCookies(request.headers.get('cookie')||'').rxdesk_session;if(token)await sessions.deleteOne({tokenHash:hashSessionToken(token)});
      return json(200,{success:true},{'Set-Cookie':clearSessionCookie(secureCookies())});
    }

    if(method==='POST'&&path==='whatsapp/embedded-signup/start'){
      const account=await requireAccount();
      if(!process.env.META_APP_ID||!process.env.META_EMBEDDED_SIGNUP_CONFIG_ID||
         !process.env.META_APP_SECRET||!process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY||
         !/^v[0-9]+[.][0-9]+$/.test(process.env.WHATSAPP_GRAPH_VERSION||'')) {
        throw fail(503,'Meta Embedded Signup is not configured for this Preview deployment.');
      }
      const {state,stateHash}=createSignupState(),now=new Date();
      await db.collection('whatsapp_signup_states').insertOne({
        stateHash,pharmacyId:account.pharmacy._id,createdAt:now,
        expiresAt:new Date(now.getTime()+10*60*1000)
      });
      return json(200,{state,appId:process.env.META_APP_ID,configId:process.env.META_EMBEDDED_SIGNUP_CONFIG_ID,graphVersion:process.env.WHATSAPP_GRAPH_VERSION});
    }
    if(method==='POST'&&path==='whatsapp/embedded-signup/complete'){
      const account=await requireAccount(),input=await readJson(request);
      if(typeof input?.state!=='string'||input.state.length<32||input.state.length>200)throw fail(400,'Signup state is invalid.');
      if(typeof input?.code!=='string'||input.code.length<10||input.code.length>4096)throw fail(400,'Meta authorization code is missing.');
      let signupDetails;try{signupDetails=normalizeEmbeddedSignupResult(input.signupResult);}catch(error){throw fail(400,error.message);}
      if(!signupDetails.coexistence&&!/^[0-9]{6}$/.test(input.pin||''))throw fail(400,'Enter a six-digit WhatsApp registration PIN.');
      const stateHash=createHash('sha256').update(input.state).digest('hex');
      const state=await db.collection('whatsapp_signup_states').findOneAndDelete({
        stateHash,pharmacyId:account.pharmacy._id,expiresAt:{$gt:new Date()}
      });
      if(!state)throw fail(401,'This signup session expired or was already used. Start again.');
      let connected;
      try{
        connected=await completeMetaEmbeddedSignup({
          code:input.code,signupResult:input.signupResult,pin:input.pin,
          appId:process.env.META_APP_ID,appSecret:process.env.META_APP_SECRET,
          graphVersion:process.env.WHATSAPP_GRAPH_VERSION
        });
      }catch(error){
        const message=typeof error?.message==='string'?error.message:'Meta onboarding failed.';
        throw fail(message.includes('not configured')?503:502,message);
      }
      try{
        const publicConnection=await createWhatsAppConnection(db,{
          pharmacyId:account.pharmacy._id,wabaId:connected.wabaId,
          phoneNumberId:connected.phoneNumberId,displayPhoneNumber:connected.displayPhoneNumber,
          verifiedName:connected.verifiedName,accessToken:connected.accessToken
        });
        await db.collection('whatsapp_connections').updateOne(
          {pharmacyId:account.pharmacy._id,phoneNumberId:connected.phoneNumberId},
          {$set:{businessId:connected.businessId,coexistence:connected.coexistence,lastOnboardingAt:new Date()}}
        );
        return json(200,{success:true,connection:publicConnection,coexistence:connected.coexistence});
      }catch(error){
        if(error?.message?.includes('already connected'))throw fail(409,error.message);
        throw error;
      }
    }
    if(method==='GET'&&path==='whatsapp/connections'){
      const account=await requireAccount();
      const rows=await getWhatsAppConnectionByPharmacyId(db,account.pharmacy._id);
      return json(200,{connections:rows.map(publicWhatsAppConnection)});
    }
    if(method==='POST'&&path==='whatsapp/connections/disconnect'){
      const account=await requireAccount(),input=await readJson(request);
      let phoneNumberId;try{phoneNumberId=normalizePhoneNumberId(input?.phoneNumberId);}catch(error){throw fail(400,error.message);}
      const result=await db.collection('whatsapp_connections').findOneAndUpdate(
        {pharmacyId:account.pharmacy._id,phoneNumberId,status:{$in:['connected','needs_reauth']}},
        {$set:{status:'disconnected',updatedAt:new Date()},$unset:{accessToken:''}},
        {returnDocument:'after'}
      );
      if(!result)throw fail(404,'That WhatsApp number is not connected to this pharmacy.');
      return json(200,{success:true,connection:publicWhatsAppConnection(result)});
    }

    if(path==='inventory'){
      const account=await requireAccount(),inventory=db.collection('inventory');
      if(method==='GET'){
        const items=await inventory.find({pharmacyId:account.pharmacy._id},{projection:{_id:0,pharmacyId:0}}).sort({name:1,sku:1}).toArray();
        return json(200,{items});
      }
      if(method==='PUT'){
        const input=await readJson(request);let items;try{items=validateInventory(input.items);}catch(error){throw fail(400,error.message);}
        const transaction=client.startSession();
        try{await transaction.withTransaction(async()=>{
          if(items.length){
            const now=new Date();
            await inventory.bulkWrite(items.map(item=>({updateOne:{filter:{pharmacyId:account.pharmacy._id,sku:item.sku},update:{$set:{...item,updatedAt:now},$setOnInsert:{pharmacyId:account.pharmacy._id,createdAt:now}},upsert:true}})),{ordered:true,session:transaction});
            await inventory.deleteMany({pharmacyId:account.pharmacy._id,sku:{$nin:items.map(item=>item.sku)}},{session:transaction});
          }else await inventory.deleteMany({pharmacyId:account.pharmacy._id},{session:transaction});
        });}finally{await transaction.endSession();}
        return json(200,{items});
      }
    }

    if(method==='GET'&&path==='whatsapp/selections'){
      const account=await requireAccount();
      const rows=await db.collection('whatsapp_selections').find({pharmacyId:account.pharmacy._id,status:'pending_pharmacist_review'}).sort({submittedAt:-1}).limit(100).toArray();
      return json(200,{selections:rows.map(row=>({
        id:row._id,
        prescriptionId:row.prescriptionId.toString(),
        customer:'••••'+String(row.customerPhone||'').slice(-4),
        items:(row.items||[]).map(item=>({name:item.name,strength:item.strength,form:item.form,quantity:item.quantity,unit:item.unit,pricePaise:item.pricePaise,sku:item.sku})),
        submittedAt:row.submittedAt,
        status:row.status
      }))});
    }
    const selectionReviewPath=path.match(/^whatsapp\/selections\/(.+)\/review$/);
    if(method==='POST'&&selectionReviewPath){
      const account=await requireAccount(),selectionKey=selectionReviewPath[1];
      if(selectionKey.length>200)throw fail(400,'Invalid selection reference.');
      const input=await readJson(request),decision=input?.decision;
      if(!['approve','reject'].includes(decision))throw fail(400,'Choose approve or reject.');
      if(process.env.VERCEL_ENV==='production'||process.env.WHATSAPP_TEST_MODE!=='true')throw fail(503,'WhatsApp test replies are disabled for this deployment.');
      const selections=db.collection('whatsapp_selections');
      const selection=await selections.findOne({_id:selectionKey,pharmacyId:account.pharmacy._id,status:'pending_pharmacist_review'});
      if(!selection)throw fail(404,'Pending customer selection not found.');
      const prescription=await db.collection('prescriptions').findOne({_id:selection.prescriptionId,pharmacyId:account.pharmacy._id,source:'whatsapp_test'});
      if(!prescription)throw fail(409,'The source prescription is no longer available.');
      if(decision==='approve'){
        for(const chosen of selection.items||[]){
          const current=await db.collection('inventory').findOne({pharmacyId:account.pharmacy._id,sku:chosen.sku});
          if(!current||current.name!==chosen.name||current.strength!==chosen.strength||current.form!==chosen.form||current.pricePaise!==chosen.pricePaise||current.stock<chosen.quantity)throw fail(409,'Inventory or price changed. Do not approve; send an updated list instead.');
        }
      }
      let tenants;try{tenants=parseTenants(process.env.WHATSAPP_TENANTS_JSON);}catch{throw fail(503,'WhatsApp test routing is not configured.');}
      const tenant=tenants.get(selection.phoneNumberId);
      if(!tenant||tenant.slug!==account.pharmacy.slug||!tenant.testRecipients.has(selection.customerPhone))throw fail(403,'This customer is not an allowlisted test recipient for this pharmacy.');
      const connection=await getWhatsAppConnectionByPhoneNumberId(db,selection.phoneNumberId);
      if(!connection||!connection.pharmacyId.equals(account.pharmacy._id))throw fail(409,'This pharmacy has no active WhatsApp connection for the original customer chat.');
      const token=decryptWhatsAppToken(connection.accessToken);
      const sender=process.env.WHATSAPP_GRAPH_VERSION?graphSender({token,version:process.env.WHATSAPP_GRAPH_VERSION}):null;
      if(!sender)throw fail(503,'WhatsApp Graph API version is not configured.');
      const now=new Date(),status=decision==='approve'?'pharmacist_approved':'rejected';
      const claimed=await selections.findOneAndUpdate({_id:selectionKey,pharmacyId:account.pharmacy._id,status:'pending_pharmacist_review'},{$set:{status,reviewedBy:account.user._id,reviewedAt:now,updatedAt:now}},{returnDocument:'after'});
      if(!claimed)throw fail(409,'This selection has already been reviewed.');
      const message=decision==='approve'
        ? 'The pharmacist has reviewed your requested medicines. The selection is approved for the next step, but this is not an order confirmation. No stock has been reserved and no payment has been taken. Please contact the pharmacy to complete your request.'
        : 'The pharmacist could not approve this medicine selection. Please contact the pharmacy for assistance. No order was created.';
      try{await sender({phone:selection.phoneNumberId,to:selection.customerPhone,text:message});await selections.updateOne({_id:selectionKey,pharmacyId:account.pharmacy._id},{$set:{notificationStatus:'sent',notifiedAt:new Date()}});}
      catch{await selections.updateOne({_id:selectionKey,pharmacyId:account.pharmacy._id},{$set:{notificationStatus:'failed'}});throw fail(502,'The selection was reviewed, but the WhatsApp notification could not be confirmed. Check the test chat before retrying.');}
      return json(200,{success:true,status});
    }
    if(path==='prescriptions'){
      const account=await requireAccount(),prescriptions=db.collection('prescriptions');
      if(method==='GET'){
        const records=await prescriptions.find({pharmacyId:account.pharmacy._id},{projection:{audit:0,pharmacyId:0,createdBy:0,customerPhone:0,sourcePhoneNumberId:0}}).sort({createdAt:-1}).limit(100).toArray();
        return json(200,{prescriptions:records.map(publicPrescription)});
      }
    }
    if(method==='POST'&&path==='prescriptions/demo'){
      const account=await requireAccount(),input=await readJson(request);
      if(input?.source!=='synthetic_test')throw fail(400,'Only synthetic test prescriptions can be created in this development build.');
      const record=makeSyntheticPrescription(account.pharmacy._id,account.user._id),result=await db.collection('prescriptions').insertOne(record);record._id=result.insertedId;
      return json(201,{prescription:publicPrescription(record)});
    }
    const matchPath=path.match(/^prescriptions\/([a-f0-9]{24})\/match-inventory$/i);
    if(method==='POST'&&matchPath){
      const account=await requireAccount(),prescription=await db.collection('prescriptions').findOne({_id:new ObjectId(matchPath[1]),pharmacyId:account.pharmacy._id});
      if(!prescription)throw fail(404,'Prescription not found.');
      if(prescription.status!=='verified'||!Array.isArray(prescription.lines)||!prescription.lines.length||prescription.lines.some(line=>line.status!=='verified'))throw fail(409,'Verify every prescription line before matching inventory.');
      const items=await db.collection('inventory').find({pharmacyId:account.pharmacy._id},{projection:{_id:0,pharmacyId:0}}).toArray();
      return json(200,{matching:matchVerifiedPrescription(prescription,items)});
    }
    const approvePath=path.match(/^prescriptions\/([a-f0-9]{24})\/approve-send$/i);
    if(method==='POST'&&approvePath){
      const account=await requireAccount(),prescriptions=db.collection('prescriptions'),inventory=db.collection('inventory');
      const prescription=await prescriptions.findOne({_id:new ObjectId(approvePath[1]),pharmacyId:account.pharmacy._id});
      if(!prescription)throw fail(404,'Prescription not found.');
      if(prescription.source!=='whatsapp_test')throw fail(403,'Only allowlisted WhatsApp test prescriptions can be sent in this build.');
      if(prescription.status!=='verified'||!prescription.lines?.length||prescription.lines.some(line=>line.status!=='verified'))throw fail(409,'Verify every prescription line before approval.');
      if(prescription.delivery?.status)throw fail(409,'A send attempt already exists. Refresh the queue.');
      if(process.env.VERCEL_ENV==='production'||process.env.WHATSAPP_TEST_MODE!=='true')throw fail(503,'WhatsApp test sending is disabled for this deployment.');
      let tenants;try{tenants=parseTenants(process.env.WHATSAPP_TENANTS_JSON);}catch{throw fail(503,'WhatsApp test routing is not configured.');}
      const tenant=tenants.get(prescription.sourcePhoneNumberId);
      if(!tenant||tenant.slug!==account.pharmacy.slug||!tenant.testRecipients.has(prescription.customerPhone))throw fail(403,'The original customer is not an allowlisted test recipient for this pharmacy.');
      const connection=await getWhatsAppConnectionByPhoneNumberId(db,prescription.sourcePhoneNumberId);
      if(!connection||!connection.pharmacyId.equals(account.pharmacy._id))throw fail(409,'This pharmacy has no active WhatsApp connection for the original customer chat.');
      const token=decryptWhatsAppToken(connection.accessToken);
      const sender=process.env.WHATSAPP_GRAPH_VERSION?graphSender({token,version:process.env.WHATSAPP_GRAPH_VERSION}):null;
      if(!sender)throw fail(503,'WhatsApp Graph API version is not configured.');
      const input=await readJson(request);
      if(!Array.isArray(input?.items)||input.items.length<1||input.items.length>10||input.items.length>prescription.lines.length)throw fail(400,'Select between one and ten verified medicines for this WhatsApp list.');
      const selected=[],seen=new Set(),requested=new Map();
      for(const choice of input.items){
        if(!choice||typeof choice.lineId!=='string'||typeof choice.sku!=='string'||seen.has(choice.lineId))throw fail(400,'The approved medicine selection is invalid.');
        seen.add(choice.lineId);const line=prescription.lines.find(x=>x.lineId===choice.lineId&&x.status==='verified');if(!line)throw fail(400,'Only verified prescription lines can be approved.');
        const quantity=Number(choice.quantity);if(!Number.isSafeInteger(quantity)||quantity<1||quantity>10000)throw fail(400,'Each approved quantity must be a whole number from 1 to 10,000.');
        const item=await inventory.findOne({pharmacyId:account.pharmacy._id,sku:choice.sku});
        if(!item||item.name.trim().toLowerCase()!==line.medicineName.trim().toLowerCase()||item.strength.trim().toLowerCase()!==line.strength.trim().toLowerCase()||item.form.trim().toLowerCase()!==line.form.trim().toLowerCase())throw fail(409,'An approved item no longer matches the verified prescription and inventory. Match inventory again.');
        const combined=(requested.get(item.sku)||0)+quantity;if(combined>item.stock)throw fail(409,'Approved quantity exceeds current stock for '+item.name+'.');requested.set(item.sku,combined);
        selected.push({lineId:line.lineId,sku:item.sku,name:item.name,strength:item.strength,form:item.form,quantity,unit:item.unit,pricePaise:item.pricePaise,stock:item.stock});
      }
      const total=selected.reduce((sum,item)=>sum+item.quantity*item.pricePaise,0);if(!Number.isSafeInteger(total))throw fail(400,'The approved total is too large.');
      const interactive=buildMedicineSelectionMessage(prescription._id.toString(),selected);
      const now=new Date(),claimed=await prescriptions.findOneAndUpdate({_id:prescription._id,pharmacyId:account.pharmacy._id,status:'verified','delivery.status':{$exists:false}},{$set:{delivery:{status:'sending',approvedItems:selected,totalPaise:total,approvedBy:account.user._id,approvedAt:now},updatedAt:now},$push:{audit:{action:'whatsapp_test_list_approved',userId:account.user._id,at:now}}},{returnDocument:'after'});
      if(!claimed)throw fail(409,'This prescription has already been approved or changed. Refresh the queue.');
      try{await sender({phone:prescription.sourcePhoneNumberId,to:prescription.customerPhone,interactive});}
      catch{await prescriptions.updateOne({_id:prescription._id,pharmacyId:account.pharmacy._id,'delivery.status':'sending'},{$set:{'delivery.status':'send_failed','delivery.failedAt':new Date()}});throw fail(502,'WhatsApp send could not be confirmed. Check the test chat before taking further action.');}
      await prescriptions.updateOne({_id:prescription._id,pharmacyId:account.pharmacy._id,'delivery.status':'sending'},{$set:{'delivery.status':'sent','delivery.sentAt':new Date()}});
      return json(200,{success:true,deliveryStatus:'sent'});
    }
    const linePath=path.match(/^prescriptions\/([a-f0-9]{24})\/lines\/([a-f0-9]{24})$/i);
    if(method==='PATCH'&&linePath){
      const account=await requireAccount(),prescriptions=db.collection('prescriptions'),id=new ObjectId(linePath[1]);
      const input=await readJson(request),current=await prescriptions.findOne({_id:id,pharmacyId:account.pharmacy._id});
      if(!current)throw fail(404,'Prescription not found.');
      if(current.status!=='pending_review')throw fail(409,'This prescription is no longer awaiting review.');
      let update;try{update=applyLineDecision(current,linePath[2],input?.decision,input?.line,account.user._id);}catch(error){throw fail(400,error.message);}
      const saved=await prescriptions.findOneAndUpdate({_id:id,pharmacyId:account.pharmacy._id,status:'pending_review',updatedAt:current.updatedAt},{$set:update},{returnDocument:'after'});
      if(!saved)throw fail(409,'The prescription changed. Refresh and try again.');
      return json(200,{prescription:publicPrescription(saved)});
    }
    if(method==='POST'&&path==='whatsapp/retry'){
      const account=await requireAccount(),events=db.collection('whatsapp_events');
      await events.updateMany({pharmacySlug:account.pharmacy.slug,status:'failed'},{$set:{status:'retry',attempts:0,nextAttemptAt:new Date(),updatedAt:new Date()}});
      const results=await processWhatsAppQueue(db,5,account.pharmacy.slug);
      return json(200,{processed:results.length,results});
    }
    throw fail(404,'Not found.');
  }catch(error){
    if(error?.status)return json(error.status,{error:error.message});
    if(error?.code===11000)return json(409,{error:'That record already exists.'});
    console.error('RxDesk Vercel API request failed',{errorName:typeof error?.name==='string'?error.name:'Error',errorCode:typeof error?.code==='string'||typeof error?.code==='number'?error.code:undefined});
    return json(500,{error:'The request could not be completed. Please try again.'});
  }
}
