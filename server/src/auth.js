import jwt from 'jsonwebtoken';
import { User } from './models.js';

const cookieName = 'hostelmania_session';

export function setSessionCookie(res, userId) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET must be set to a random value of at least 32 characters.');
  }
  const token = jwt.sign({ sub: userId }, secret, { expiresIn: '7d' });
  res.cookie(cookieName, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/'
  });
}

export function clearSessionCookie(res) {
  res.clearCookie(cookieName, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/' });
}

export async function requireUser(req, res, next) {
  try {
    const token = req.cookies[cookieName];
    if (!token) return res.status(401).json({ message: 'Please sign in to continue.' });
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(payload.sub);
    if (!user || !user.isActive) {
      clearSessionCookie(res);
      return res.status(401).json({ message: 'This account is unavailable. Please contact support.' });
    }
    req.user = user;
    return next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
      clearSessionCookie(res);
      return res.status(401).json({ message: 'Your session has expired. Please sign in again.' });
    }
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
    referralCode: user.referralCode || '',
    loyaltyPoints: user.loyaltyPoints || 0,
    isActive: user.isActive
  };
}
