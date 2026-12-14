import { redirect } from 'next/navigation';
import { getSession } from '@/lib/auth';
import DashboardApp from '@/components/DashboardApp';
import { loadPages } from '@/lib/dashboard-query';
import { readDashboard } from '@/lib/dashboard-data';

export const dynamic = 'force-dynamic';

export default async function DashboardPage(){
  const session=await getSession();
  if(!session)redirect('/login?next=mo');
  const initialSession={fullName:session.fullName,role:session.role,id:session.id};
  const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh'}).format(new Date());
  // Render the daily totals even if the browser is still fetching the JS bundle.
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),3500);
  let initialOverview=null;
  try {
    const result=await readDashboard(async query=>{
      controller.signal.throwIfAborted();
      return {session:initialSession,pages:await loadPages(new URLSearchParams(query),controller.signal)};
    },'overview',day);
    initialOverview={...result,screen:'overview'};
  }catch{
    // A slow database should never prevent navigation. The client retries separately.
    console.warn('Overview prefetch unavailable, using independent client request');
  }finally{clearTimeout(timer)}
  return <DashboardApp initialSession={initialSession} initialOverview={initialOverview}/>;
}
