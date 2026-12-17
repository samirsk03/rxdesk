import http from 'node:http';import {randomBytes,timingSafeEqual} from 'node:crypto';import {readFile} from 'node:fs/promises';import {seed,sample,quote,validateInventory} from './core.js';import {extract} from './vision.js';
const tenants=seed();const tokens=new Map([...tenants.keys()].map(k=>[k,randomBytes(24).toString('hex')]));const port=Number(process.env.PORT||3000);let visionCalls=0;let visionWindow=Date.now();
const send=(res,status,body)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(body));};
const fail=(status,message)=>Object.assign(Error(message),{status});
async function body(req){if(!req.headers['content-type']?.startsWith('application/json'))throw fail(415,'JSON required');let n=0,parts=[];for await(const p of req){n+=p.length;if(n>7_100_000)throw fail(413,'Request too large');parts.push(p);}try{return JSON.parse(Buffer.concat(parts).toString());}catch{throw fail(400,'Invalid JSON');}}
function auth(req,slug){const expected=Buffer.from(tokens.get(slug));const actual=Buffer.from(req.headers.authorization?.replace(/^Bearer /,'')??'');if(actual.length!==expected.length||!timingSafeEqual(actual,expected))throw fail(401,'Invalid pharmacy admin token');}
const staticFiles={'/':['index.html','text/html; charset=utf-8'],'/app.js':['app.js','text/javascript; charset=utf-8'],'/style.css':['style.css','text/css; charset=utf-8']};
const server=http.createServer(async(req,res)=>{res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
 try{const url=new URL(req.url,'http://localhost');const p=url.pathname;
 if(req.method==='GET'&&staticFiles[p]){const [file,mime]=staticFiles[p];res.writeHead(200,{'Content-Type':mime,'Cache-Control':'no-store'});return res.end(await readFile(new URL('../public/'+file,import.meta.url)));}
 if(req.method==='GET'&&p==='/api/config')return send(res,200,{tenants:[...tenants].map(([slug,t])=>({slug,name:t.name})),visionEnabled:!!(process.env.OPENAI_API_KEY&&process.env.OPENAI_MODEL),demo:true});
 const m=p.match(/^\/api\/pharmacies\/([a-z-]+)\/(sample|quote|extract|inventory)$/);if(!m||!tenants.has(m[1]))throw fail(404,'Not found');const [,slug,action]=m,t=tenants.get(slug);
 if(action==='sample'&&req.method==='GET')return send(res,200,{lines:sample});
 if(action==='quote'&&req.method==='POST'){const b=await body(req);return send(res,200,quote(t.inventory,b.lines));}
 if(action==='extract'&&req.method==='POST'){if(Date.now()-visionWindow>60000){visionCalls=0;visionWindow=Date.now();}if(visionCalls>=5)throw fail(429,'Local demo vision rate limit reached.');visionCalls++;const b=await body(req);if(b.syntheticConsent!==true)throw fail(400,'Use only synthetic or properly anonymised test images.');return send(res,200,{lines:await extract(b.image)});}
 if(action==='inventory'){auth(req,slug);if(req.method==='GET')return send(res,200,{items:t.inventory});if(req.method==='PUT'){const b=await body(req);t.inventory=validateInventory(b.items);return send(res,200,{items:t.inventory});}}
 throw fail(405,'Method not allowed');
 }catch(e){if(!res.headersSent)send(res,e.status||400,{error:e.message||'Request failed'});}
});
server.listen(port,'127.0.0.1',()=>{console.log('Local demo: http://127.0.0.1:'+port);console.log('Admin tokens (local demo only; reset on restart):');for(const [k,v] of tokens)console.log(k+': '+v);console.log('No real patient records. Inventory resets on restart. Do not expose publicly.');});
