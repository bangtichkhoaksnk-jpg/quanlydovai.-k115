import assert from 'node:assert/strict';
import {readDashboard} from '../lib/dashboard-data.ts';
const make=(count,fields={})=>Array.from({length:count},(_,id)=>({id:String(id),...fields}));
const tables={
 settings:[{key:'title'}],items:make(1,{name:'Ga'}),packageItems:[{package_id:'0',item_id:'0'}],
 patients:make(2101,{status:'ACTIVE'}),transactions:make(3021),stock:[{item_id:'0',quantity:20,catalog_items:{item_type:'LINEN'}}],
 issues:make(1201,{patient_id:'test'}),issueLines:make(2402,{item_id:'0',slip_id:'1200'}),
 collections:make(901),collectionLines:make(1105,{collection_id:'900'}),
 inventories:make(600),inventoryLines:make(2010,{inventory_id:'599'}),losses:make(810)
};
function batch(query){
 const params=new URLSearchParams(query);
 const pages={};
 for (const [key,list] of Object.entries(tables)){
  if(params.size>1&&!params.has(key))continue;
  const start=Number(params.get(key));
  pages[key]={total:list.length,rows:structuredClone(list.slice(start,start+137))};
 }
 return {session:{id:'test',role:'STAFF'},pages};
}
const result=await readDashboard(async q=>batch(q));
assert.equal(result.summary.activePatients,2101);
assert.equal(result.summary.totalLinen,20);
assert.equal(result.transactions.length,3021);
assert.equal(result.losses.length,810);
assert.equal(result.issues[1200].issue_items.length,2402);
assert.equal(result.issues[1200].issue_items[0].catalog_items.name,'Ga');
assert.equal(result.collections[900].collection_items.length,1105);
assert.equal(result.inventories[599].inventory_items.length,2010);
for(const mode of ['duplicate','missing','different','session','offline']){
 await assert.rejects(readDashboard(async q=>{
   const b=batch(q);
   if(q.includes('patients=')){
     if(mode==='duplicate')b.pages.patients.rows[0].id='0';
     if(mode==='missing')b.pages.patients.rows=[];
     if(mode==='different')b.pages.patients.total++;
     if(mode==='session')b.session.id='other';
     if(mode==='offline')throw new Error('offline');
   }
   return b;
 }));
}
console.log('Pagination, summaries, joins, interruption and concurrent-change checks passed');

const {screens}=await import('../lib/dashboard-data.ts');
for(const screen of Object.keys(screens)){
 const requested=new Set();
 const scoped=await readDashboard(async query=>{
  const params=new URLSearchParams(query);
  assert.equal(params.get('screen'),screen);
  const pages={};
  for(const key of params.keys()){
   if(['v','screen','day'].includes(key))continue;
   requested.add(key);
   const list=tables[key]||[];
   const start=Number(params.get(key));
   pages[key]={rows:structuredClone(list.slice(start,start+301)),total:list.length};
  }
  return {session:{id:'test',role:'ADMIN'},pages};
 },screen,'2026-12-14');
 if(screen==='reports')assert.equal(scoped.transactions.length,3021);
 else assert.equal(requested.has('transactions'),false);
 if(screen==='warehouse')assert.equal(requested.has('issueLines'),false);
 if(screen==='overview'){
  assert.equal(requested.has('inventoryLines'),false);
  assert.equal(requested.has('issueLines'),false);
 }
 if(screen==='balances'){
  assert.equal(scoped.issuesByPatient.get('test').length,1201);
 }
}
console.log('Screen-specific requests and separate balances passed');
