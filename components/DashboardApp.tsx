'use client';
import { FormEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createViewSource, localDay, type ViewSource, type InitialData } from '@/lib/view-source';
import { borrowedFor, fetchScreen } from '@/lib/dashboard-data';
import { useHistoryPage } from './useHistoryPage';
import SettingsPanel from './SettingsPanel';

type AnyRow = Record<string, any>;
type Line = { itemId:string; quantity:number };
const today=localDay;
const escapeHtml=(value:any)=>String(value??'').replace(/[&<>"']/g,char=>char==='&'?'&amp;':char==='<'?'&lt;':char==='>'?'&gt;':char==='"'?'&quot;':'&#39;');
const displayDate=(value:string)=>value?new Date(value+'T00:00:00').toLocaleDateString('vi-VN'):'';

async function request(url:string,options?:RequestInit){
 const r=await fetch(url,{cache:'no-store',credentials:'same-origin',...options});
 if(r.redirected && new URL(r.url).pathname==='/login')throw new Error('Phiên đăng nhập đã hết hạn.');
 const j=await r.json().catch(()=>({ok:false,error:`Máy chủ trả về mã lỗi ${r.status}.`}));
 if(!r.ok||!j.ok){const raw=j?.error;const message=typeof raw==='string'?raw:[raw?.message,raw?.details,raw?.hint].filter(Boolean).join(' — ');throw new Error(message||'Không thể xử lý yêu cầu. Vui lòng thử lại.');}
 return j.data
}
async function action(name:string,payload:AnyRow){return request('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:name,...payload})})}
async function uploadFile(file:File|null){if(!file)return '';const form=new FormData();form.set('file',file);const result=await request('/api/upload',{method:'POST',body:form});return result.path as string}

function SmartItemInput({items,value,onChange,stock=false}:{items:AnyRow[],value:string,onChange:(id:string)=>void,stock?:boolean}){
 const selectedLabel=useMemo(()=>{const row=items.find(x=>x.id===value);return row?`${row.code} - ${row.name}`:''},[items,value]);
 const [query,setQuery]=useState(selectedLabel);
 useEffect(()=>{setQuery(selectedLabel)},[selectedLabel]);
 const norm=(s:string)=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d').toLowerCase();
 const found=query.trim()?items.filter(x=>x.active&&norm(`${x.code} ${x.name} ${x.item_group||''}`).includes(norm(query))).slice(0,20):[];
 const handleInput=(text:string)=>{setQuery(text);if(value)onChange('')};
 return <div className="smart-select"><input value={query} onChange={e=>handleInput(e.target.value)} placeholder="Gõ mã hoặc tên mặt hàng" autoComplete="off"/>{query.trim()&&<div className="search-results">{found.length?found.map(x=>{const st=x.warehouse_stock?.[0]?.quantity;return <button type="button" className="search-item" style={{display:'block',width:'100%',textAlign:'left',background:'white',border:0}} key={x.id} onClick={()=>onChange(x.id)}>{x.code} - {x.name}{stock?` - Tồn ${st??0} ${x.unit}`:''}</button>}):<div className="search-item muted">Không tìm thấy mặt hàng phù hợp.</div>}</div>}</div>
}

function LinesEditor({items,lines,setLines,stock=false}:{items:AnyRow[],lines:Line[],setLines:(v:Line[])=>void,stock?:boolean}){const change=(i:number,key:keyof Line,value:any)=>setLines(lines.map((x,n)=>n===i?{...x,[key]:value}:x));return <><div className="table-wrap"><table><thead><tr><th>Mặt hàng</th><th>Số lượng</th><th>Thao tác</th></tr></thead><tbody>{lines.map((line,i)=><tr key={i}><td><SmartItemInput items={items} value={line.itemId} onChange={id=>change(i,'itemId',id)} stock={stock}/></td><td><input type="number" min="1" value={line.quantity} onChange={e=>change(i,'quantity',Number(e.target.value))}/></td><td><button type="button" className="btn danger" disabled={lines.length===1} onClick={()=>setLines(lines.filter((_,n)=>n!==i))}>Xóa</button></td></tr>)}</tbody></table></div><div className="actions"><button type="button" className="btn secondary" onClick={()=>setLines([...lines,{itemId:'',quantity:1}])}>＋ Thêm hàng</button></div></>}

// Limit only mounted rows. Totals, filters, print and Excel use the full arrays.
function useTablePage(rows:AnyRow[],filter:string){
 const [selection,setSelection]=useState({filter,index:0});
 const last=Math.max(0,Math.ceil(rows.length/100)-1);
 const index=selection.filter===filter?Math.min(selection.index,last):0;
 const button=(title:string,to:number)=><button type="button" disabled={to<0||to>last||to===index} className="btn secondary" onClick={()=>setSelection({filter,index:to})}>{title}</button>;
 return {rows:rows.slice(index*100,index*100+100),controls:last>0&&<div className="actions">
   {button('Đầu',0)}{button('Trước',index-1)}<span>Trang {index+1}/{last+1} · {rows.length} dòng</span>{button('Sau',index+1)}{button('Cuối',last)}
 </div>};
}

function usePeriod(initial:AnyRow,screen:string,from:string,to:string){
 const key=from+'/'+to;
 const same=initial.period?.from===from&&initial.period?.to===to;
 const [result,setResult]=useState<AnyRow|null>(null);
 const [retry,setRetry]=useState(0);
 const invalid=Boolean(from&&to&&from>to);
 useEffect(()=>{
   if(same||invalid)return;
   let current=true;
   const controller=new AbortController();
   setResult(null);
   const timer=setTimeout(()=>controller.abort(),45000);
   const debounce=setTimeout(()=>{
     fetchScreen(screen,today(),controller.signal,{from,to}).then(data=>{
       if(data.session.id!==initial.session.id||data.session.role!==initial.session.role)throw new Error('Phiên đăng nhập đã thay đổi.');
       if(current)setResult({key,initial,data});
     }).catch(e=>{if(current)setResult({key,initial,error:e.name==='AbortError'?'Quá thời gian tải.':e.message})})
       .finally(()=>clearTimeout(timer));
   },250);
   return ()=>{current=false;clearTimeout(timer);clearTimeout(debounce);controller.abort()};
 },[key,initial,invalid,retry,same,screen,from,to]);
 const latest=result?.key===key&&result?.initial===initial?result:null;
 const value=same?initial:latest?.data;
 const notice=invalid?<div className="alert error">Ngày bắt đầu không được lớn hơn ngày kết thúc.</div>:
   latest?.error?<div className="alert error">{latest.error} <button className="btn secondary" type="button" onClick={()=>setRetry(n=>n+1)}>Thử lại</button></div>:
   !value?<p role="status">Đang lấy dữ liệu theo kỳ…</p>:null;
 return {value,notice};
}

export default function DashboardApp({initialSession,initial}:{initialSession:AnyRow,initial:InitialData}){
 const router=useRouter();const [data,setData]=useState<AnyRow|null>(null);const [tab,setTab]=useState('overview');const [toast,setToast]=useState('');const [error,setError]=useState('');const [saving,setSaving]=useState(false);const [refreshing,setRefreshing]=useState(false);const [sidebarOpen,setSidebarOpen]=useState(false);const savingRef=useRef(false);const loadSeqRef=useRef(0);
 const [source]=useState(()=>createViewSource({id:initialSession.id,role:initialSession.role},initial));
 const [syncError,setSyncError]=useState('');
 const target=tab;
 const load=async(background=false,force=false)=>{
  const seq=++loadSeqRef.current;
  if(force)source.refresh();
  setRefreshing(true);
  try{
   const fresh=await source.load(tab);
   if(seq!==loadSeqRef.current)return;
   setData({...fresh,screen:tab});
   setSyncError('');setError('');
   // Warm only the shared active-patient view. Histories and reports
   // are fetched exclusively when their respective screens are opened.
   if(tab==='overview'&&!fresh.daily)void source.get('desk').catch(()=>{});
  }catch(e:any){
   if(seq===loadSeqRef.current){
    const message=e?.name==='AbortError'?'Quá thời gian tải dữ liệu.':e.message;
    setSyncError((background?'Đã lưu nhưng chưa tải đủ dữ liệu mới. Không nhập lại phiếu. ':'')+message);
    if(message.includes('hết hạn')){source.clear();window.location.replace('/login')}
   }
  }finally{if(seq===loadSeqRef.current)setRefreshing(false)}
 };
 useEffect(()=>()=>source.clear(),[source]);
 useLayoutEffect(()=>{
  const cached=source.peek(tab);
  if(cached){
   setData({...cached,screen:tab});
   setRefreshing(false);setSyncError('');setError('');
  }else void load();
  return ()=>{++loadSeqRef.current};
 },[tab]);
 useEffect(()=>{document.body.classList.toggle('menu-open',sidebarOpen);const close=(e:KeyboardEvent)=>{if(e.key==='Escape')setSidebarOpen(false)};window.addEventListener('keydown',close);return()=>{document.body.classList.remove('menu-open');window.removeEventListener('keydown',close)}},[sidebarOpen]);const notify=(m:string)=>{setToast(m);setTimeout(()=>setToast(''),3500)};
 const doAction=async(name:string,payload:AnyRow|(()=>Promise<AnyRow>))=>{
  if(refreshing||syncError){const message='Cần đồng bộ xong trước khi lưu phiếu tiếp theo.';setError(message);throw new Error(message)}
  if(savingRef.current)throw new Error('Dữ liệu đang được lưu, vui lòng chờ hoàn tất.');
  savingRef.current=true;setSaving(true);
  try{setError('');const prepared=typeof payload==='function'?await payload():payload;const result=await action(name,prepared).catch((e:any)=>{
   if(e instanceof TypeError)throw new Error('Mất kết nối. Chưa xác nhận được kết quả lưu. Hãy đối chiếu phiếu trước khi nhập lại.');
   throw e;
  });source.invalidate(name);notify('Đã lưu thành công.');void load(true);return result}
  catch(e:any){source.clear();setError(e.message);throw e}
  finally{savingRef.current=false;setSaving(false)}
 };
 const ready=data?.screen===target;
 const session=data?.session||initialSession;
 const settings=Object.fromEntries((data?.settings||[]).map((x:AnyRow)=>[x.key,x.value]));
 const stockAlert=/^KHÔNG ĐỦ TỒN KHO:|^Không tìm thấy mặt hàng trong kho:/i.test(error.trim());
 const menus=[['overview','🏠 Tổng quan'],['issue','📤 Tiếp nhận + cấp phát'],['collection','📥 Thu gom - ra viện'],['warehouse','📦 Kho đồ vải - vật tư'],['inventory','🧮 Kiểm kê khoa'],['losses','⚠️ Mất đồ'],['tracking','📌 Theo dõi'],['reports','🔒 Báo cáo'],['settings','🔒 Cài đặt']];
 async function logout(){source.clear();await request('/api/auth/logout',{method:'POST'});router.replace('/login')}
 return <div className="shell">
  <button type="button" className={`sidebar-backdrop ${sidebarOpen?'show':''}`} aria-label="Đóng menu" onClick={()=>setSidebarOpen(false)}/>
  <aside className={`sidebar ${sidebarOpen?'open':''}`} aria-label="Menu chức năng">
   <div className="sidebar-head"><div className="brand">QUẢN LÝ ĐỒ VẢI</div><button type="button" className="sidebar-close" aria-label="Đóng menu" onClick={()=>setSidebarOpen(false)}>✕</button></div>
   <nav className="nav">{menus.map(m=><button key={m[0]} className={tab===m[0]?'active':''} onClick={()=>{if((m[0]==='reports'||m[0]==='settings')&&session.role!=='ADMIN'){setError('Chỉ người quản lý được mở mục này.');return}if(savingRef.current)return;if(tab!==m[0]){setSyncError('');setTab(m[0])}else void load(false,true);setError('');setSidebarOpen(false)}}>{m[1]}</button>)}</nav>
  </aside>
  <main className="main">
   <header className="topbar app-header"><div className="header-title"><button type="button" className="menu-toggle" aria-label="Mở menu" aria-expanded={sidebarOpen} onClick={()=>setSidebarOpen(true)}>☰</button><div><h1>{settings.APP_TITLE||'QUẢN LÝ ĐỒ VẢI'}</h1><div className="muted">{settings.HOSPITAL_NAME||'Bệnh viện Đa khoa 115 Nghệ An'} {settings.DEPARTMENT_NAME}</div></div></div><div className="user-area"><strong>{session.fullName}</strong><span>·</span><button type="button" className="btn secondary" disabled={saving||refreshing} onClick={()=>load(false,true)}>Làm mới</button><button className="btn secondary" onClick={logout}>Đăng xuất</button></div></header>{error&&!stockAlert&&<div className="alert error">{error}</div>}
 {stockAlert?<div className="stock-alert-backdrop" role="presentation"><section className="stock-alert-modal" role="alertdialog" aria-modal="true" aria-labelledby="stock-alert-title"><div className="stock-alert-icon" aria-hidden="true">!</div><div className="stock-alert-content"><h2 id="stock-alert-title">CẢNH BÁO KHÔNG ĐỦ HÀNG XUẤT</h2><p>{error}</p></div><button type="button" className="btn danger stock-alert-close" onClick={()=>setError('')}>Đóng cảnh báo</button></section></div>:null}
 {syncError&&<div role="alert" className="alert error">{syncError} <button type="button" className="btn" disabled={refreshing} onClick={()=>load(Boolean(ready),true)}>Đồng bộ lại</button></div>}
 {saving&&<div className="saving-overlay" role="status" aria-live="assertive"><div className="saving-box"><span className="saving-spinner" aria-hidden="true"/><strong>{refreshing?'Đã lưu · đang đồng bộ…':'Đang lưu dữ liệu…'}</strong><span>Hệ thống đang cập nhật, vui lòng không bấm lại.</span></div></div>}{refreshing&&!saving&&ready&&<div className="sync-status" role="status" aria-live="polite">Đang đồng bộ…</div>}
 {!ready&&!syncError&&<section className="card" role="status"><h2>{menus.find(m=>m[0]===tab)?.[1]}</h2><p>Đang kết nối. Có thể chọn mục khác trong menu.</p><button type="button" className="btn secondary" onClick={()=>load(false,true)}>Tải lại</button></section>}
 {ready&&data&&<>{tab==='overview'&&<Overview data={data} source={source}/>} {tab==='issue'&&<Issue data={data} save={doAction}/>} {tab==='collection'&&<Collection data={data} save={doAction}/>} {tab==='warehouse'&&<Warehouse data={data} save={doAction}/>} {tab==='inventory'&&<Inventory data={data} save={doAction}/>} {tab==='losses'&&<Losses data={data} save={doAction}/>} {tab==='tracking'&&<Tracking data={data}/>} {tab==='reports'&&<Reports data={data}/>} {tab==='settings'&&<SettingsPanel data={data} save={doAction}/>}</>} {toast&&<div className="toast">{toast}</div>}<footer className="app-footer">Tận tâm – Tận tình – Nâng tầm chất lượng <span>Phạm Văn Tú</span></footer>
  </main>
 </div>
}

function Overview({data,source}:{data:AnyRow,source:ViewSource}){
 const [balances,setBalances]=useState<AnyRow|null>(null);
 const [balanceError,setBalanceError]=useState(false);
 const [attempt,setAttempt]=useState(0);
 useEffect(()=>{
   let current=true;
   if(data.daily)return;
   setBalances(null);setBalanceError(false);
   source.get('balances')
    .then(result=>{if(current)setBalances({...result,source:data})})
    .catch(()=>{if(current)setBalanceError(true)});
   return ()=>{current=false};
 },[data,attempt,source]);
 const day=data.day,active=data.patients.filter((p:AnyRow)=>p.status==='ACTIVE');
 const admitted=data.daily?.admitted??data.patients.filter((x:AnyRow)=>x.admission_date===day).length;
 const discharged=data.daily?.discharged??data.patients.filter((x:AnyRow)=>x.discharge_date===day).length;
 const issued=(type:string)=>data.todayIssued.filter((i:AnyRow)=>i.catalog_items?.item_type===type).reduce((a:number,i:AnyRow)=>a+Number(i.quantity),0);
 const issuedLinen=data.daily?.linen??issued('LINEN'),issuedSupply=data.daily?.supply??issued('SUPPLY');
 const collected=data.daily?.returned??data.todayReturned.reduce((a:number,i:AnyRow)=>a+Number(i.returned_qty),0);
 const losses=data.daily?.lost??data.losses.filter((x:AnyRow)=>x.loss_date===day).reduce((a:number,x:AnyRow)=>a+Number(x.quantity),0);
 const cards=[['Bệnh nhân hiện tại',active.length],['Vào viện hôm nay',admitted],['Ra viện hôm nay',discharged],['Đồ vải đã cấp',issuedLinen],['Đồ vải đã thu',collected],['Vật tư đã cấp',issuedSupply],['Thiếu/mất hôm nay',losses]];
 const current=data.daily?data:balances?.source===data?balances:null;
 const totals=new Map<string,{patients:number;expected:number}>();
 for(const patient of active){
  const row=totals.get(patient.department_id)??{patients:0,expected:0};
  row.patients++;
  if(current)for(const loan of borrowedFor(current,patient.id))row.expected+=loan.borrowedQty;
  totals.set(patient.department_id,row);
 }
 const byDept=data.departments.filter((d:AnyRow)=>d.active).map((d:AnyRow)=>{
  const row=totals.get(d.id);
  return {...d,patients:row?.patients??0,expected:current?(row?.expected??0):'—'};
 });
 return <><h2>TỔNG QUAN HÔM NAY</h2><div className="grid kpis">{cards.map(x=><div className="kpi" key={x[0]}><strong>{x[1]}</strong><span>{x[0]}</span></div>)}</div><section className="card section-gap"><h2>Tổng hợp theo khoa</h2>{!current&&<div role="status">{balanceError?'Chưa xác nhận được số đồ đang mượn.':'Đang đối chiếu đồ đang mượn…'} {balanceError&&<button className="btn secondary" onClick={()=>setAttempt(n=>n+1)}>Thử lại</button>}</div>}<div className="table-wrap"><table><thead><tr><th>Mã khoa</th><th>Khoa</th><th>Bệnh nhân đang điều trị</th><th>Đồ đang ở bệnh nhân</th></tr></thead><tbody>{byDept.map((x:AnyRow)=><tr key={x.id}><td>{x.code}</td><td>{x.name}</td><td>{x.patients}</td><td>{x.expected}</td></tr>)}</tbody></table></div></section></>}

function Issue({data,save}:{data:AnyRow,save:Function}){
 const [search,setSearch]=useState('');const [selected,setSelected]=useState<AnyRow|null>(null);const [image,setImage]=useState<File|null>(null);const [lines,setLines]=useState<Line[]>([{itemId:'',quantity:1}]);
 const active=data.patients.filter((p:AnyRow)=>p.status==='ACTIVE');
 const found=search.trim()?active.filter((p:AnyRow)=>(p.medical_code+' '+p.full_name+' '+p.departments?.name).toLowerCase().includes(search.toLowerCase())).slice(0,20):[];
 const oldBorrowed=selected?borrowedFor(data,selected.id):[];
 const applyPackage=(id:string)=>{const rows=data.packageItems.filter((x:AnyRow)=>x.package_id===id&&x.active).map((x:AnyRow)=>({itemId:x.item_id,quantity:Number(x.quantity)}));if(rows.length)setLines(rows)};
 const choose=(p:AnyRow)=>{setSelected(p);setSearch('');setLines([{itemId:'',quantity:1}])};
 async function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault();const form=e.currentTarget;const f=new FormData(form);const submitter=(e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement|null;
  const common={patientId:selected?.id,episode:selected?.episode,medicalCode:f.get('medicalCode'),fullName:f.get('fullName'),gender:f.get('gender'),departmentId:f.get('departmentId'),departmentName:data.departments.find((x:AnyRow)=>x.id===f.get('departmentId'))?.name,admissionDate:f.get('admissionDate'),patientNote:f.get('patientNote')};
  if(submitter?.value==='updatePatient'){
   if(!selected)throw new Error('Hãy tìm và chọn bệnh nhân cần sửa.');
   await save('updatePatient',common);setSelected({...selected,medical_code:f.get('medicalCode'),full_name:f.get('fullName'),gender:f.get('gender'),department_id:f.get('departmentId'),admission_date:f.get('admissionDate'),departments:{name:data.departments.find((x:AnyRow)=>x.id===f.get('departmentId'))?.name}});return;
  }
  await save('saveIssue',async()=>{const imageUrl=await uploadFile(image);return {...common,issueDate:f.get('issueDate'),issuer:f.get('issuer'),receiver:f.get('receiver'),packageName:f.get('packageName'),note:f.get('note'),imageUrl,items:lines}});
  setLines([{itemId:'',quantity:1}]);setSelected(null);setSearch('');setImage(null);form.reset();
 }
 return <section className="card"><h2>TIẾP NHẬN BỆNH NHÂN + CẤP PHÁT ĐỒ</h2><label>Tìm bệnh nhân đang điều trị để cấp thêm hoặc sửa thông tin nhập viện<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Chỉ hiện kết quả sau khi gõ mã KCB, họ tên hoặc khoa"/></label>{found.length>0&&<div className="search-results">{found.map((p:AnyRow)=><div className="search-item" key={p.id} onClick={()=>choose(p)}>{p.medical_code} - {p.full_name} - {p.departments?.name}</div>)}</div>}{selected&&<div className="selected-patient"><strong>Đã chọn: {selected.medical_code} - {selected.full_name}</strong><span>Có thể sửa thông tin nhập viện hoặc cấp thêm vào phiếu cũ.</span></div>}<form className="section-gap" onSubmit={submit}><div className="form-grid"><div className="field third"><label>Mã bệnh nhân/Mã KCB<input name="medicalCode" required defaultValue={selected?.medical_code} key={'m'+selected?.id}/></label></div><div className="field third"><label>Họ và tên<input name="fullName" required defaultValue={selected?.full_name} key={'n'+selected?.id}/></label></div><div className="field third"><label>Giới tính<select name="gender" defaultValue={selected?.gender||'Nam'} key={'g'+selected?.id}><option>Nam</option><option>Nữ</option><option>Trẻ em</option></select></label></div><div className="field third"><label>Khoa điều trị<select name="departmentId" required defaultValue={selected?.department_id} key={'d'+selected?.id}><option value="">-- Chọn khoa --</option>{data.departments.filter((x:AnyRow)=>x.active).map((x:AnyRow)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label></div><div className="field third"><label>Ngày vào viện<input name="admissionDate" type="date" defaultValue={selected?.admission_date||today()} key={'a'+selected?.id} required/></label></div><div className="field third"><label>Ngày cấp<input name="issueDate" type="date" defaultValue={today()} required/></label></div><div className="field third"><label>Nhân viên cấp<select name="issuer" required><option value="">-- Chọn --</option>{data.staff.filter((x:AnyRow)=>x.active).map((x:AnyRow)=><option key={x.id}>{x.full_name}</option>)}</select></label></div><div className="field third"><label>Người nhận<input name="receiver"/></label></div><div className="field third"><label>Tên gói<input name="packageName" placeholder="Túi nam, Túi nữ..."/></label></div><div className="field full"><label>Ghi chú hồ sơ bệnh nhân<textarea name="patientNote" defaultValue={selected?.note||''} key={'pn'+selected?.id}/></label></div></div>{selected&&<section className="borrowed-box"><h3>Danh mục bệnh nhân đã mượn trong phiếu cũ</h3><div className="table-wrap"><table><thead><tr><th>Mã</th><th>Mặt hàng</th><th>Số lượng đang mượn</th><th>ĐVT</th></tr></thead><tbody>{oldBorrowed.length?oldBorrowed.map((r:any)=>{const item=data.items.find((x:AnyRow)=>x.id===r.itemId);return <tr key={r.itemId}><td>{item?.code}</td><td>{item?.name}</td><td><b>{r.borrowedQty}</b></td><td>{item?.unit}</td></tr>}):<tr><td colSpan={4}>Bệnh nhân chưa có đồ đang mượn.</td></tr>}</tbody></table></div></section>}<div className="actions">{data.packages.filter((x:AnyRow)=>x.active).map((x:AnyRow)=><button type="button" className="btn secondary" key={x.id} onClick={()=>applyPackage(x.id)}>{x.name}</button>)}</div><h3>Danh sách đồ cấp phát thêm</h3><LinesEditor items={data.items.map((i:AnyRow)=>({...i,warehouse_stock:data.stock.filter((s:AnyRow)=>s.item_id===i.id)}))} lines={lines} setLines={setLines} stock/><label>Ảnh phiếu/chữ ký hai bên<input type="file" accept="image/*,application/pdf" onChange={e=>setImage(e.target.files?.[0]||null)}/></label><label>Ghi chú phiếu cấp<textarea name="note"/></label><div className="actions">{selected&&<button className="btn warning" name="intent" value="updatePatient" formNoValidate>Lưu sửa thông tin nhập viện</button>}<button className="btn success" name="intent" value="saveIssue">{selected?'Cấp thêm vào phiếu cũ':'Lưu tiếp nhận và cấp phát'}</button></div></form></section>
}

function Collection({data,save}:{data:AnyRow,save:Function}){
 const [mode,setMode]=useState<'detail'|'list'>('detail');
 const [search,setSearch]=useState('');
 const [patient,setPatient]=useState<AnyRow|null>(null);
 const [image,setImage]=useState<File|null>(null);
 const [rows,setRows]=useState<any[]>([]);
 const [lossReport,setLossReport]=useState<AnyRow|null>(null);
 const [listSearch,setListSearch]=useState('');
 const [quickDate,setQuickDate]=useState(today());
 const [quickCollector,setQuickCollector]=useState('');
 const [listDept,setListDept]=useState('');
 const [quickDischargedAt,setQuickDischargedAt]=useState<Record<string,number>>({});
 const [quickBusy,setQuickBusy]=useState('');
 const [quickError,setQuickError]=useState('');
 const active=data.patients.filter((p:AnyRow)=>{const optimisticDischargeAt=quickDischargedAt[p.id];return p.status==='ACTIVE'&&(!optimisticDischargeAt||!p.updated_at||new Date(p.updated_at).getTime()<=optimisticDischargeAt)});
 const found=search.trim()?active.filter((p:AnyRow)=>(p.medical_code+' '+p.full_name+' '+p.departments?.name).toLowerCase().includes(search.toLowerCase())).slice(0,20):[];
 const listPatients=active.filter((p:AnyRow)=>(!listDept||p.department_id===listDept)&&(!listSearch.trim()||(p.medical_code+' '+p.full_name+' '+p.departments?.name).toLowerCase().includes(listSearch.toLowerCase())));
 const patientPage=useTablePage(listPatients,listSearch+"/"+listDept);
 const choose=(p:AnyRow)=>{setPatient(p);setRows(borrowedFor(data,p.id));setSearch('');setLossReport(null)};
 const openDetail=(p:AnyRow)=>{choose(p);setMode('detail');window.setTimeout(()=>document.getElementById('collection-detail')?.scrollIntoView({behavior:'smooth',block:'start'}),0)};
 async function quickDischarge(p:AnyRow){
  if(!quickCollector){setQuickError('Hãy chọn nhân viên thu gom đồ vải trước khi ra viện.');return}
  if(!quickDate){setQuickError('Hãy chọn ngày ra viện.');return}
  setQuickBusy(p.id);setQuickError('');
  try{
   const items=borrowedFor(data,p.id).map((x:any)=>({...x,returnedQty:Number(x.borrowedQty)}));
   await save('collectDischarge',{patientId:p.id,episode:p.episode,collectionRevision:p.collection_revision,medicalCode:p.medical_code,fullName:p.full_name,departmentName:p.departments?.name,date:quickDate,collector:quickCollector,deliverer:'',discharged:true,reason:'Đủ đồ',resolution:'Đã thu hồi đủ đồ',note:'Ra viện nhanh theo danh sách',imageUrl:'',items});
   setQuickDischargedAt(prev=>({...prev,[p.id]:Date.now()}));
  }catch(error:any){setQuickError(error?.message||'Không thể cập nhật ra viện.')}finally{setQuickBusy('')}
 }
 async function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!patient)throw new Error('Chưa chọn bệnh nhân');
  const form=e.currentTarget;const f=new FormData(form);
  const result=await save('collectDischarge',async()=>{const imageUrl=await uploadFile(image);return {patientId:patient.id,episode:patient.episode,collectionRevision:patient.collection_revision,medicalCode:patient.medical_code,fullName:patient.full_name,departmentName:patient.departments?.name,date:f.get('date'),collector:f.get('collector'),deliverer:f.get('deliverer'),discharged:f.get('discharged')==='on',reason:f.get('reason'),resolution:f.get('resolution'),note:f.get('note'),imageUrl,items:rows}});
  if(result?.lossCount>0)setLossReport({...result,items:rows.filter((x:any)=>Number(x.borrowedQty)-Number(x.returnedQty)>0).map((x:any)=>({...x,missingQty:Number(x.borrowedQty)-Number(x.returnedQty),item:data.items.find((i:AnyRow)=>i.id===x.itemId)}))});else setLossReport(null);
  setPatient(null);setRows([]);setImage(null);form.reset();
 }
 return <><section className="card"><div className="topbar"><h2>THU GOM – BỆNH NHÂN RA VIỆN</h2><div className="actions" style={{marginTop:0}}><button type="button" className={'btn '+(mode==='detail'?'primary':'secondary')} onClick={()=>setMode('detail')}>Thu gom chi tiết</button><button type="button" className={'btn '+(mode==='list'?'primary':'secondary')} onClick={()=>setMode('list')}>Ra viện theo danh sách</button></div></div>{mode==='list'?<div className="section-gap"><div className="form-grid"><div className="field third"><label>Ngày ra viện<input type="date" value={quickDate} onChange={e=>setQuickDate(e.target.value)}/></label></div><div className="field third"><label>Nhân viên thu gom đồ vải<select value={quickCollector} onChange={e=>setQuickCollector(e.target.value)}><option value="">-- Chọn nhân viên --</option>{data.staff.filter((x:AnyRow)=>x.active).map((x:AnyRow)=><option key={x.id} value={x.full_name}>{x.full_name}</option>)}</select></label></div><div className="field third"><label>Khoa<select value={listDept} onChange={e=>setListDept(e.target.value)}><option value="">Tất cả khoa</option>{data.departments.filter((x:AnyRow)=>x.active).map((x:AnyRow)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label></div><div className="field full"><label>Tìm trong danh sách bệnh nhân đang điều trị<input value={listSearch} onChange={e=>setListSearch(e.target.value)} placeholder="Gõ mã KCB, họ tên hoặc khoa"/></label></div></div>{quickError&&<div className="alert error">{quickError}</div>}<div className="grid kpis section-gap"><div className="kpi"><strong>{active.length}</strong><span>Tổng bệnh nhân đang điều trị</span></div><div className="kpi"><strong>{listPatients.length}</strong><span>Đang hiển thị theo bộ lọc</span></div></div>{patientPage.controls}<div className="table-wrap"><table><thead><tr><th>Mã KCB</th><th>Họ tên</th><th>Khoa</th><th>Ngày vào</th><th>Thao tác</th></tr></thead><tbody>{listPatients.length?patientPage.rows.map((p:AnyRow)=><tr key={p.id}><td>{p.medical_code}</td><td><b>{p.full_name}</b></td><td>{p.departments?.name}</td><td>{displayDate(p.admission_date)}</td><td><div className="actions" style={{marginTop:0}}><button type="button" className="btn success" disabled={Boolean(quickBusy)} onClick={()=>quickDischarge(p)}>{quickBusy===p.id?'Đang lưu…':'Ra viện đủ đồ'}</button><button type="button" className="btn warning" disabled={Boolean(quickBusy)} onClick={()=>openDetail(p)}>Ra viện không đủ đồ</button></div></td></tr>):<tr><td colSpan={5}>Không có bệnh nhân đang điều trị phù hợp.</td></tr>}</tbody></table></div><div className="muted section-gap">“Ra viện đủ đồ” xác nhận nhanh và kết thúc điều trị. “Ra viện không đủ đồ” bắt buộc chuyển sang biểu mẫu chi tiết để nhập số lượng trả và thiếu/mất.</div></div>:<div id="collection-detail"><label>Tìm bệnh nhân<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Gõ mã KCB, họ tên hoặc khoa"/></label>{found.length>0&&<div className="search-results">{found.map((p:AnyRow)=><div className="search-item" key={p.id} onClick={()=>choose(p)}>{p.medical_code} - {p.full_name} - {p.departments?.name}</div>)}</div>}{patient&&<form className="section-gap" onSubmit={submit}><div className="alert warning">{patient.medical_code} - <b>{patient.full_name}</b> - {patient.departments?.name}</div><div className="form-grid"><div className="field third"><label>Ngày thu<input name="date" type="date" defaultValue={today()} required/></label></div><div className="field third"><label>Nhân viên thu<select name="collector" required><option value="">-- Chọn --</option>{data.staff.filter((x:AnyRow)=>x.active).map((x:AnyRow)=><option key={x.id}>{x.full_name}</option>)}</select></label></div><div className="field third"><label>Người giao<input name="deliverer"/></label></div></div><div className="table-wrap"><table><thead><tr><th>Mặt hàng</th><th>Đang mượn</th><th>Đã trả</th><th>Thiếu</th></tr></thead><tbody>{rows.length?rows.map((r:any,i:number)=>{const item=data.items.find((x:AnyRow)=>x.id===r.itemId);return <tr key={r.itemId}><td>{item?.name}</td><td>{r.borrowedQty}</td><td><input type="number" min="0" max={r.borrowedQty} value={r.returnedQty} onChange={e=>setRows(rows.map((x:any,n:number)=>n===i?{...x,returnedQty:Number(e.target.value)}:x))}/></td><td>{Math.max(0,r.borrowedQty-r.returnedQty)}</td></tr>}):<tr><td colSpan={4}>Bệnh nhân không còn đồ vải đang mượn.</td></tr>}</tbody></table></div><div className="form-grid section-gap"><div className="field"><label>Lý do thiếu<input name="reason"/></label></div><div className="field"><label>Hướng xử lý<input name="resolution"/></label></div><div className="field full"><label><input style={{width:'auto'}} name="discharged" type="checkbox" defaultChecked/> Xác nhận bệnh nhân ra viện</label></div><div className="field full"><label>Ảnh phiếu thu gom/chữ ký<input type="file" accept="image/*,application/pdf" onChange={e=>setImage(e.target.files?.[0]||null)}/></label></div><div className="field full"><label>Ghi chú<textarea name="note"/></label></div></div><div className="actions"><button type="button" className="btn secondary" onClick={()=>window.print()}>🖨 In phiếu thu gom</button><button className="btn success">Lưu thu gom và cập nhật ra viện</button></div></form>}</div>}</section>{lossReport&&<section className="card section-gap"><div className="alert warning"><strong>Đã tự động ghi {lossReport.lossCount} dòng mất đồ.</strong> Biên bản thiếu đồ đã sẵn sàng để in.</div><div className="actions"><button type="button" className="btn success" onClick={()=>printMissingReport(lossReport)}>🖨 Mở/In biên bản thiếu đồ</button></div></section>}</>
}
function Warehouse({data,save}:{data:AnyRow,save:Function}){
 const [receipt,setReceipt]=useState<Line[]>([{itemId:'',quantity:1}]);const [emergency,setEmergency]=useState<Line[]>([{itemId:'',quantity:1}]);const [patientSearch,setPatientSearch]=useState('');const [emergencyPatientId,setEmergencyPatientId]=useState('');
 const active=data.patients.filter((x:AnyRow)=>x.status==='ACTIVE');const selectedPatient=active.find((x:AnyRow)=>x.id===emergencyPatientId);const patientResults=patientSearch.trim()?active.filter((x:AnyRow)=>String(x.medical_code+' '+x.full_name+' '+x.departments?.name).toLowerCase().includes(patientSearch.toLowerCase())).slice(0,20):[];
 async function submitReceipt(e:FormEvent<HTMLFormElement>){e.preventDefault();const formElement=e.currentTarget;const f=new FormData(formElement);await save('receiveStock',{date:f.get('date'),performedBy:f.get('performedBy'),note:f.get('note'),items:receipt});setReceipt([{itemId:'',quantity:1}]);formElement.reset()}
 async function submitEmergency(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!emergencyPatientId)throw new Error('Hãy gõ và chọn đúng bệnh nhân đang điều trị.');const formElement=e.currentTarget;const f=new FormData(formElement);await save('emergencyIssue',{date:f.get('date'),patientId:emergencyPatientId,performedBy:f.get('performedBy'),note:f.get('note'),items:emergency});setEmergency([{itemId:'',quantity:1}]);setEmergencyPatientId('');setPatientSearch('');formElement.reset()}
 return <><div className="grid two"><form className="card" onSubmit={submitReceipt}><h2>Nhập đồ vải/vật tư vào kho</h2><div className="form-grid"><div className="field"><label>Ngày nhập<input name="date" type="date" defaultValue={today()} required/></label></div><div className="field"><label>Người nhập<select name="performedBy" required><option value="">-- Chọn --</option>{data.staff.filter((x:AnyRow)=>x.active).map((x:AnyRow)=><option key={x.id}>{x.full_name}</option>)}</select></label></div></div><LinesEditor items={data.items} lines={receipt} setLines={setReceipt}/><label>Ghi chú/nguồn nhập<input name="note"/></label><div className="actions"><button className="btn success">Nhập toàn bộ vào kho</button></div></form><form className="card" onSubmit={submitEmergency}><h2>Cấp/đổi đồ đơn lẻ – đột xuất</h2><div className="form-grid"><div className="field"><label>Ngày cấp<input name="date" type="date" defaultValue={today()} required/></label></div><div className="field"><label>Nhân viên cấp<select name="performedBy" required><option value="">-- Chọn --</option>{data.staff.filter((x:AnyRow)=>x.active).map((x:AnyRow)=><option key={x.id}>{x.full_name}</option>)}</select></label></div><div className="field full"><label>Tìm và chọn bệnh nhân<input value={patientSearch} onChange={e=>{setPatientSearch(e.target.value);setEmergencyPatientId('')}} placeholder="Gõ mã KCB, họ tên hoặc khoa điều trị"/></label>{patientResults.length>0&&<div className="search-results">{patientResults.map((x:AnyRow)=><div className="search-item" key={x.id} onClick={()=>{setEmergencyPatientId(x.id);setPatientSearch('')}}>{x.medical_code} - {x.full_name} - {x.departments?.name}</div>)}</div>}{selectedPatient&&<div className="selected-patient"><strong>Đã chọn: {selectedPatient.medical_code} - {selectedPatient.full_name}</strong><span>{selectedPatient.departments?.name}</span></div>}<input type="hidden" name="patientId" value={emergencyPatientId}/></div></div><LinesEditor items={data.items.map((i:AnyRow)=>({...i,warehouse_stock:data.stock.filter((s:AnyRow)=>s.item_id===i.id)}))} lines={emergency} setLines={setEmergency} stock/><label>Lý do<input name="note" required/></label><div className="alert warning">Chỉ trừ tồn kho, không làm thay đổi phiếu mượn bệnh nhân.</div><div className="actions"><button className="btn warning">Cấp đồ đột xuất</button></div></form></div><section className="card section-gap"><h2>Số lượng tồn hiện tại</h2><div className="table-wrap"><table><thead><tr><th>Mã</th><th>Mặt hàng</th><th>Nhóm</th><th>Tồn</th><th>Mức cảnh báo</th><th>Trạng thái</th></tr></thead><tbody>{data.stock.map((x:AnyRow)=><tr key={x.item_id}><td>{x.catalog_items.code}</td><td>{x.catalog_items.name}</td><td>{x.catalog_items.item_type==='LINEN'?'Đồ vải':'Vật tư'}</td><td>{x.quantity} {x.catalog_items.unit}</td><td>{x.warning_level}</td><td><span className={'badge '+(Number(x.quantity)<=0?'red':Number(x.quantity)<=Number(x.warning_level)?'orange':'green')}>{Number(x.quantity)<=0?'HẾT - KHÔNG PHÁT':Number(x.quantity)<=Number(x.warning_level)?'SẮP HẾT':'ĐỦ PHÁT'}</span></td></tr>)}</tbody></table></div></section></>
}

function Inventory({data,save}:{data:AnyRow,save:Function}){
 const linens=data.items.filter((x:AnyRow)=>x.item_type==='LINEN'&&x.active);
 const [departmentId,setDepartmentId]=useState('__ALL__');
 const [itemId,setItemId]=useState('__ALL__');
 const [patientSearch,setPatientSearch]=useState('');
 const [selectedInventoryId,setSelectedInventoryId]=useState('');
 const [historyEdit,setHistoryEdit]=useState(false);
 const [historyValues,setHistoryValues]=useState<Record<string,{expected:number;actual:number;previousExpected:number;previousActual:number}>>({});
 const itemIndex=useMemo(()=>new Map<string,AnyRow>(data.items.map((r:AnyRow)=>[r.id,r])),[data.items]);
 const active=useMemo(()=>data.patients.filter((p:AnyRow)=>p.status==='ACTIVE'&&(departmentId==='__ALL__'||p.department_id===departmentId)),[data.patients,departmentId]);
 const detail=useMemo(()=>active.flatMap((p:AnyRow)=>borrowedFor(data,p.id).map((b:any)=>({patient:p,itemId:b.itemId,qty:b.borrowedQty}))).filter((x:any)=>itemIndex.get(x.itemId)?.item_type==='LINEN'),[active,data,itemIndex]);
 const expected=useMemo(()=>{
  const sums=new Map<string,number>();
  detail.forEach((x:any)=>sums.set(x.itemId,(sums.get(x.itemId)||0)+Number(x.qty)));
  return sums;
 },[detail]);
 const initial=linens.map((x:AnyRow)=>({itemId:x.id,expectedQty:expected.get(x.id)||0,actualQty:0}));
 const filteredInitial=itemId==='__ALL__'?initial:initial.filter((x:any)=>x.itemId===itemId);
 const normalizedSearch=patientSearch.trim().toLowerCase();
 const filteredDetail=useMemo(()=>{
  const lines=itemId==='__ALL__'?detail:detail.filter((x:any)=>x.itemId===itemId);
  return normalizedSearch?lines.filter((x:any)=>String(x.patient.medical_code+' '+x.patient.full_name).toLowerCase().includes(normalizedSearch)):lines;
 },[itemId,detail,normalizedSearch]);
 const detailPage=useTablePage(filteredDetail,[departmentId,itemId,patientSearch].join("/"));
 const historyPage=useHistoryPage('stocktakes',data,'','',historyEdit);
 const history=historyPage.rows;
 const [actual,setActual]=useState<Record<string,number>>({});
 const [snapshot,setSnapshot]=useState<AnyRow>({});
 const [retry,setRetry]=useState(0);
 useEffect(()=>{
  if(!selectedInventoryId)return;
  const controller=new AbortController();
  setSnapshot({});
  request('/api/data?v=2&inventory='+encodeURIComponent(selectedInventoryId),{signal:controller.signal})
   .then(rows=>{if(!controller.signal.aborted)setSnapshot({id:selectedInventoryId,rows})})
   .catch(e=>{if(!controller.signal.aborted)setSnapshot({id:selectedInventoryId,error:e.message})});
  return ()=>controller.abort();
 },[selectedInventoryId,retry]);
 const header=(history||[]).find((x:AnyRow)=>x.id===selectedInventoryId);
 const pending=snapshot.id!==selectedInventoryId;
 const selectedInventory:AnyRow|undefined=header&&{...header,patient_items:pending?[]:snapshot.rows||[]};
 const snapshotPage=useTablePage(selectedInventory?.patient_items||[],selectedInventoryId);
 const valuesFor=(inventory:AnyRow)=>Object.fromEntries((inventory.inventory_items||[]).map((r:AnyRow)=>[r.id,{expected:Number(r.expected_qty),actual:Number(r.actual_qty),previousExpected:r.expected_qty,previousActual:r.actual_qty}]));
 function toggleInventory(inventory:AnyRow){if(selectedInventoryId===inventory.id){setSelectedInventoryId('');setHistoryEdit(false);return}setSelectedInventoryId(inventory.id);setHistoryValues(valuesFor(inventory));setHistoryEdit(false)}
 function resetHistory(){if(selectedInventory)setHistoryValues(valuesFor(selectedInventory));setHistoryEdit(false)}
 async function saveHistory(){
  if(!selectedInventory)return;
  const items=(selectedInventory.inventory_items||[]).flatMap((r:AnyRow)=>{
   const edited=historyValues[r.id];
   if(!edited)return [];
   const {expected:expectedQty,actual:actualQty,previousExpected,previousActual}=edited;
   if(expectedQty===Number(previousExpected)&&actualQty===Number(previousActual))return [];
   return [{id:r.id,expectedQty,actualQty,previousExpected,previousActual}];
  });
  if(items.length)await save('updateInventory',{inventoryId:selectedInventory.id,items});
  setHistoryEdit(false);
 }
 async function exportHistory(){if(!selectedInventory)return;const XLSX=await import('xlsx');const period=new Date(selectedInventory.inventory_time).toLocaleString('vi-VN');const summary=(selectedInventory.inventory_items||[]).map((r:AnyRow,i:number)=>{const item=r.catalog_items||data.items.find((x:AnyRow)=>x.id===r.item_id),v=(historyEdit&&historyValues[r.id])||{expected:Number(r.expected_qty),actual:Number(r.actual_qty),previousExpected:r.expected_qty,previousActual:r.actual_qty};return {STT:i+1,Mã:item?.code,'Mặt hàng':item?.name,'Dự kiến':v.expected,'Thực tế':v.actual,'Chênh lệch':v.actual-v.expected,ĐVT:item?.unit}});const patients=(selectedInventory.patient_items||[]).map((r:AnyRow,i:number)=>({STT:i+1,'Mã KCB':r.medicalCode,'Họ tên':r.fullName,Khoa:r.departmentName,'Mã mặt hàng':r.itemCode,'Mặt hàng':r.itemName,'Số lượng':r.quantity,ĐVT:r.unit}));const ws=XLSX.utils.aoa_to_sheet([['CHI TIẾT KIỂM KÊ'],['Thời gian',period],['Phạm vi',selectedInventory.scope==='HOSPITAL'?'TOÀN VIỆN':selectedInventory.departments?.name],[]]);XLSX.utils.sheet_add_json(ws,summary,{origin:'A5'});const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,'Chi tiết kiểm kê');XLSX.utils.book_append_sheet(wb,XLSX.utils.json_to_sheet(patients),'Đồ tại từng bệnh nhân');XLSX.writeFile(wb,`Chi_tiet_kiem_ke_${String(selectedInventory.inventory_time).slice(0,10)}.xlsx`)}
 async function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();const formElement=e.currentTarget;const f=new FormData(formElement);await save('saveInventory',{scope:departmentId==='__ALL__'?'HOSPITAL':'DEPARTMENT',departmentId:departmentId==='__ALL__'?null:departmentId,performedBy:f.get('performedBy'),note:f.get('note'),items:initial.map((x:any)=>({...x,actualQty:Number(actual[x.itemId]||0)})),patientItems:detail.map((x:any)=>{const item=data.items.find((r:AnyRow)=>r.id===x.itemId);return {patientId:x.patient.id,medicalCode:x.patient.medical_code,fullName:x.patient.full_name,departmentName:x.patient.departments?.name,itemId:x.itemId,itemCode:item?.code,itemName:item?.name,quantity:Number(x.qty),unit:item?.unit}})});setActual({})}
 async function excel(){const XLSX=await import('xlsx');const scope=departmentId==='__ALL__'?'TOÀN VIỆN':data.departments.find((x:AnyRow)=>x.id===departmentId)?.name;const summary=filteredInitial.map((r:any)=>{const item=linens.find((x:AnyRow)=>x.id===r.itemId),a=Number(actual[r.itemId]||0);return {Mã:item?.code,'Mặt hàng':item?.name,'Dự kiến đang có':r.expectedQty,'Thực tế kiểm kê':a,'Chênh lệch':a-r.expectedQty,ĐVT:item?.unit}});const patients=filteredDetail.map((x:any)=>{const item=data.items.find((r:AnyRow)=>r.id===x.itemId);return {'Mã KCB':x.patient.medical_code,'Họ tên bệnh nhân':x.patient.full_name,Khoa:x.patient.departments?.name,'Mã đồ':item?.code,'Đồ vải':item?.name,'Số lượng':x.qty,ĐVT:item?.unit}});const wb=XLSX.utils.book_new();const ws=XLSX.utils.json_to_sheet(summary);XLSX.utils.sheet_add_aoa(ws,[[`KIỂM KÊ ĐỒ HIỆN CÓ TẠI BỆNH NHÂN - ${scope}`],[`Ngày xuất: ${new Date().toLocaleString('vi-VN')}`],[]],{origin:'A1'});XLSX.utils.book_append_sheet(wb,ws,'Tổng hợp kiểm kê');XLSX.utils.book_append_sheet(wb,XLSX.utils.json_to_sheet(patients),'Chi tiết từng bệnh nhân');XLSX.writeFile(wb,`Kiem_ke_do_tai_benh_nhan_${today()}.xlsx`)}
 return <><form className="card" onSubmit={submit}><div className="topbar"><div><h2>KIỂM KÊ ĐỒ HIỆN CÓ TẠI BỆNH NHÂN</h2><span className="muted">Bảng xuất Excel giữ đúng các cột: Mã, Mặt hàng, Dự kiến, Thực tế, Chênh lệch và ĐVT.</span></div><button type="button" className="btn success" onClick={excel}>Xuất Excel</button></div><div className="alert warning">Dự kiến được tính từ toàn bộ đồ đã cấp trừ đồ đã thu của bệnh nhân đang điều trị tại thời điểm mở kiểm kê.</div><div className="form-grid"><div className="field third"><label>Phạm vi<select value={departmentId} onChange={e=>{setDepartmentId(e.target.value);setActual({})}}><option value="__ALL__">TOÀN VIỆN</option>{data.departments.filter((x:AnyRow)=>x.active).map((x:AnyRow)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label></div><div className="field third"><label>Số bệnh nhân<input value={active.length} readOnly/></label></div><div className="field third"><label>Người kiểm kê<select name="performedBy" required><option value="">-- Chọn nhân viên --</option>{data.staff.filter((x:AnyRow)=>x.active).map((x:AnyRow)=><option key={x.id}>{x.full_name}</option>)}</select></label></div><div className="field full"><label>Lọc danh mục mặt hàng<select value={itemId} onChange={e=>setItemId(e.target.value)}><option value="__ALL__">TẤT CẢ MẶT HÀNG</option>{linens.map((x:AnyRow)=><option key={x.id} value={x.id}>{x.code} - {x.name}</option>)}</select></label></div></div><div className="table-wrap"><table><thead><tr><th>Mã</th><th>Mặt hàng</th><th>Dự kiến đang có</th><th>Thực tế kiểm kê</th><th>Chênh lệch</th><th>ĐVT</th></tr></thead><tbody>{filteredInitial.map((r:any)=>{const item=linens.find((x:AnyRow)=>x.id===r.itemId),a=Number(actual[r.itemId]||0);return <tr key={r.itemId}><td>{item?.code}</td><td>{item?.name}</td><td>{r.expectedQty}</td><td><input type="number" min="0" value={a} onChange={e=>setActual({...actual,[r.itemId]:Number(e.target.value)})}/></td><td><span className={'badge '+(a-r.expectedQty<0?'red':'green')}>{a-r.expectedQty}</span></td><td>{item?.unit}</td></tr>})}</tbody></table></div><label>Ghi chú<textarea name="note"/></label><div className="actions"><button className="btn success">Lưu kiểm kê và danh sách chi tiết</button></div></form><section className="card section-gap"><h2>Chi tiết đồ đang ở từng bệnh nhân</h2><label>Tìm bệnh nhân theo tên hoặc mã KCB<input value={patientSearch} onChange={e=>setPatientSearch(e.target.value)} placeholder="Gõ tên bệnh nhân hoặc mã KCB"/></label>{detailPage.controls}<div className="table-wrap section-gap"><table><thead><tr><th>Mã KCB</th><th>Họ tên</th><th>Khoa</th><th>Đồ vải</th><th>Số lượng</th><th>ĐVT</th></tr></thead><tbody>{filteredDetail.length?detailPage.rows.map((x:any,i:number)=>{const item=itemIndex.get(x.itemId);return <tr key={i}><td>{x.patient.medical_code}</td><td>{x.patient.full_name}</td><td>{x.patient.departments?.name}</td><td>{item?.name}</td><td>{x.qty}</td><td>{item?.unit}</td></tr>}):<tr><td colSpan={6}>Không có đồ đang mượn theo bộ lọc đã chọn.</td></tr>}</tbody></table></div></section><section className="card section-gap"><h2>Lịch sử kiểm kê</h2><div className="alert warning">Bấm vào ngày kiểm kê để mở bảng chi tiết đã lưu tại thời điểm đó.</div>{historyPage.controls}<div className="table-wrap"><table><thead><tr><th>Thời gian</th><th>Khoa</th><th>Người kiểm kê</th><th>Số BN</th><th>Dự kiến</th><th>Thực tế</th><th>Chênh lệch</th></tr></thead><tbody>{history?.length?history.map((x:AnyRow)=>{const expectedQty=(x.inventory_items||[]).reduce((a:number,r:AnyRow)=>a+Number(r.expected_qty),0),actualQty=(x.inventory_items||[]).reduce((a:number,r:AnyRow)=>a+Number(r.actual_qty),0);return <tr key={x.id} className={selectedInventoryId===x.id?'selected-row':''}><td><button type="button" className="link-button" onClick={()=>toggleInventory(x)}>{new Date(x.inventory_time).toLocaleString('vi-VN')}</button></td><td>{x.scope==='HOSPITAL'?'TOÀN VIỆN':x.departments?.name}</td><td>{x.performed_by}</td><td>{x.patient_count}</td><td>{expectedQty}</td><td>{actualQty}</td><td><span className={'badge '+(actualQty-expectedQty<0?'red':'green')}>{actualQty-expectedQty}</span></td></tr>}):<tr><td colSpan={7}>{history?'Chưa có dữ liệu kiểm kê.':'—'}</td></tr>}</tbody></table></div>{selectedInventory&&<div className="history-detail">{pending?<p>Đang tải chi tiết bệnh nhân…</p>:snapshot.error&&<div className="alert error" role="alert">{snapshot.error} <button type="button" className="btn" onClick={()=>setRetry(n=>n+1)}>Tải lại</button></div>}<div className="topbar"><h3>Chi tiết kiểm kê ngày {new Date(selectedInventory.inventory_time).toLocaleString('vi-VN')}</h3><div className="actions" style={{marginTop:0}}><button type="button" className="btn success" disabled={pending||!!snapshot.error} onClick={exportHistory}>Xuất Excel</button>{!historyEdit?<button type="button" className="btn warning" onClick={()=>{setHistoryValues(valuesFor(selectedInventory));setHistoryEdit(true)}}>Sửa kiểm kê</button>:<><button type="button" className="btn secondary" onClick={resetHistory}>Hủy sửa</button><button type="button" className="btn success" onClick={saveHistory}>Lưu thay đổi</button></>}</div></div><div className="table-wrap"><table><thead><tr><th>Mã</th><th>Mặt hàng</th><th>Dự kiến</th><th>Thực tế</th><th>Chênh lệch</th><th>ĐVT</th></tr></thead><tbody>{(selectedInventory.inventory_items||[]).map((r:AnyRow)=>{const item=r.catalog_items||data.items.find((i:AnyRow)=>i.id===r.item_id),v=(historyEdit&&historyValues[r.id])||{expected:Number(r.expected_qty),actual:Number(r.actual_qty),previousExpected:r.expected_qty,previousActual:r.actual_qty};return <tr key={r.id}><td>{item?.code}</td><td>{item?.name}</td><td>{historyEdit?<input type="number" min="0" value={v.expected} onChange={e=>setHistoryValues({...historyValues,[r.id]:{...v,expected:Number(e.target.value)}})}/>:v.expected}</td><td>{historyEdit?<input type="number" min="0" value={v.actual} onChange={e=>setHistoryValues({...historyValues,[r.id]:{...v,actual:Number(e.target.value)}})}/>:v.actual}</td><td><span className={'badge '+(v.actual-v.expected<0?'red':'green')}>{v.actual-v.expected}</span></td><td>{item?.unit}</td></tr>})}</tbody></table></div><h3 className="section-gap">Danh sách đồ tại từng bệnh nhân đã lưu</h3>{snapshotPage.controls}<div className="table-wrap"><table><thead><tr><th>Mã KCB</th><th>Họ tên</th><th>Khoa</th><th>Mặt hàng</th><th>Số lượng</th><th>ĐVT</th></tr></thead><tbody>{(selectedInventory.patient_items||[]).length?snapshotPage.rows.map((r:AnyRow,i:number)=><tr key={i}><td>{r.medicalCode}</td><td>{r.fullName}</td><td>{r.departmentName}</td><td>{r.itemCode} - {r.itemName}</td><td>{r.quantity}</td><td>{r.unit}</td></tr>):<tr><td colSpan={6}>Lần kiểm kê cũ chưa có ảnh chụp chi tiết bệnh nhân.</td></tr>}</tbody></table></div></div>}</section></>
}

function Losses({data,save}:{data:AnyRow,save:Function}){
 const [patientQ,setPatientQ]=useState('');const [itemQ,setItemQ]=useState('');const [from,setFrom]=useState('');const [to,setTo]=useState('');const [open,setOpen]=useState(false);
 const invalidRange=Boolean(from&&to&&from>to);
 const rows=data.losses.filter((x:AnyRow)=>{const date=String(x.loss_date||''),patientText=String(x.patients?.medical_code+' '+x.patients?.full_name).toLowerCase(),itemText=String(x.catalog_items?.code+' '+x.catalog_items?.name).toLowerCase();return !invalidRange&&(!from||date>=from)&&(!to||date<=to)&&patientText.includes(patientQ.toLowerCase())&&itemText.includes(itemQ.toLowerCase())});
 const summaryMap=new Map<string,AnyRow>();
 rows.forEach((x:AnyRow)=>{const item=x.catalog_items||{},key=String(x.item_id||item.code||item.name),current=summaryMap.get(key)||{code:item.code||'',name:item.name||'Không xác định',unit:item.unit||'',quantity:0};current.quantity+=Number(x.quantity)||0;summaryMap.set(key,current)});
 const summaryRows=[...summaryMap.values()].sort((a:AnyRow,b:AnyRow)=>String(a.name).localeCompare(String(b.name),'vi'));
 const totalLost=summaryRows.reduce((sum:number,x:AnyRow)=>sum+Number(x.quantity),0);
 const lossPage=useTablePage(rows,[patientQ,itemQ,from,to].join("/"));
 async function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();const formElement=e.currentTarget;const f=new FormData(formElement);await save('saveLoss',{medicalCode:f.get('medicalCode'),itemId:f.get('itemId'),lossDate:f.get('lossDate'),quantity:Number(f.get('quantity')),reason:f.get('reason'),resolution:f.get('resolution'),recorder:f.get('recorder'),note:f.get('note')});formElement.reset();setOpen(false)}
 async function removeLoss(row:AnyRow){if(!window.confirm(`Hủy bản ghi mất ${row.quantity} ${row.catalog_items?.unit||''} ${row.catalog_items?.name||''} của ${row.patients?.full_name||'bệnh nhân'}?`))return;await save('deleteLoss',{lossId:row.id})}
 async function excel(){if(invalidRange){window.alert('Ngày bắt đầu không được lớn hơn ngày kết thúc.');return}if(!rows.length){window.alert('Không có dữ liệu trong khoảng đã chọn.');return}const XLSX=await import('xlsx');const period=`Từ ngày ${from?displayDate(from):'đầu kỳ'} đến ngày ${to?displayDate(to):'hiện tại'}`;const summarySheet=XLSX.utils.aoa_to_sheet([['TỔNG HỢP SỐ LƯỢNG MẤT ĐỒ'],[period],['Tổng số lượng mất',totalLost],[]]);XLSX.utils.sheet_add_json(summarySheet,summaryRows.map((x:AnyRow,i:number)=>({STT:i+1,'Mã mặt hàng':x.code,'Mặt hàng':x.name,'Tổng số lượng mất':x.quantity,'Đơn vị':x.unit})),{origin:'A5'});const detailSheet=XLSX.utils.aoa_to_sheet([['DANH SÁCH CHI TIẾT MẤT ĐỒ'],[period],[]]);XLSX.utils.sheet_add_json(detailSheet,rows.map((x:AnyRow,i:number)=>({STT:i+1,Ngày:displayDate(x.loss_date),'Mã KCB':x.patients?.medical_code,'Họ tên':x.patients?.full_name,'Mã mặt hàng':x.catalog_items?.code,'Mặt hàng':x.catalog_items?.name,'Số lượng':x.quantity,'Đơn vị':x.catalog_items?.unit,'Lý do':x.reason,'Xử lý':x.resolution})),{origin:'A4'});const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,summarySheet,'Tổng hợp mất đồ');XLSX.utils.book_append_sheet(wb,detailSheet,'Chi tiết mất đồ');XLSX.writeFile(wb,'Tong_hop_mat_do_'+(from||'dau')+'_'+(to||'nay')+'.xlsx')}
 function printList(){if(invalidRange){window.alert('Ngày bắt đầu không được lớn hơn ngày kết thúc.');return}if(!rows.length){window.alert('Không có dữ liệu trong khoảng đã chọn để in.');return}const body=rows.map((x:AnyRow,i:number)=>`<tr><td>${i+1}</td><td>${escapeHtml(displayDate(x.loss_date))}</td><td>${escapeHtml(x.patients?.medical_code)}</td><td>${escapeHtml(x.patients?.full_name)}</td><td>${escapeHtml(x.catalog_items?.name)}</td><td>${escapeHtml(x.quantity)} ${escapeHtml(x.catalog_items?.unit)}</td><td>${escapeHtml(x.reason)}</td><td>${escapeHtml(x.resolution)}</td></tr>`).join('');const summaryBody=summaryRows.map((x:AnyRow,i:number)=>`<tr><td>${i+1}</td><td>${escapeHtml(x.code)}</td><td>${escapeHtml(x.name)}</td><td>${escapeHtml(x.quantity)}</td><td>${escapeHtml(x.unit)}</td></tr>`).join('');const period=from||to?`Từ ngày ${from?displayDate(from):'đầu kỳ'} đến ngày ${to?displayDate(to):'hiện tại'}`:'Toàn bộ thời gian';const html=`<!doctype html><html><head><meta charset="utf-8"><title>Danh sách mất đồ</title><style>body{font-family:"Times New Roman",serif;margin:30px;color:#111}h1,h2,p{text-align:center;margin:4px}table{width:100%;border-collapse:collapse;margin-top:18px;font-size:13px}th,td{border:1px solid #000;padding:6px;text-align:left}th{background:#e9eef8}.meta{margin-top:12px;font-weight:bold}.sign{display:grid;grid-template-columns:1fr 1fr;text-align:center;margin-top:28px;font-weight:bold}@media print{button{display:none}}</style></head><body><h2>BỆNH VIỆN NGOẠI KHOA 115 NGHỆ AN</h2><h2>KHOA KIỂM SOÁT NHIỄM KHUẨN</h2><h1>DANH SÁCH MẤT ĐỒ</h1><p>${escapeHtml(period)}</p><div class="meta">Tổng số lượng mất: ${totalLost}</div><h2>TỔNG HỢP THEO MẶT HÀNG</h2><table><thead><tr><th>STT</th><th>Mã</th><th>Mặt hàng</th><th>Tổng mất</th><th>ĐVT</th></tr></thead><tbody>${summaryBody}</tbody></table><h2>CHI TIẾT MẤT ĐỒ</h2><table><thead><tr><th>STT</th><th>Ngày</th><th>Mã KCB</th><th>Họ tên</th><th>Mặt hàng</th><th>Số lượng</th><th>Lý do</th><th>Xử lý</th></tr></thead><tbody>${body}</tbody></table><div class="sign"><div>NGƯỜI LẬP DANH SÁCH<br><small>(Ký, ghi rõ họ tên)</small></div><div>TRƯỞNG KHOA KSNK<br><small>(Ký, ghi rõ họ tên)</small></div></div><script>window.onload=()=>window.print()<\/script></body></html>`;const w=window.open('','_blank');if(!w){window.alert('Trình duyệt đang chặn cửa sổ in.');return}w.document.write(html);w.document.close()}
 return <><section className="card"><div className="topbar"><h2>DANH SÁCH MẤT ĐỒ</h2><div><button type="button" className="btn secondary" onClick={()=>setOpen(!open)}>＋ Ghi nhận mất đồ</button> <button type="button" className="btn primary" onClick={printList}>🖨 In danh sách</button> <button type="button" className="btn success" onClick={excel}>Xuất Excel tổng hợp</button></div></div>{open&&<form className="section-gap" onSubmit={submit}><div className="form-grid"><div className="field third"><label>Ngày<input name="lossDate" type="date" defaultValue={today()} required/></label></div><div className="field third"><label>Mã KCB<input name="medicalCode"/></label></div><div className="field third"><label>Đồ vải<select name="itemId" required><option value="">-- Chọn đồ vải --</option>{data.items.filter((x:AnyRow)=>x.item_type==='LINEN'&&x.active).map((x:AnyRow)=><option key={x.id} value={x.id}>{x.code} - {x.name}</option>)}</select></label></div><div className="field third"><label>Số lượng<input name="quantity" type="number" min="1" defaultValue="1" required/></label></div><div className="field third"><label>Người ghi nhận<select name="recorder" required><option value="">-- Chọn nhân viên --</option>{data.staff.filter((x:AnyRow)=>x.active).map((x:AnyRow)=><option key={x.id}>{x.full_name}</option>)}</select></label></div><div className="field"><label>Lý do<input name="reason"/></label></div><div className="field"><label>Hướng xử lý<input name="resolution"/></label></div><div className="field full"><label>Ghi chú<textarea name="note"/></label></div></div><div className="actions"><button className="btn success">Lưu mất đồ</button></div></form>}<div className="form-grid section-gap"><div className="field"><label>Từ ngày<input type="date" value={from} max={to||undefined} onChange={e=>setFrom(e.target.value)}/></label></div><div className="field"><label>Đến ngày<input type="date" value={to} min={from||undefined} onChange={e=>setTo(e.target.value)}/></label></div><div className="field"><label>Tìm bệnh nhân<input value={patientQ} onChange={e=>setPatientQ(e.target.value)} placeholder="Gõ mã KCB hoặc họ tên bệnh nhân"/></label></div><div className="field"><label>Tìm mặt hàng<input value={itemQ} onChange={e=>setItemQ(e.target.value)} placeholder="Gõ mã hoặc tên mặt hàng"/></label></div></div>{invalidRange&&<div className="alert error">Ngày bắt đầu không được lớn hơn ngày kết thúc.</div>}<div className="alert warning">Đang hiển thị <b>{rows.length}</b> bản ghi, tổng cộng <b>{totalLost}</b> đơn vị mất theo bộ lọc. Nút In và Xuất Excel chỉ lấy các dòng này.</div><section className="section-gap"><div className="topbar"><h3>TỔNG HỢP SỐ LƯỢNG MẤT THEO MẶT HÀNG</h3><span className="badge red">Tổng mất: {totalLost}</span></div><div className="table-wrap"><table><thead><tr><th>STT</th><th>Mã</th><th>Mặt hàng</th><th>Tổng số lượng mất</th><th>ĐVT</th></tr></thead><tbody>{summaryRows.length?summaryRows.map((x:AnyRow,i:number)=><tr key={x.code+'-'+x.name}><td>{i+1}</td><td>{x.code}</td><td>{x.name}</td><td><b>{x.quantity}</b></td><td>{x.unit}</td></tr>):<tr><td colSpan={5}>Không có dữ liệu tổng hợp trong khoảng ngày đã chọn.</td></tr>}</tbody></table></div></section><section className="section-gap"><h3>CHI TIẾT MẤT ĐỒ</h3>{lossPage.controls}<div className="table-wrap"><table><thead><tr><th>Ngày</th><th>Mã KCB</th><th>Họ tên</th><th>Mặt hàng</th><th>Số lượng</th><th>Lý do</th><th>Xử lý</th><th>Thao tác</th></tr></thead><tbody>{rows.length?lossPage.rows.map((x:AnyRow)=><tr key={x.id}><td>{displayDate(x.loss_date)}</td><td>{x.patients?.medical_code}</td><td>{x.patients?.full_name}</td><td>{x.catalog_items?.name}</td><td>{x.quantity} {x.catalog_items?.unit}</td><td>{x.reason}</td><td>{x.resolution}</td><td><button type="button" className="btn danger" onClick={()=>removeLoss(x)}>Hủy/Xóa</button></td></tr>):<tr><td colSpan={8}>Không có dữ liệu trong khoảng ngày đã chọn.</td></tr>}</tbody></table></div></section></section></>
}

function printMissingReport(report:AnyRow){const rows=(report.items||[]).map((x:AnyRow,i:number)=>`<tr><td>${i+1}</td><td>${String(x.item?.name||'')}</td><td>${Number(x.missingQty)||0}</td><td>${String(x.item?.unit||'')}</td></tr>`).join('');const html=`<!doctype html><html><head><meta charset="utf-8"><title>Biên bản thiếu đồ vải</title><style>body{font-family:"Times New Roman",serif;margin:40px;font-size:17px}h1,h2,p{text-align:center;margin:3px}table{width:100%;border-collapse:collapse;margin:12px 0}th,td{border:1px solid #000;padding:5px}.sign{display:grid;grid-template-columns:repeat(3,1fr);text-align:center;font-weight:bold;margin-top:18px}.note{text-align:left}</style></head><body><h2>BỆNH VIỆN NGOẠI KHOA 115 NGHỆ AN</h2><h2>KHOA KIỂM SOÁT NHIỄM KHUẨN</h2><h1>BIÊN BẢN THIẾU ĐỒ VẢI</h1><p><i>Số phiếu thu gom: ${report.collectionNo||''}</i></p><div>Hôm nay, ngày ${report.date||''}, chúng tôi lập biên bản ghi nhận đồ vải còn thiếu khi thu gom/ra viện:</div><div>Họ tên người bệnh: <b>${report.patient?.fullName||''}</b></div><div>Mã người bệnh/Mã KCB: ${report.patient?.medicalCode||''}</div><div>Khoa điều trị: ${report.patient?.department||''}</div><table><thead><tr><th>STT</th><th>Tên đồ vải/vật tư</th><th>Số lượng thiếu</th><th>Đơn vị</th></tr></thead><tbody>${rows}</tbody></table><div>Lý do/ghi nhận: ${report.reason||'Chưa xác định.'}</div><div>Hướng xử lý: ${report.resolution||''}</div><div>Biên bản được lập để các bên xác nhận và làm căn cứ tổng hợp.</div><div class="sign"><div>ĐẠI DIỆN NGƯỜI BỆNH<br><small>(Ký, ghi rõ họ tên)</small></div><div>NHÂN VIÊN THU GOM<br><small>${report.collector||''}<br>(Ký, ghi rõ họ tên)</small></div><div>KẾ TOÁN XÁC NHẬN<br><small>(Ký, ghi rõ họ tên)</small></div></div><p style="margin-top:70px;color:#d22;font-weight:bold;font-style:italic">Tận tâm – Tận tình – Nâng tầm chất lượng</p><p style="text-align:right;font-style:italic">Phạm Văn Tú</p><script>window.onload=()=>window.print()<\/script></body></html>`;const w=window.open('','_blank');if(!w)throw new Error('Trình duyệt đang chặn cửa sổ in.');w.document.write(html);w.document.close()}

function Tracking({data:initial}:{data:AnyRow}){
 const [from,setFrom]=useState<string>(initial.period.from),[to,setTo]=useState<string>(initial.period.to),[dept,setDept]=useState(''),[patientSearch,setPatientSearch]=useState('');
 const [statusFilter,setStatusFilter]=useState<'ALL'|'ADMITTED'|'DISCHARGED'>('ALL');
 const period=usePeriod(initial,'tracking',from,to);
 const data=period.value||{patients:[],departments:initial.departments};
 const invalidRange=Boolean(from&&to&&from>to);
 const q=patientSearch.trim().toLowerCase();
 const matchesText=(p:AnyRow)=>String(p.medical_code+' '+p.full_name+' '+p.departments?.name).toLowerCase().includes(q);
 const inRange=(value:any)=>{const date=String(value||'').slice(0,10);return !invalidRange&&(!from||date>=from)&&(!to||date<=to)};
 const admittedRow=(p:AnyRow)=>inRange(p.admission_date);
 const dischargedRow=(p:AnyRow)=>Boolean(p.discharge_date)&&inRange(p.discharge_date);
 const allRows=data.patients.filter((p:AnyRow)=>(!dept||p.department_id===dept)&&(!q||matchesText(p))&&(admittedRow(p)||dischargedRow(p)));
 const rows=allRows.filter((p:AnyRow)=>statusFilter==='ALL'||(statusFilter==='ADMITTED'?admittedRow(p):dischargedRow(p)));
 const active=data.patients.filter((p:AnyRow)=>p.status==='ACTIVE'&&(!dept||p.department_id===dept)&&(!q||matchesText(p)));
 const admitted=rows.filter(admittedRow).length;
 const discharged=rows.filter(dischargedRow).length;
 const patientPage=useTablePage(rows,[from,to,dept,patientSearch,statusFilter].join("/"));
 async function exportExcel(){
  if(invalidRange){window.alert('Ngày bắt đầu không được lớn hơn ngày kết thúc.');return}
  if(!rows.length){window.alert('Không có bệnh nhân phù hợp bộ lọc để xuất Excel.');return}
  const XLSX=await import('xlsx');
  const filterLabel=statusFilter==='ADMITTED'?'Bệnh nhân nhập viện':statusFilter==='DISCHARGED'?'Bệnh nhân ra viện':'Tất cả bệnh nhân';
  const output=rows.map((p:AnyRow)=>({'Mã KCB':p.medical_code,'Họ tên':p.full_name,'Khoa':p.departments?.name||'','Ngày vào viện':p.admission_date||'','Ngày ra viện':p.discharge_date||'','Trạng thái':p.status==='ACTIVE'?'Đang điều trị':'Đã ra viện','Bộ lọc':filterLabel}));
  const ws=XLSX.utils.json_to_sheet(output);
  ws['!cols']=[{wch:18},{wch:28},{wch:28},{wch:15},{wch:15},{wch:18},{wch:24}];
  const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,'Theo dõi vào ra');
  XLSX.writeFile(wb,'theo-doi-benh-nhan-'+today()+'.xlsx');
 }
 return <><section className="card"><div className="topbar"><h2>THEO DÕI BỆNH NHÂN VÀO – RA</h2><button type="button" className="btn success" disabled={!period.value||invalidRange} onClick={exportExcel}>Xuất Excel danh sách sau lọc</button></div><div className="form-grid"><div className="field third"><label>Từ ngày<input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label></div><div className="field third"><label>Đến ngày<input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label></div><div className="field third"><label>Khoa<select value={dept} onChange={e=>setDept(e.target.value)}><option value="">Toàn viện</option>{data.departments.filter((x:AnyRow)=>x.active).map((x:AnyRow)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label></div><div className="field full"><label>Tìm bệnh nhân theo tên hoặc mã KCB<input value={patientSearch} onChange={e=>setPatientSearch(e.target.value)} placeholder="Gõ tên bệnh nhân hoặc mã số bệnh nhân"/></label></div></div><div className="actions filter-actions"><button type="button" className={'btn '+(statusFilter==='ALL'?'primary':'secondary')} onClick={()=>setStatusFilter('ALL')}>Tất cả</button><button type="button" className={'btn '+(statusFilter==='ADMITTED'?'primary':'secondary')} onClick={()=>setStatusFilter('ADMITTED')}>Lọc bệnh nhân nhập viện</button><button type="button" className={'btn '+(statusFilter==='DISCHARGED'?'primary':'secondary')} onClick={()=>setStatusFilter('DISCHARGED')}>Lọc bệnh nhân ra viện</button></div>{period.notice||<><div className="grid kpis section-gap"><div className="kpi"><strong>{active.length}</strong><span>Đang điều trị theo bộ lọc</span></div><div className="kpi"><strong>{admitted}</strong><span>Nhập viện theo bộ lọc</span></div><div className="kpi"><strong>{discharged}</strong><span>Ra viện theo bộ lọc</span></div></div><div className="muted section-gap">Đang hiển thị {rows.length} bệnh nhân · Bộ lọc: {statusFilter==='ADMITTED'?'Nhập viện':statusFilter==='DISCHARGED'?'Ra viện':'Tất cả'}</div>{patientPage.controls}<div className="table-wrap"><table><thead><tr><th>Mã KCB</th><th>Họ tên</th><th>Khoa</th><th>Ngày vào</th><th>Ngày ra</th><th>Trạng thái</th></tr></thead><tbody>{rows.length?patientPage.rows.map((x:AnyRow)=><tr key={x.id}><td>{x.medical_code}</td><td>{x.full_name}</td><td>{x.departments?.name}</td><td>{displayDate(x.admission_date)}</td><td>{x.discharge_date?displayDate(x.discharge_date):'—'}</td><td><span className={'badge '+(x.status==='ACTIVE'?'green':'gray')}>{x.status==='ACTIVE'?'Đang điều trị':'Đã ra viện'}</span></td></tr>):<tr><td colSpan={6}>Không có bệnh nhân phù hợp bộ lọc.</td></tr>}</tbody></table></div></>}</section></>
}
function Reports({data:initial}:{data:AnyRow}){
 const monthStart=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-01`};
 const localToday=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`};
 const [from,setFrom]=useState<string>(initial.period.from);const [to,setTo]=useState<string>(initial.period.to);
 const period=usePeriod(initial,'reports',from,to);
 const data=period.value||{patients:[],departments:initial.departments};
 const invalidRange=Boolean(from&&to&&from>to);
 const inRange=(value:any)=>{const date=String(value||'').slice(0,10);return !invalidRange&&(!from||date>=from)&&(!to||date<=to)};
 const setWeek=()=>{const end=new Date(),start=new Date(end);start.setDate(end.getDate()-((end.getDay()+6)%7));const ymd=(d:Date)=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;setFrom(ymd(start));setTo(ymd(end))};
 const setMonth=()=>{setFrom(monthStart());setTo(localToday())};
 const issues=(data.issues||[]).filter((x:AnyRow)=>inRange(x.issue_date));
 const emergency=data.report?.urgent??(data.transactions||[]).filter((x:AnyRow)=>x.transaction_type==='EMERGENCY_ISSUE'&&inRange(x.transaction_date));
 const summarize=(type:'LINEN'|'SUPPLY')=>{const map=new Map<string,AnyRow>();const add=(item:AnyRow,regular:number,urgent:number)=>{if(!item||item.item_type!==type)return;const key=String(item.id||item.code||item.name),old=map.get(key)||{code:item.code,name:item.name,unit:item.unit,regularQty:0,emergencyQty:0,totalQty:0};old.regularQty+=regular;old.emergencyQty+=urgent;old.totalQty+=regular+urgent;map.set(key,old)};const addRegular=(line:AnyRow)=>add(line.catalog_items,Number(line.quantity)||0,0);
 if(data.report)data.report.regular.forEach(addRegular);
 else issues.forEach((slip:AnyRow)=>(slip.issue_items||[]).forEach(addRegular));
 emergency.forEach((line:AnyRow)=>add(line.catalog_items,0,Number(line.out_qty)||0));return [...map.values()].sort((a:AnyRow,b:AnyRow)=>String(a.name).localeCompare(String(b.name),'vi'))};
 const linenRows=summarize('LINEN'),supplyRows=summarize('SUPPLY');
 const linenTotal=linenRows.reduce((sum:number,x:AnyRow)=>sum+x.totalQty,0),supplyTotal=supplyRows.reduce((sum:number,x:AnyRow)=>sum+x.totalQty,0);
 const ledger=useHistoryPage('transactions',period.value,from,to);
 const visible=ledger.rows;
 const SummaryTable=({title,rows,total}:{title:string,rows:AnyRow[],total:number})=><section className="card section-gap"><div className="topbar"><h2>{title}</h2><span className="badge green">Tổng: {total}</span></div><div className="table-wrap"><table><thead><tr><th>Mã</th><th>Mặt hàng</th><th>Cấp theo phiếu</th><th>Cấp đột xuất</th><th>Tổng cấp trong kỳ</th><th>ĐVT</th></tr></thead><tbody>{rows.length?rows.map((x:AnyRow)=><tr key={x.code+'-'+x.name}><td>{x.code}</td><td>{x.name}</td><td>{x.regularQty}</td><td>{x.emergencyQty}</td><td><b>{x.totalQty}</b></td><td>{x.unit}</td></tr>):<tr><td colSpan={6}>Không có dữ liệu cấp phát trong khoảng ngày đã chọn.</td></tr>}</tbody><tfoot><tr><th colSpan={4}>TỔNG CỘNG</th><th>{total}</th><th></th></tr></tfoot></table></div></section>;
 return <><section className="card"><div className="topbar"><div><h2>BÁO CÁO CẤP PHÁT THEO THỜI GIAN</h2><span className="muted">Theo dõi riêng đồ vải và vật tư theo tuần, tháng hoặc khoảng ngày tùy chọn.</span></div><div className="actions" style={{marginTop:0}}><button type="button" className="btn secondary" onClick={setWeek}>Tuần này</button><button type="button" className="btn primary" onClick={setMonth}>Tháng này</button></div></div><div className="form-grid"><div className="field"><label>Từ ngày<input type="date" value={from} max={to||undefined} onChange={e=>setFrom(e.target.value)}/></label></div><div className="field"><label>Đến ngày<input type="date" value={to} min={from||undefined} onChange={e=>setTo(e.target.value)}/></label></div></div>{period.notice||<><div className="grid kpis section-gap"><div className="kpi"><strong>{data.report?.slips??issues.length}</strong><span>Phiếu cấp trong kỳ</span></div><div className="kpi"><strong>{linenTotal}</strong><span>Tổng đồ vải đã cấp</span></div><div className="kpi"><strong>{supplyTotal}</strong><span>Tổng vật tư đã cấp</span></div><div className="kpi"><strong>{emergency.reduce((sum:number,x:AnyRow)=>sum+Number(x.out_qty||0),0)}</strong><span>Tổng cấp đột xuất</span></div></div></>}</section>{!period.notice&&<><SummaryTable title="ĐỒ VẢI ĐÃ CẤP" rows={linenRows} total={linenTotal}/><SummaryTable title="VẬT TƯ ĐÃ CẤP" rows={supplyRows} total={supplyTotal}/><section className="card section-gap"><h2>Giao dịch kho trong kỳ</h2>{ledger.controls}<div className="table-wrap"><table><thead><tr><th>Ngày</th><th>Loại</th><th>Mặt hàng</th><th>Nhập</th><th>Xuất</th><th>Tồn sau</th><th>Người thực hiện</th></tr></thead><tbody>{visible?.length?visible.map((x:AnyRow)=><tr key={x.id}><td>{displayDate(x.transaction_date)}</td><td>{x.transaction_type}</td><td>{x.catalog_items?.name}</td><td>{x.in_qty}</td><td>{x.out_qty}</td><td>{x.balance_after}</td><td>{x.performed_by}</td></tr>):<tr><td colSpan={7}>{visible?'Không có giao dịch kho trong khoảng ngày đã chọn.':'—'}</td></tr>}</tbody></table></div></section></>}</>
}

function Settings({data,save}:{data:AnyRow,save:Function}){async function settings(e:FormEvent<HTMLFormElement>){e.preventDefault();const formElement=e.currentTarget;const f=new FormData(formElement);await save('saveSettings',{rows:data.settings.map((x:AnyRow)=>({key:x.key,value:f.get(x.key),description:x.description}))})}async function catalog(e:FormEvent<HTMLFormElement>){e.preventDefault();const formElement=e.currentTarget;const f=new FormData(formElement);await save('saveCatalog',{item:{code:f.get('code'),name:f.get('name'),item_type:f.get('item_type'),item_group:f.get('item_group'),unit:f.get('unit'),default_qty:Number(f.get('default_qty')),collectable:f.get('collectable')==='on',active:true,sort_order:999}});formElement.reset()}async function password(e:FormEvent<HTMLFormElement>){e.preventDefault();const formElement=e.currentTarget;const f=new FormData(formElement);await save('changePassword',{password:f.get('password')});formElement.reset()}return <div className="grid two"><form className="card" onSubmit={settings}><h2>Thông tin chung</h2>{data.settings.map((x:AnyRow)=><label key={x.key}>{x.description}<input name={x.key} defaultValue={x.value}/></label>)}<div className="actions"><button className="btn success">Lưu cài đặt</button></div></form><div className="grid"><form className="card" onSubmit={catalog}><h2>Thêm/sửa đồ vải, vật tư</h2><div className="form-grid"><div className="field"><label>Mã<input name="code" required/></label></div><div className="field"><label>Tên<input name="name" required/></label></div><div className="field"><label>Loại<select name="item_type"><option value="LINEN">Đồ vải</option><option value="SUPPLY">Vật tư</option></select></label></div><div className="field"><label>Nhóm<input name="item_group"/></label></div><div className="field"><label>Đơn vị<input name="unit" defaultValue="cái"/></label></div><div className="field"><label>Số lượng mặc định<input name="default_qty" type="number" defaultValue="1"/></label></div><div className="field full"><label><input style={{width:'auto'}} name="collectable" type="checkbox" defaultChecked/> Thu gom khi ra viện</label></div></div><div className="actions"><button className="btn success">Lưu danh mục</button></div></form><form className="card" onSubmit={password}><h2>Đổi mật khẩu quản lý</h2><label>Mật khẩu mới<input name="password" type="password" minLength={8} required/></label><div className="actions"><button className="btn warning">Đổi mật khẩu</button></div></form></div></div>}
