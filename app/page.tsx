import DashboardPage from './dashboard/page';

// Both entry points verify the session inside DashboardPage, once per visit.
export const dynamic = 'force-dynamic';
export default DashboardPage;
