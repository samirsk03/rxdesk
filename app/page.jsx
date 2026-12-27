'use client';
import { useEffect, useState } from 'react';

const tabs=['Overview','Inventory','Prescriptions','WhatsApp'];
const blankRegistration={pharmacyName:'',ownerName:'',email:'',phone:'',addressLine1:'',city:'',state:'',postalCode:'',drugLicenseNumber:'',password:''};

export default function HomePage(){
  const [status,setStatus]=useState('Connecting…'),[account,setAccount]=useState(null),[email,setEmail]=useState(''),[password,setPassword]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[tab,setTab]=useState('Overview');
  const [mode,setMode]=useState('login'),[registration,setRegistration]=useState(blankRegistration);
  const [items,setItems]=useState([]),[prescriptions,setPrescriptions]=useState([]),[selections,setSelections]=useState([]),[inventoryJson,setInventoryJson]=useState('[]'),[lineDrafts,setLineDrafts]=useState({}),[matchResults,setMatchResults]=useState({}),[quantities,setQuantities]=useState({});

  async function api(path,options={}){
    const response=await fetch('/api/'+path,{credentials:'same-origin',...options,headers:{...(options.body?{'Content-Type':'application/json'}:{}),...options.headers}});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||'Request failed');
    return data;
  }
  async function loadWorkspace(){
    const [inv,rx,wa]=await Promise.all([api('inventory'),api('prescriptions'),api('whatsapp/selections')]);
    setItems(inv.items||[]);setInventoryJson(JSON.stringify(inv.items||[],null,2));setPrescriptions(rx.prescriptions||[]);setSelections(wa.selections||[]);
  }
  async function loadSession(){
    try{const d=await api('auth/me');setAccount(d.authenticated?d:null);setStatus('Connected to RxDesk');if(d.authenticated)await loadWorkspace();}
    catch{setStatus('Backend connection failed');}
  }
  useEffect(()=>{loadSession();},[]);
  async function signIn(e){
    e.preventDefault();setBusy(true);setMessage('');
    try{const d=await api('auth/login',{method:'POST',body:JSON.stringify({email,password})});setAccount(d);setPassword('');await loadWorkspace();}
    catch(e){setMessage(e.message);}finally{setBusy(false);}
  }
  async function register(e){
    e.preventDefault();setBusy(true);setMessage('');
    try{const d=await api('auth/register',{method:'POST',body:JSON.stringify(registration)});setAccount(d);setRegistration(blankRegistration);await loadWorkspace();}
    catch(e){setMessage(e.message);}finally{setBusy(false);}
  }
  async function signOut(){
    setBusy(true);try{await api('auth/logout',{method:'POST',body:'{}'});setAccount(null);setItems([]);setPrescriptions([]);setSelections([]);setTab('Overview');}
    catch(e){setMessage(e.message);}finally{setBusy(false);}
  }
  async function refresh(){setBusy(true);try{await loadWorkspace();setMessage('Workspace refreshed.');}catch(e){setMessage(e.message);}finally{setBusy(false);}}
  async function saveInventory(){
    setBusy(true);setMessage('');
    try{const parsed=JSON.parse(inventoryJson);if(!Array.isArray(parsed))throw new Error('Inventory import must be a JSON array.');await api('inventory',{method:'PUT',body:JSON.stringify({items:parsed})});await loadWorkspace();setMessage('Inventory saved.');}
    catch(e){setMessage(e.message);}finally{setBusy(false);}
  }
  async function createDemo(){
    setBusy(true);setMessage('');
    try{await api('prescriptions/demo',{method:'POST',body:JSON.stringify({source:'synthetic_test'})});await loadWorkspace();setMessage('Synthetic prescription created.');}
    catch(e){setMessage(e.message);}finally{setBusy(false);}
  }
  function draftFor(p,line){
    return lineDrafts[p.id+':'+line.lineId]||{medicineName:line.medicineName||'',strength:line.strength||'',form:line.form||'',quantity:line.quantity??''};
  }
  function updateDraft(p,line,field,value){
    const key=p.id+':'+line.lineId;setLineDrafts(old=>({...old,[key]:{...draftFor(p,line),[field]:value}}));
  }
  async function decideLine(p,line,decision){
    setBusy(true);setMessage('');
    try{const d=draftFor(p,line);await api('prescriptions/'+p.id+'/lines/'+line.lineId,{method:'PATCH',body:JSON.stringify({decision,line:{...d,quantity:d.quantity===''?null:Number(d.quantity)}})});await loadWorkspace();setMessage(decision==='verify'?'Prescription line verified.':'Prescription line rejected.');}
    catch(e){setMessage(e.message);}finally{setBusy(false);}
  }
  async function matchInventory(p){
    setBusy(true);setMessage('');
    try{const d=await api('prescriptions/'+p.id+'/match-inventory',{method:'POST',body:'{}'});setMatchResults(old=>({...old,[p.id]:d.matching}));setMessage('Exact inventory matching complete.');}
    catch(e){setMessage(e.message);}finally{setBusy(false);}
  }
  async function approveList(p){
    const result=matchResults[p.id];if(!result)return;
    const selected=result.lines.filter(x=>x.status==='exact_match_needs_quantity_review').map(x=>({lineId:x.lineId,sku:x.sku,quantity:Number(quantities[p.id+':'+x.lineId]||1)}));
    if(!selected.length){setMessage('No exact inventory matches are available to send.');return;}
    if(!window.confirm('Send this pharmacist-approved availability and price list to the allowlisted WhatsApp test recipient? This does not create an order or reserve stock.'))return;
    setBusy(true);setMessage('');
    try{await api('prescriptions/'+p.id+'/approve-send',{method:'POST',body:JSON.stringify({items:selected})});await loadWorkspace();setMessage('Approved test list sent.');}
    catch(e){setMessage(e.message);}finally{setBusy(false);}
  }
  async function reviewSelection(selection,decision){
    const verb=decision==='approve'?'approve':'reject';
    if(!window.confirm('Are you sure you want to '+verb+' this customer medicine selection? This does not create an order, reserve stock or take payment.'))return;
    setBusy(true);setMessage('');
    try{await api('whatsapp/selections/'+selection.id+'/review',{method:'POST',body:JSON.stringify({decision})});await loadWorkspace();setMessage('Customer selection '+(decision==='approve'?'approved':'rejected')+'.');}
    catch(e){setMessage(e.message);}finally{setBusy(false);}
  }
  async function retryWhatsApp(){
    setBusy(true);setMessage('');
    try{const d=await api('whatsapp/retry',{method:'POST',body:'{}'});await loadWorkspace();setMessage('WhatsApp queue checked: '+d.processed+' event(s) processed.');}
    catch(e){setMessage(e.message);}finally{setBusy(false);}
  }

  return <main className="shell">
    <header className="topbar"><a className="brand" href="/"><span className="brandMark">Rx</span><span><strong>RxDesk</strong><small>PHARMACY OPERATIONS</small></span></a><div className="topActions"><span className="status"><i/>{status}</span>{account&&<><a className="quietButton" href="/connect-whatsapp">Connect WhatsApp</a><button className="quietButton" onClick={signOut} disabled={busy}>Sign out</button></>}</div></header>
    {!account?<section className="authWrap"><div className="authCard">
      <p className="eyebrow">PHARMACY WORKSPACE</p><h1>{mode==='login'?'Welcome to RxDesk.':'Register your pharmacy.'}</h1><p className="muted">{mode==='login'?'Sign in to manage your pharmacy. Customers continue to use WhatsApp.':'Create a pharmacy workspace. Licence status remains unverified until checked.'}</p>
      {mode==='login'?<form onSubmit={signIn}>
        <label>Business email<input type="email" autoComplete="username" required value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@pharmacy.com"/></label>
        <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={e=>setPassword(e.target.value)} placeholder="Your password"/></label>
        <button className="primaryButton" disabled={busy||status!=='Connected to RxDesk'}>{busy?'Please wait…':'Sign in to RxDesk'}</button>
      </form>:<form onSubmit={register}>
        {[
          ['pharmacyName','Pharmacy name'],['ownerName','Owner / authorised contact'],['email','Business email'],['phone','Mobile number'],['addressLine1','Street address'],['city','City'],['state','State'],['postalCode','6-digit PIN code'],['drugLicenseNumber','Drug licence number (optional)'],['password','Password (minimum 12 characters)']
        ].map(([key,label])=><label key={key}>{label}<input required={!['drugLicenseNumber'].includes(key)} type={key==='email'?'email':key==='password'?'password':'text'} autoComplete={key==='password'?'new-password':'off'} value={registration[key]} onChange={e=>setRegistration(old=>({...old,[key]:e.target.value}))}/></label>)}
        <button className="primaryButton" disabled={busy||status!=='Connected to RxDesk'}>{busy?'Please wait…':'Create pharmacy workspace'}</button>
      </form>}
      {message&&<p className="message error" role="alert">{message}</p>}
      <p className="footnote">{mode==='login'?'New pharmacy? ':'Already registered? '}<button className="secondary" type="button" onClick={()=>{setMode(mode==='login'?'register':'login');setMessage('');}}>{mode==='login'?'Register pharmacy':'Back to sign in'}</button></p>
    </div></section>:<section className="workspace">
      <div className="heading"><div><p className="eyebrow">YOUR PHARMACY</p><h1>{account.pharmacy?.name||'Pharmacy workspace'}</h1><p className="muted">Signed in as {account.user?.name||account.user?.email}.</p></div><span className="role">{account.user?.role||'staff'}</span></div>
      <nav className="tabs">{tabs.map(t=><button key={t} className={'tabButton '+(tab===t?'active':'')} onClick={()=>setTab(t)}>{t}</button>)}<button className="secondary" onClick={refresh} disabled={busy}>Refresh</button></nav>
      {message&&<p className="message" role="status">{message}</p>}
      {tab==='Overview'&&<><div className="grid"><article className="panel"><p className="eyebrow">INVENTORY</p><div className="stat">{items.length}</div><p className="small">Medicine SKUs in this pharmacy</p></article><article className="panel"><p className="eyebrow">PRESCRIPTIONS</p><div className="stat">{prescriptions.length}</div><p className="small">Recent prescription records</p></article><article className="panel"><p className="eyebrow">CUSTOMER CHANNEL</p><div className="stat">WhatsApp</div><p className="small">Customers continue to use WhatsApp</p></article></div><article className="panel"><h2>Workspace status</h2><p className="muted">Dashboard and API are served by the same Next.js application. Pharmacist verification remains mandatory before inventory matching or quoting.</p><button className="secondary" onClick={createDemo} disabled={busy}>Create synthetic prescription for testing</button></article></>}
      {tab==='Inventory'&&<article className="panel"><div className="panelHead"><div><p className="eyebrow">PHARMACY CATALOG</p><h2>Inventory</h2></div><span className="pill">{items.length} items</span></div><div className="tableWrap"><table><thead><tr><th>SKU</th><th>MEDICINE</th><th>STRENGTH</th><th>FORM</th><th>STOCK</th><th>PRICE</th></tr></thead><tbody>{items.map((i,n)=><tr key={i.sku||n}><td>{i.sku}</td><td>{i.name}</td><td>{i.strength}</td><td>{i.form}</td><td>{i.stock}</td><td>₹{(i.pricePaise/100).toFixed(2)}</td></tr>)}</tbody></table>{!items.length&&<div className="empty">No inventory items yet.</div>}</div><div style={{marginTop:24}}><label>Replace inventory with JSON array<textarea rows={10} value={inventoryJson} onChange={e=>setInventoryJson(e.target.value)} spellCheck="false"/></label><p className="small">Each item needs sku, name, strength, form, unit, stock and pricePaise. Saving replaces this pharmacy's full catalog.</p><button className="primaryButton" onClick={saveInventory} disabled={busy}>Validate and save inventory</button></div></article>}
      {tab==='Prescriptions'&&<>{prescriptions.filter(p=>p.status==='pending_review'||p.status==='verified').map(p=><article className="panel" key={p.id}><div className="panelHead"><div><p className="eyebrow">{p.source==='whatsapp_test'?'WHATSAPP TEST':'PRESCRIPTION REVIEW'}</p><h2>{p.draftLabel||'Prescription'}</h2><span className="small">{new Date(p.createdAt).toLocaleString()}</span></div><span className="pill">{p.status}</span></div>
        {p.lines?.map(line=>{const d=draftFor(p,line);return <div key={line.lineId} style={{padding:'12px 0',borderBottom:'1px solid #e5ebe7'}}><p className="small">Original draft: {line.rawDraft}</p><div className="grid" style={{gridTemplateColumns:'repeat(4,minmax(0,1fr))'}}><label>Medicine<input value={d.medicineName} disabled={line.status!=='pending'} onChange={e=>updateDraft(p,line,'medicineName',e.target.value)}/></label><label>Strength<input value={d.strength} disabled={line.status!=='pending'} onChange={e=>updateDraft(p,line,'strength',e.target.value)}/></label><label>Form<input value={d.form} disabled={line.status!=='pending'} onChange={e=>updateDraft(p,line,'form',e.target.value)}/></label><label>Quantity<input type="number" min="1" value={d.quantity} disabled={line.status!=='pending'} onChange={e=>updateDraft(p,line,'quantity',e.target.value)}/></label></div><div className="inline" style={{marginTop:10}}><span className="pill">{line.status}</span>{line.status==='pending'&&<><button className="secondary" disabled={busy} onClick={()=>decideLine(p,line,'verify')}>Verify line</button><button className="secondary" disabled={busy} onClick={()=>decideLine(p,line,'reject')}>Reject line</button></>}</div></div>})}
        {p.status==='verified'&&<div style={{marginTop:16}}><button className="secondary" disabled={busy} onClick={()=>matchInventory(p)}>Match exact inventory</button>{matchResults[p.id]&&<div style={{marginTop:12}}>{matchResults[p.id].lines.map(m=><div key={m.lineId} className="lineRow"><div><strong>{m.medicineName}</strong><div className="small">{m.reason}</div></div><div className="small">{m.status==='exact_match_needs_quantity_review'?m.sku:'No SKU'}</div>{m.status==='exact_match_needs_quantity_review'?<label>Qty<input type="number" min="1" max={m.stock} value={quantities[p.id+':'+m.lineId]??1} onChange={e=>setQuantities(old=>({...old,[p.id+':'+m.lineId]:e.target.value}))}/></label>:<span className="pill">{m.status}</span>}<span className="small">{m.stock===undefined?'':('Stock '+m.stock)}</span></div>)}{p.source==='whatsapp_test'&&<button className="primaryButton" style={{marginTop:14}} disabled={busy} onClick={()=>approveList(p)}>Approve & send list to test WhatsApp</button>}</div>}</div>}
      </article>)}{!prescriptions.length&&<article className="panel"><div className="empty">No prescriptions in this pharmacy.</div><button className="secondary" onClick={createDemo} disabled={busy}>Create synthetic test prescription</button></article>}</>}
      {tab==='WhatsApp'&&<article className="panel"><div className="panelHead"><div><p className="eyebrow">TEST INTEGRATION</p><h2>WhatsApp queue</h2><p className="small">Preview deployment only · synthetic test recipients only</p></div><button className="secondary" onClick={retryWhatsApp} disabled={busy}>Retry queued events</button></div><p className="muted">Incoming test messages are saved to MongoDB before background processing. Prescription images are processed in memory and are not stored. The pharmacist must verify every line before any availability list can be sent.</p><div className="tableWrap"><table><thead><tr><th>RECEIVED</th><th>STATUS</th><th>DELIVERY</th><th>LINES</th></tr></thead><tbody>{prescriptions.filter(p=>p.source==='whatsapp_test').map(p=><tr key={p.id}><td>{new Date(p.createdAt).toLocaleString()}</td><td>{p.status}</td><td>{p.deliveryStatus||'Not sent'}</td><td>{p.lines?.length||0}</td></tr>)}</tbody></table>{!prescriptions.some(p=>p.source==='whatsapp_test')&&<div className="empty">No WhatsApp test prescriptions yet.</div>}</div><div style={{marginTop:24}}><div className="panelHead"><div><p className="eyebrow">CUSTOMER REQUESTS</p><h2>Selections awaiting pharmacist review</h2></div><span className="pill">{selections.length} pending</span></div><div className="tableWrap"><table><thead><tr><th>SUBMITTED</th><th>CUSTOMER</th><th>SELECTED MEDICINES</th><th>STATUS</th><th>REVIEW</th></tr></thead><tbody>{selections.map(s=><tr key={s.id}><td>{s.submittedAt?new Date(s.submittedAt).toLocaleString():'—'}</td><td>{s.customer}</td><td>{s.items.map(i=>i.name+' '+i.strength+' · '+i.quantity+' '+i.unit).join('; ')}</td><td>{s.status}</td><td><div className="inline"><button className="secondary" disabled={busy} onClick={()=>reviewSelection(s,'approve')}>Approve</button><button className="secondary" disabled={busy} onClick={()=>reviewSelection(s,'reject')}>Reject</button></div></td></tr>)}</tbody></table>{!selections.length&&<div className="empty">No customer selections are waiting for review.</div>}</div></div></article>}
    </section>}
    <footer>RXDESK · NEXT.JS FULL-STACK MIGRATION · SYNTHETIC TEST DATA ONLY</footer>
  </main>;
}
