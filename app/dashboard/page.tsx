import { redirect } from 'next/navigation';
import { getSession } from '@/lib/auth';
import DashboardApp from '@/components/DashboardApp';
import { readLive, readDelta, deltaEnabled } from '@/lib/loan-summary';
import { dashboardReader } from '@/lib/dashboard-start';

export const dynamic = 'force-dynamic';

export default async function DashboardPage(){
  const start=Date.now();
  const user=await getSession();
  if(!user)redirect('/login');
  const session={id:user.id,role:user.role,fullName:user.fullName};
  console.info('dashboard_session',{authMs:Date.now()-start});
  const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh'}).format(new Date());
  // Render the menu immediately. Stream each independent result as soon as
  // it is complete, with a single authentication for this dashboard request.
  const signal=AbortSignal.timeout(18000);
  if(deltaEnabled()){
    const delta=readDelta(session,day,{},signal).catch(()=>{
      console.warn('dashboard_prefetch_deferred','delta');
      return null;
    });
    return <DashboardApp initialSession={session} initial={{delta}}/>;
  }
  if(process.env.LINEN_LIVE_V1==='on'){
    const live=readLive(session,day,true,signal).catch(()=>{
      console.warn('dashboard_prefetch_deferred','live');
      return null;
    });
    return <DashboardApp initialSession={session} initial={{live}}/>;
  }
  const read=dashboardReader(session,day,signal);
  const preload=(screen:'overview'|'balances'|'desk')=>read(screen).catch(()=>{
    console.warn('dashboard_prefetch_deferred',screen);
    return null;
  });
  const initial={overview:preload('overview'),balances:preload('balances'),desk:preload('desk')};
  return <DashboardApp initialSession={session} initial={initial}/>;
}
