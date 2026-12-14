type Row = Record<string, any>;
type Loan = {itemId:string;borrowedQty:number;returnedQty:number};

function requireRows(rows:unknown, key:string) {
  if(!Array.isArray(rows)||rows.some(r=>!r?.[key])||
    new Set(rows.map(r=>r[key])).size!==rows.length)throw new Error('invalid snapshot');
}

// This read must not be combined with a different patient list. A missing or
// malformed result is never interpreted as zero loans, especially at discharge.
export function parseLive(data:Row,day:string,reference:boolean){
  if(data?.version!==1||data.day!==day)throw new Error('invalid version');
  requireRows(data.patients,'id');
  requireRows(data.stock,'item_id');
  if(data.patients.some((p:Row)=>p.status!=='ACTIVE'||!Object.hasOwn(p,'episode')||!Number.isSafeInteger(p.collection_revision)||p.collection_revision<0)||
    data.stock.some((r:Row)=>!Number.isFinite(r.quantity)||!r.catalog_items))throw new Error('invalid row');
  const patients=new Set(data.patients.map((p:Row)=>p.id));
  const totals=data.overview;
  for(const key of ['admitted','discharged','linen','supply','returned','lost']){
    if(!Number.isFinite(totals?.[key]))throw new Error('invalid daily summary');
  }
  const balances=data.balances;
  if(balances?.version!==1||!Array.isArray(balances.rows)||balances.count!==balances.rows.length)
    throw new Error('invalid loan summary');
  const loans=new Map<string,Loan[]>(),seen=new Set<string>();
  for(const [patient,item,quantity] of balances.rows){
    const key=patient+'/'+item;
    if(!patients.has(patient)||!item||!Number.isFinite(quantity)||quantity<=0||seen.has(key))throw new Error('invalid loan');
    seen.add(key);
    if(!loans.has(patient))loans.set(patient,[]);
    loans.get(patient)!.push({itemId:item,borrowedQty:quantity,returnedQty:quantity});
  }
  if(reference){
    for(const key of ['settings','items','staff','departments','packages','packageItems']){
      if(!Array.isArray(data.reference?.[key]))throw new Error('missing catalog');
    }
  }
  return {day,patients:data.patients,stock:data.stock,loans:[...loans],daily:totals,reference:data.reference};
}

// Private to one mounted session. Each part carries a SHA-256 of the exact
// UTF-8 text sent by Postgres. Keep the wire text separate from editable rows.
export type Parts = Map<string,{hash:string;body:string}>;
export function validPart(k:string){
  return /^(?:stock|reference|p(?:[0-9]|[1-5][0-9]|6[0-3]))$/.test(k);
}
export function validHash(hash:unknown):hash is string{
  return typeof hash==='string' && /^[0-9a-f]{64}$/.test(hash);
}
export function fingerprints(previous?:Parts){
  return Object.fromEntries(Array.from(previous??[],([key,part])=>[key,part.hash]));
}

export async function unpackLive(wire:Row,day:string,previous?:Parts){
  const fail=():never=>{throw new Error('Chưa nhận đủ dữ liệu. Vui lòng đồng bộ lại.')};
  if(wire?.version!==2 || wire.day!==day || !Array.isArray(wire.sequence) ||
     !Array.isArray(wire.fields)||new Set(wire.fields).size!==wire.fields.length||
     wire.fields.some((k:unknown)=>typeof k!=='string'||!/^[a-z][a-z_]*$/.test(k))||
     wire.sequence.length!==wire.patients || !Array.isArray(wire.items) ||
     new Set(wire.items).size!==wire.items.length || wire.items.some((x:unknown)=>typeof x!=='string'||!x) ||
     !wire.parts?.reference || !wire.parts.stock || Object.keys(wire.parts).length>66)fail();
  const parts:Parts=new Map();
  const rows=new Map<string,any>();
  await Promise.all(Object.keys(wire.parts).map(async key=>{
    const data=wire.parts[key];
    if(!validPart(key)||!Array.isArray(data)||data.length!==2||!validHash(data[0]))return fail();
    const [hash,body]=data;
    if(body===null){
      const old=previous?.get(key);
      if(!old||old.hash!==hash)return fail();
      parts.set(key,old);
      rows.set(key,JSON.parse(old.body));
    }else{
      if(typeof body!=='string')return fail();
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(body));
      const digest=Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
      if(digest!==hash)return fail();
      parts.set(key,{hash,body});
      rows.set(key,JSON.parse(body));
    }
  }));
  const offsets=new Map<string,number>();
  const patients:Row[]=[],loans:[string,string,number][]=[];
  // Replay the original patient order, including ties on creation time. The
  // current response supplies the item dictionary, even for reused blocks.
  for(const index of wire.sequence){
    if(!Number.isInteger(index)||index<0||index>=64)fail();
    const key='p'+index, bucket=rows.get(key), offset=offsets.get(key)??0;
    if(!Array.isArray(bucket)||!Array.isArray(bucket[offset])||bucket[offset].length!==2)fail();
    const [values,details]=bucket[offset];
    if(!Array.isArray(values)||values.length!==wire.fields.length)fail();
    const patient=Object.fromEntries(wire.fields.map((key:string,i:number)=>[key,values[i]]));
    if(typeof patient?.id!=='string'||parseInt(patient.id.slice(0,2),16)%64!==index||!Array.isArray(details))fail();
    patients.push(patient);
    offsets.set(key,offset+1);
    for(const line of details){
      if(!Array.isArray(line)||line.length!==2||!Number.isInteger(line[0])||!wire.items[line[0]])fail();
      loans.push([patient.id,wire.items[line[0]],line[1]]);
    }
  }
  if(offsets.size+2!==parts.size)fail();
  for(const [key,count] of offsets)if(rows.get(key).length!==count)fail();
  const snapshot=parseLive({version:1,day,patients,stock:rows.get('stock'),reference:rows.get('reference'),
    balances:{version:1,count:wire.count,rows:loans},overview:wire.overview},day,true);
  return {parts,snapshot};
}
