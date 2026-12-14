import { createClient } from '@/lib/supabase/server';

export type AppRole = 'ADMIN' | 'STAFF';

export type AppSession = {
  id: string;
  email: string;
  fullName: string;
  role: AppRole;
};

export async function getSession(): Promise<AppSession | null> {
  const supabase = await createClient();
  if(process.env.LINEN_LIVE_V1==='on' && process.env.LINEN_DELTA_V2==='on'){
    // Only use the cookie to obtain a token. Verify it remotely and also look
    // up auth.uid() under RLS. Neither response is trusted on its own.
    const {data:{session}}=await supabase.auth.getSession();
    if(!session?.access_token)return null;
    const [auth,lookup]=await Promise.all([
      supabase.auth.getUser(session.access_token),
      supabase.rpc('linen_current_profile_v2')
    ]);
    const user=auth.data.user, profile=lookup.data;
    if(auth.error||lookup.error||!user?.email||!profile?.active||profile.id!==user.id||
        !['ADMIN','STAFF'].includes(profile.role))return null;
    return {id:user.id,email:user.email,fullName:profile.full_name||user.email,role:profile.role};
  }
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user?.email) return null;

  const { data: profile } = await supabase
    .from('profiles')
    .select('full_name, role, active')
    .eq('id', user.id)
    .maybeSingle();

  if (!profile?.active) return null;

  return {
    id: user.id,
    email: user.email,
    fullName: profile.full_name || user.email,
    role: profile.role as AppRole,
  };
}

export async function requireSession(requiredRole?: AppRole | boolean) {
  const session = await getSession();

  if (!session) throw new Error('UNAUTHORIZED');
  const adminRequired = requiredRole === true || requiredRole === 'ADMIN';
  if (adminRequired && session.role !== 'ADMIN') throw new Error('FORBIDDEN');

  return session;
}
