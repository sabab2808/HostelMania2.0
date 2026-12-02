import { createSupabaseAuthClient, getSupabaseAdmin } from '../supabase.js';

const accessCookie = 'hostelmania_access';
const refreshCookie = 'hostelmania_refresh';
const refreshMaxAge = 30 * 24 * 60 * 60 * 1000;

function cookieOptions(maxAge) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge,
    path: '/'
  };
}

export function profileFromRow(row) {
  return {
    id: row.id,
    username: row.username,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    phone: row.phone,
    address: row.address,
    role: row.role,
    isSuperAdmin: row.is_super_admin === true,
    referralCode: row.referral_code || '',
    referredBy: row.referred_by || null,
    referralRewardAwarded: row.referral_reward_awarded,
    loyaltyPoints: row.loyalty_points || 0,
    isActive: row.is_active
  };
}

export function setSessionCookies(res, session) {
  if (!session?.access_token || !session?.refresh_token) {
    throw new Error('Supabase Auth did not return a complete session.');
  }
  const accessMaxAge = Math.max(1, Number(session.expires_in) || 3600) * 1000;
  res.cookie(accessCookie, session.access_token, cookieOptions(accessMaxAge));
  res.cookie(refreshCookie, session.refresh_token, cookieOptions(refreshMaxAge));
}

export function clearSessionCookies(res) {
  const options = { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/' };
  res.clearCookie(accessCookie, options);
  res.clearCookie(refreshCookie, options);
}

export async function revokeSession(req, res) {
  const token = req.cookies?.[accessCookie];
  clearSessionCookies(res);
  if (!token) return;
  const { error } = await getSupabaseAdmin().auth.admin.signOut(token, 'global');
  if (error) console.error('Supabase sign-out could not revoke the remote session:', error.code || error.name);
}

export async function requireUser(req, res, next) {
  try {
    let accessToken = req.cookies?.[accessCookie];
    let authResult = accessToken
      ? await getSupabaseAdmin().auth.getUser(accessToken)
      : { data: { user: null }, error: null };
    if ((!authResult.data?.user || authResult.error) && req.cookies?.[refreshCookie]) {
      const refreshed = await createSupabaseAuthClient().auth.refreshSession({
        refresh_token: req.cookies[refreshCookie]
      });
      if (!refreshed.error && refreshed.data.session) {
        setSessionCookies(res, refreshed.data.session);
        accessToken = refreshed.data.session.access_token;
        authResult = { data: { user: refreshed.data.user }, error: null };
      }
    }

    const authUser = authResult.data?.user;
    if (authResult.error || !authUser) {
      clearSessionCookies(res);
      return res.status(401).json({ message: 'Please sign in to continue.' });
    }

    const { data: profile, error } = await getSupabaseAdmin()
      .from('users')
      .select('*')
      .eq('id', authUser.id)
      .maybeSingle();
    if (error) return next(error);
    if (!profile || !profile.is_active) {
      clearSessionCookies(res);
      return res.status(401).json({ message: 'This account is unavailable. Please contact support.' });
    }
    req.user = profileFromRow(profile);
    return next();
  } catch (error) {
    return next(error);
  }
}

export function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ message: 'Administrator access is required.' });
  return next();
}

export function requireCustomer(req, res, next) {
  if (!['student', 'customer'].includes(req.user?.role)) return res.status(403).json({ message: 'Student access is required.' });
  return next();
}

export function requireRestaurantOwner(req, res, next) {
  if (req.user?.role !== 'restaurant_owner') return res.status(403).json({ message: 'Restaurant-owner access is required.' });
  return next();
}

export function requireCourier(req, res, next) {
  if (req.user?.role !== 'courier') return res.status(403).json({ message: 'Courier access is required.' });
  return next();
}

export function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    phone: user.phone,
    address: user.address,
    role: user.role === 'customer' ? 'student' : user.role,
    isSuperAdmin: user.isSuperAdmin === true,
    referralCode: user.referralCode || '',
    loyaltyPoints: user.loyaltyPoints || 0,
    isActive: user.isActive
  };
}
