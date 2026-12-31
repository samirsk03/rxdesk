import { MongoClient } from 'mongodb';
const cacheKey='__rxdeskMongoClientPromise';
export async function getDatabase(){
  if(!process.env.MONGO_URI)throw new Error('MONGO_URI is not configured.');
  const name=process.env.MONGO_DB_NAME||'rxdesk';
  if(!globalThis[cacheKey]){
    const client=new MongoClient(process.env.MONGO_URI,{maxPoolSize:5,minPoolSize:0,serverSelectionTimeoutMS:10000});
    globalThis[cacheKey]=client.connect().then(async()=>{
      const db=client.db(name);
      await Promise.all([
        db.collection('pharmacies').createIndex({slug:1},{unique:true}),
        db.collection('users').createIndex({email:1},{unique:true}),
        db.collection('users').createIndex({pharmacyId:1,role:1}),
        db.collection('inventory').createIndex({pharmacyId:1,sku:1},{unique:true}),
        db.collection('inventory').createIndex({pharmacyId:1,name:1}),
        db.collection('prescriptions').createIndex({pharmacyId:1,createdAt:-1}),
        db.collection('prescriptions').createIndex({pharmacyId:1,status:1,createdAt:-1}),
        db.collection('prescriptions').createIndex({sourceMessageKey:1},{unique:true,sparse:true}),
        db.collection('sessions').createIndex({tokenHash:1},{unique:true}),
        db.collection('sessions').createIndex({expiresAt:1},{expireAfterSeconds:0}),
        db.collection('whatsapp_events').createIndex({messageKey:1},{unique:true}),
        db.collection('whatsapp_events').createIndex({status:1,createdAt:1}),
        db.collection('whatsapp_selections').createIndex({pharmacyId:1,status:1,submittedAt:-1}),
        db.collection('whatsapp_connections').createIndex({phoneNumberId:1},{unique:true}),
        db.collection('whatsapp_connections').createIndex({pharmacyId:1,status:1,updatedAt:-1}),
        db.collection('whatsapp_signup_states').createIndex({stateHash:1},{unique:true}),
        db.collection('whatsapp_signup_states').createIndex({expiresAt:1},{expireAfterSeconds:0})
      ]);
      await db.command({ping:1});return {client,db};
    }).catch(error=>{globalThis[cacheKey]=null;throw error;});
  }
  return await globalThis[cacheKey];
}
