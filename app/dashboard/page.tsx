import { redirect } from 'next/navigation';
import { getSession } from '@/lib/auth';
import DashboardApp from '@/components/DashboardApp';
import { compactLoans, readDashboard } from '@/lib/dashboard-data';
import { loadPages } from '@/lib/dashboard-query';

export const dynamic = 'force-dynamic';

export default async function DashboardPage(){
  const user=await getSession();
  if(!user)redirect('/login');
  const session={id:user.id,role:user.role,fullName:user.fullName};
  const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh'}).format(new Date());
  // Only prefetch after authentication. Send compact balances separately so
  // the navigation and daily totals do not have to wait for the loan details.
  async function preload(screen:'overview'|'balances',budget:number){
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),budget);
    try{
      return await readDashboard(async query=>{
        controller.signal.throwIfAborted();
        const pages=await loadPages(new URLSearchParams(query),controller.signal);
        return {session,pages};
      },screen,day);
    }catch{
      console.warn('dashboard_prefetch_deferred',screen);
      return null;
    }finally{clearTimeout(timer)}
  }
  const loans=preload('balances',3500).then(data=>data?{session,day,loans:compactLoans(data)}:null);
  const data=await preload('overview',1200);
  let overview=null;
  if(data){
    const {settings,departments,patients,losses,todayIssued,todayReturned}=data;
    overview={session,day,screen:'overview',settings,departments,patients,losses,todayIssued,todayReturned};
  }
  return <DashboardApp initialSession={session} initialOverview={overview} initialLoans={loans}/>;
}
