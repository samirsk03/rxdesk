const normalize = x => String(x ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
const strengthKey = x => normalize(x).replace(/\s+/g,'');
const safeInt = n => Number.isSafeInteger(n) && n >= 0;
export const seed = () => new Map([
 ['green-cross',{name:'Green Cross • Demo',inventory:[{sku:'A1',name:'Sample A',strength:'10 mg',form:'tablet',unit:'tablet',stock:80,pricePaise:650},{sku:'B1',name:'Sample B',strength:'20 mg',form:'capsule',unit:'capsule',stock:20,pricePaise:1250},{sku:'C1',name:'Sample C',strength:'5 mg/ml',form:'syrup',unit:'bottle',stock:0,pricePaise:9000}]}],
 ['city-care',{name:'City Care • Demo',inventory:[{sku:'A1',name:'Sample A',strength:'10 mg',form:'tablet',unit:'tablet',stock:3,pricePaise:800},{sku:'B2',name:'Sample B',strength:'40 mg',form:'capsule',unit:'capsule',stock:50,pricePaise:1900}]}]
]);
export const sample = [{name:'Sample A',strength:'10 mg',form:'tablet',quantity:10,unit:'tablet',unclear:false},{name:'Sample B',strength:'20 mg',form:'capsule',quantity:6,unit:'capsule',unclear:false},{name:'Sample C',strength:'5 mg/ml',form:'syrup',quantity:1,unit:'bottle',unclear:false}];
export function validateLines(lines){
 if(!Array.isArray(lines)||!lines.length||lines.length>40) throw Error('Enter 1–40 medicine lines.');
 return lines.map(x=>{
  if(!x||typeof x!=='object'||typeof x.unclear!=='boolean') throw Error('Invalid medicine line.');
  for(const k of ['name','strength','form','unit']) if(typeof x[k]!=='string'||x[k].length>150) throw Error('Invalid '+k);
  if(x.quantity!==null&&(!Number.isSafeInteger(x.quantity)||x.quantity<1||x.quantity>10000)) throw Error('Invalid quantity');
  return Object.fromEntries(['name','strength','form','quantity','unit','unclear'].map(k=>[k,typeof x[k]==='string'?x[k].trim():x[k]]));
 });
}
export function quote(inventory,raw){
 const lines=validateLines(raw);const used=new Map();
 const results=lines.map(line=>{
  const base={...line,status:'review',reason:'',unitPricePaise:null,lineTotalPaise:null};
  if(line.unclear||!line.name||!line.strength||!line.form) return {...base,reason:'Unclear or missing name, strength or dosage form.'};
  const matches=inventory.filter(i=>normalize(i.name)===normalize(line.name)&&strengthKey(i.strength)===strengthKey(line.strength)&&normalize(i.form)===normalize(line.form));
  if(!matches.length) return {...base,status:'not_found',reason:'No exact inventory match; ask pharmacist. Not proof of unavailability.'};
  if(matches.length!==1) return {...base,reason:'Multiple inventory matches; verify SKU.'};
  const i=matches[0]; const unitPricePaise=i.pricePaise;
  if(!line.quantity||!line.unit||normalize(i.unit)!==normalize(line.unit)) return {...base,unitPricePaise,inventoryUnit:i.unit,reason:'Quantity or selling unit needs verification.'};
  const remaining=i.stock-(used.get(i.sku)||0);
  if(remaining<line.quantity) return {...base,status:remaining===0?'out_of_stock':'insufficient_stock',unitPricePaise,inventoryUnit:i.unit,reason:'Requested quantity is not available.'};
  used.set(i.sku,(used.get(i.sku)||0)+line.quantity);
  return {...base,status:'available',unitPricePaise,inventoryUnit:i.unit,lineTotalPaise:unitPricePaise*line.quantity,reason:'Exact catalog match; subject to pharmacist verification.'};
 });
 return {lines:results,subtotalPaise:results.reduce((a,x)=>a+(x.lineTotalPaise??0),0),partial:results.some(x=>x.status!=='available'),status:'PRELIMINARY_ONLY',stockReserved:false,paymentAllowed:false};
}
export function validateInventory(raw){
 if(!Array.isArray(raw)||raw.length>10000) throw Error('Invalid inventory list');
 const seen=new Set();return raw.map(i=>{
  if(!i||typeof i!=='object') throw Error('Invalid inventory item');
  const row={};for(const k of ['sku','name','strength','form','unit']){if(typeof i[k]!=='string'||!i[k].trim()||i[k].length>150) throw Error('Invalid '+k);row[k]=i[k].trim();}
  const skuKey=row.sku.toLowerCase();if(seen.has(skuKey)) throw Error('Duplicate SKU');seen.add(skuKey);
  for(const k of ['stock','pricePaise']){if(!safeInt(i[k])||i[k]>100000000) throw Error('Invalid '+k);row[k]=i[k];}return row;
 });
}
