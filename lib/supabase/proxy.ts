import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { getPublicSupabaseConfig } from '@/lib/supabase/config';

export async function updateSession(request: NextRequest) {
  // Both API routes verify getUser() and the active profile itself.
  // They also own refreshed cookies. Avoid a second auth round trip.
  const path=request.nextUrl.pathname;
  if (path==='/api/data'||path==='/api/action'||path==='/login'||path==='/api/auth/login') return NextResponse.next();
  let response = NextResponse.next({ request });
  const { url, key } = getPublicSupabaseConfig();

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options),
        );
      },
    },
  });

  if(path==='/'||path==='/mo'||path==='/dashboard'){
    // Refresh expiring cookies only. Never use the cookie as proof of identity.
    // DashboardPage calls getUser() and validates the active profile before any reads.
    await supabase.auth.getSession();
    return response;
  }
  const { data } = await supabase.auth.getClaims();
  const authenticated = Boolean(data?.claims?.sub);

  const isPublic =
    path === '/login' ||
    path.startsWith('/auth/callback') ||
    path.startsWith('/api/auth/');

  if (!authenticated && !isPublic) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = '/login';
    loginUrl.searchParams.set('next', path);
    return NextResponse.redirect(loginUrl);
  }

  // A valid token may still lack an active profile. Keep login reachable.
  return response;
}
