import test from 'node:test';
import assert from 'node:assert/strict';
import { extractMessages, graphSender, parseTenants } from '../src/whatsapp.js';

test('incoming WhatsApp list and button replies are routed as interactive events',()=>{
  const tenants=parseTenants(JSON.stringify({
    '123456789':{slug:'green-cross',name:'Green Cross',testRecipients:['919999999999']}
  }));
  const payload={object:'whatsapp_business_account',entry:[{changes:[{field:'messages',value:{
    metadata:{phone_number_id:'123456789'},
    messages:[
      {id:'wamid.list',from:'919999999999',type:'interactive',interactive:{type:'list_reply',list_reply:{id:'rxsel:aaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbbbbbbbbbb'}}},
      {id:'wamid.button',from:'919999999999',type:'interactive',interactive:{type:'button_reply',button_reply:{id:'rxact:aaaaaaaaaaaaaaaaaaaaaaaa:submit'}}},
      {id:'wamid.untrusted',from:'918888888888',type:'interactive',interactive:{type:'button_reply',button_reply:{id:'rxact:aaaaaaaaaaaaaaaaaaaaaaaa:submit'}}}
    ]
  }}]}]};
  const events=extractMessages(payload,tenants);
  assert.equal(events.length,2);
  assert.equal(events[0].kind,'interactive');
  assert.equal(events[0].interactiveId,'rxsel:aaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbbbbbbbbbb');
  assert.equal(events[1].interactiveId,'rxact:aaaaaaaaaaaaaaaaaaaaaaaa:submit');
  assert.equal(events[0].pharmacySlug,'green-cross');
});

test('Graph sender transmits a WhatsApp interactive list payload',async()=>{
  let request;
  const send=graphSender({token:'test-token',version:'v25.0',fetcher:async(url,options)=>{
    request={url,options};return {ok:true};
  }});
  const interactive={type:'list',body:{text:'Choose medicine'},action:{button:'View',sections:[{title:'Medicines',rows:[{id:'row-1',title:'Paracetamol'}]}]}};
  await send({phone:'123456789',to:'919999999999',interactive});
  const body=JSON.parse(request.options.body);
  assert.equal(request.url,'https://graph.facebook.com/v25.0/123456789/messages');
  assert.equal(body.type,'interactive');
  assert.deepEqual(body.interactive,interactive);
  assert.equal(body.to,'919999999999');
  assert.equal(request.options.headers.Authorization,'Bearer test-token');
});
