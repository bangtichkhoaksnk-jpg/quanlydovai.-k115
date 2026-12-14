import { redirect } from 'next/navigation';
import { getSession } from '@/lib/auth';
import DashboardApp from '@/components/DashboardApp';

export const dynamic = 'force-dynamic';

export default async function DashboardPage(){const session=await getSession();if(!session)redirect('/login');return <DashboardApp initialSession={{fullName:session.fullName,role:session.role,id:session.id}}/>}
