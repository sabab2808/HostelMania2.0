import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import { randomBytes } from 'node:crypto';
import { Category, Dish, GroupOrder, MealBundle, Order, PlatformSetting, Promotion, Restaurant, Review, ReviewReport, User } from './models.js';
import { profileFromRow, publicUser, requireAdmin, requireCustomer, requireRestaurantOwner, requireUser, revokeSession, setSessionCookies } from './auth.js';
import { publishOrderUpdate, streamOrderEvents } from './orderEvents.js';
import { sendOrderEmail } from './notifications.js';
import { checkDatabaseConnection, isDatabaseReady } from './database.js';
import { createSslCommerzSession, getSslCommerzConfig, matchesSslCommerzPayment, PaymentGatewayError, validateSslCommerzPayment } from './sslcommerz.js';
import { createSupabaseAuthClient, getSupabaseAdmin } from '../supabase.js';

const app = express();
const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const validId = value => typeof value === 'string' && (
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  || mongoose.isValidObjectId(value)
);
const cleanString = value => typeof value === 'string' ? value.trim() : '';
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const studentRoles = ['student', 'customer'];
const orderTransitions = {
  pending: ['in process', 'rejected'],
  'in process': ['out for delivery', 'rejected'],
  'out for delivery': ['closed'],
  closed: [],
  rejected: []
};

function parseServiceAreas(value) {
  const areas = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  const unique = new Map();
  for (const rawArea of areas) {
    const area = cleanString(rawArea).slice(0, 80);
    if (area && !unique.has(area.toLocaleLowerCase())) unique.set(area.toLocaleLowerCase(), area);
  }
  return [...unique.values()].slice(0, 20);
}

app.disable('x-powered-by');
app.use(helmet());
app.use(cors({
  origin: process.env.CLIENT_URL || 'http://localhost:5173',
  credentials: true
}));
app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (/^\/api\/payments\/sslcommerz\/(success|fail|cancel|ipn)$/.test(req.path)) return next();
  const expectedOrigin = new URL(process.env.CLIENT_URL || 'http://localhost:5173').origin;
  if (req.get('origin') !== expectedOrigin) return res.status(403).json({ message: 'Request origin is not allowed.' });
  return next();
});
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '32kb' }));
app.use(cookieParser());

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false });
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);

app.get('/api/health', asyncRoute(async (req, res) => {
  const connected = await checkDatabaseConnection();
  return res.status(connected ? 200 : 503).json({
    status: connected ? 'ok' : 'degraded',
    backend: 'ok',
    database: connected ? 'connected' : 'disconnected'
  });
}));
app.get('/api/payments/availability', (req, res, next) => {
  try {
    getSslCommerzConfig();
    return res.json({ onlineCheckoutEnabled: true, provider: 'SSLCOMMERZ' });
  } catch (error) {
    if (error instanceof PaymentGatewayError) {
      return res.json({ onlineCheckoutEnabled: false, reason: error.message });
    }
    return next(error);
  }
});

app.use('/api', (req, res, next) => {
  const path = req.path;
  if (path === '/health' || path === '/payments/availability' || path === '/auth/logout') return next();
  const usesDatabase = /^\/(?:auth\/(?:register|login|me)|me(?:\/|$)|categories(?:\/|$)|dishes(?:\/|$)|areas$|restaurants(?:\/|$)|orders(?:\/|$)|group-orders(?:\/|$)|reviews(?:\/|$)|promotions(?:\/|$)|loyalty$|owner(?:\/|$)|admin(?:\/|$)|payments\/sslcommerz(?:\/|$))/.test(path);
  if (!usesDatabase) return next();
  if (/^\/payments\/sslcommerz\/(?:success|fail|cancel|ipn)$/.test(path) && !cleanString(req.body?.tran_id)) return next();

  const requiresAuthentication = /^\/(?:auth\/me|me(?:\/|$)|admin(?:\/|$)|owner(?:\/|$)|orders(?:\/|$)|group-orders(?:\/|$)|reviews(?:\/|$)|loyalty$)/.test(path);
  if (requiresAuthentication && !req.cookies?.hostelmania_access && !req.cookies?.hostelmania_refresh) return next();
  if (!isDatabaseReady()) {
    return res.status(503).json({ message: 'The service is temporarily unavailable while the database reconnects. Please try again shortly.' });
  }
  return next();
});

app.post('/api/promotions/validate', asyncRoute(async (req, res) => {
  const restaurantId = req.body.restaurantId;
  const code = cleanString(req.body.code).toUpperCase();
  const subtotal = Number(req.body.subtotal);
  if (!validId(restaurantId) || !/^[A-Z0-9_-]{3,24}$/.test(code) || !Number.isFinite(subtotal) || subtotal < 0) {
    return res.status(400).json({ message: 'Enter a valid promotion code and order subtotal.' });
  }
  const now = new Date();
  const promotion = await Promotion.findOne({
    restaurant: restaurantId, code, isActive: true, startsAt: { $lte: now }, endsAt: { $gt: now },
    $or: [{ maxRedemptions: null }, { $expr: { $lt: ['$redemptionCount', '$maxRedemptions'] } }]
  }).select('discountType discountValue minimumOrder');
  if (!promotion) return res.status(404).json({ message: 'That promotion is unavailable or has reached its limit.' });
  if (subtotal < promotion.minimumOrder) return res.status(400).json({ message: 'Your subtotal does not meet this promotion’s minimum order.' });
  const discount = promotion.discountType === 'percentage'
    ? Number(Math.min(subtotal, subtotal * promotion.discountValue / 100).toFixed(2))
    : Number(Math.min(subtotal, promotion.discountValue).toFixed(2));
  res.json({ code, discount, message: `Promotion applied: ৳${discount.toFixed(2)} off.` });
}));

function calculateOrderItems(items) {
  if (!Array.isArray(items) || items.length === 0) throw new PaymentGatewayError('Your cart and delivery address are required.', 400);
  const quantities = new Map();
  for (const item of items) {
    if (!item || !validId(item.dishId) || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 50) {
      throw new PaymentGatewayError('Your cart contains an invalid item or quantity.', 400);
    }
    quantities.set(item.dishId, (quantities.get(item.dishId) || 0) + item.quantity);
  }
  if ([...quantities.values()].some(quantity => quantity > 50)) {
    throw new PaymentGatewayError('A dish quantity cannot exceed 50.', 400);
  }
  return quantities;
}

async function createOrderForUser(user, body, method, groupOrderId = null) {
  if (body.fulfillmentMethod !== undefined && !['delivery', 'pickup'].includes(body.fulfillmentMethod)) {
    throw new PaymentGatewayError('Choose delivery or restaurant pickup.', 400);
  }
  const fulfillmentMethod = body.fulfillmentMethod === 'pickup' ? 'pickup' : 'delivery';
  const pickupPoint = cleanString(body.pickupPoint);
  const deliveryAddress = cleanString(body.deliveryAddress);
  const deliveryCity = cleanString(body.deliveryCity);
  const deliveryArea = cleanString(body.deliveryArea);
  if (fulfillmentMethod === 'delivery' && !deliveryAddress) throw new PaymentGatewayError('Your delivery address is required.', 400);
  if (deliveryArea.length > 80) throw new PaymentGatewayError('Choose a valid hostel or neighborhood.', 400);
  const scheduledFor = body.scheduledFor ? new Date(body.scheduledFor) : null;
  if (scheduledFor && (!Number.isFinite(scheduledFor.getTime()) || scheduledFor.getTime() < Date.now() + 60 * 60 * 1000)) {
    throw new PaymentGatewayError('Scheduled orders must be placed at least one hour ahead.', 400);
  }
  if (method === 'sslcommerz' && !deliveryCity) {
    throw new PaymentGatewayError('Enter your city or district for online payment.', 400);
  }
  const quantities = calculateOrderItems(body.items);
  const dishes = await Dish.find({ _id: { $in: [...quantities.keys()] }, isAvailable: true });
  if (dishes.length !== quantities.size) {
    throw new PaymentGatewayError('One or more dishes are no longer available. Refresh your cart and try again.', 400);
  }
  const restaurantId = dishes[0].restaurant.toString();
  if (dishes.some(dish => dish.restaurant.toString() !== restaurantId)) {
    throw new PaymentGatewayError('Please place separate orders for dishes from different restaurants.', 400);
  }
  const restaurant = await Restaurant.findOne({ _id: restaurantId, isActive: true, isPublished: { $ne: false } })
    .select('owner serviceAreas pickupPoints isAcceptingOrders verificationStatus preparationMinutes minimumOrder deliveryFee');
  if (!restaurant) throw new PaymentGatewayError('This restaurant is not currently accepting orders.', 409);
  if (!restaurant.isAcceptingOrders || (restaurant.owner && restaurant.verificationStatus !== 'approved')) {
    throw new PaymentGatewayError('This restaurant is not currently accepting orders.', 409);
  }
  if (fulfillmentMethod === 'delivery' && restaurant.serviceAreas.length && !restaurant.serviceAreas.some(area => area.toLocaleLowerCase() === deliveryArea.toLocaleLowerCase())) {
    throw new PaymentGatewayError('Choose a hostel or neighborhood this restaurant serves.', 400);
  }
  if (fulfillmentMethod === 'pickup' && !restaurant.pickupPoints.some(point => point.toLocaleLowerCase() === pickupPoint.toLocaleLowerCase())) {
    throw new PaymentGatewayError('Choose a pickup point offered by this restaurant.', 400);
  }
  const orderItems = dishes.map(dish => ({
    dish: dish.id,
    name: dish.name,
    unitPrice: dish.price,
    quantity: quantities.get(dish.id)
  }));
  const subtotal = Number(orderItems.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0).toFixed(2));
  if (subtotal < restaurant.minimumOrder) {
    throw new PaymentGatewayError(`This restaurant requires a minimum order of ৳${restaurant.minimumOrder.toFixed(2)}.`, 400);
  }
  const deliveryFee = fulfillmentMethod === 'delivery' ? restaurant.deliveryFee : 0;
  const promotionCode = cleanString(body.promotionCode).toUpperCase();
  let promotion = null;
  let promotionDiscountAmount = 0;
  if (promotionCode) {
    promotion = await Promotion.findOne({
      restaurant: restaurantId,
      code: promotionCode,
      isActive: true,
      startsAt: { $lte: new Date() },
      endsAt: { $gt: new Date() },
      $or: [{ maxRedemptions: null }, { $expr: { $lt: ['$redemptionCount', '$maxRedemptions'] } }]
    });
    if (!promotion) throw new PaymentGatewayError('That promotion is unavailable or has reached its redemption limit.', 400);
    if (subtotal < promotion.minimumOrder) throw new PaymentGatewayError('Your subtotal does not meet this promotion’s minimum order.', 400);
    promotionDiscountAmount = promotion.discountType === 'percentage'
      ? Number(Math.min(subtotal, subtotal * promotion.discountValue / 100).toFixed(2))
      : Number(Math.min(subtotal, promotion.discountValue).toFixed(2));
  }
  const redeem = body.redeemPoints === true;
  const requestedPoints = redeem ? Number(body.pointsToRedeem) : 0;
  if (!Number.isInteger(requestedPoints) || requestedPoints < 0 || (redeem && requestedPoints === 0)) {
    throw new PaymentGatewayError('Choose a valid number of loyalty points to redeem.', 400);
  }
  if (requestedPoints % 100 !== 0) {
    throw new PaymentGatewayError('Points can be redeemed in 100-point increments.', 400);
  }
  const maxRedeemable = Math.floor((subtotal * 0.5) / 50) * 100;
  if (requestedPoints > maxRedeemable) {
    throw new PaymentGatewayError('Points can cover up to 50% of your food subtotal.', 400);
  }
  const discountAmount = Number((requestedPoints * 0.5).toFixed(2));
  promotionDiscountAmount = Number(Math.min(promotionDiscountAmount, Math.max(0, subtotal + deliveryFee - discountAmount)).toFixed(2));
  const total = Number((subtotal + deliveryFee - discountAmount - promotionDiscountAmount).toFixed(2));
  if (method === 'sslcommerz' && (total < 10 || total > 500000)) {
    throw new PaymentGatewayError('Online checkout accepts totals from ৳10 to ৳500,000. Adjust your order or choose cash on delivery.', 400);
  }
  let debitedPoints = false;
  if (requestedPoints > 0) {
    const updatedUser = await User.findOneAndUpdate(
      { _id: user.id, loyaltyPoints: { $gte: requestedPoints } },
      { $inc: { loyaltyPoints: -requestedPoints } },
      { new: true }
    );
    if (!updatedUser) throw new PaymentGatewayError('Your loyalty points changed. Refresh and try again.', 409);
    user.loyaltyPoints = updatedUser.loyaltyPoints;
    debitedPoints = true;
  }
  let order;
  let promotionClaimed = false;
  try {
    if (promotion) {
      const claimedPromotion = await Promotion.findOneAndUpdate(
        {
          _id: promotion._id,
          isActive: true,
          startsAt: { $lte: new Date() },
          endsAt: { $gt: new Date() },
          $or: [{ maxRedemptions: null }, { $expr: { $lt: ['$redemptionCount', '$maxRedemptions'] } }]
        },
        { $inc: { redemptionCount: 1 } },
        { new: true }
      );
      if (!claimedPromotion) throw new PaymentGatewayError('That promotion has just reached its redemption limit.', 409);
      promotionClaimed = true;
    }
    order = await Order.create({
      user: user.id,
      restaurant: restaurantId,
      groupOrder: groupOrderId,
      items: orderItems,
      subtotal,
      total,
      deliveryFee,
      discountAmount,
      promotionDiscountAmount,
      promotionCode,
      loyaltyPointsRedeemed: requestedPoints,
      deliveryArea,
      deliveryAddress: fulfillmentMethod === 'pickup' ? `Pickup · ${pickupPoint}` : deliveryAddress,
      deliveryCity,
      fulfillmentMethod,
      pickupPoint: fulfillmentMethod === 'pickup' ? pickupPoint : '',
      scheduledFor,
      estimatedReadyAt: scheduledFor || new Date(Date.now() + restaurant.preparationMinutes * 60 * 1000),
      payment: {
        method,
        status: method === 'cod' ? 'not_required' : 'pending',
        ...(method === 'sslcommerz' ? { gatewayTranId: `HM${randomBytes(12).toString('hex')}` } : {})
      },
      statusHistory: [{ status: 'pending', note: 'Order received.' }]
    });
  } catch (error) {
    if (promotionClaimed) {
      const released = await Promotion.updateOne({ _id: promotion._id, redemptionCount: { $gt: 0 } }, { $inc: { redemptionCount: -1 } });
      if (released.matchedCount !== 1) throw new Error('Failed to restore the promotion redemption after order creation failed.');
    }
    if (debitedPoints) {
      const refund = await User.updateOne({ _id: user.id }, { $inc: { loyaltyPoints: requestedPoints } });
      if (refund.matchedCount !== 1) throw new Error('Failed to restore loyalty points after order creation failed.');
      user.loyaltyPoints += requestedPoints;
    }
    throw error;
  }
  await publishOrderUpdateToParticipants(order);
  return order;
}

async function publishOrderUpdateToParticipants(order, additionalUserIds = [], options = {}) {
  const restaurant = await Restaurant.findById(order.restaurant).select('owner').lean();
  const groupParticipants = order.groupOrder
    ? await GroupOrder.distinct('participants.user', { _id: order.groupOrder })
    : [];
  publishOrderUpdate(order.user, order, [order.courier, restaurant?.owner, ...groupParticipants, ...additionalUserIds], options);
}

async function refundRedeemedPoints(order) {
  if (!order.loyaltyPointsRedeemed || order.loyaltyPointsRefunded) return;
  const claim = await Order.updateOne(
    { _id: order._id, loyaltyPointsRefunded: false },
    { $set: { loyaltyPointsRefunded: true } }
  );
  if (!claim.modifiedCount) return;
  const refund = await User.updateOne({ _id: order.user }, { $inc: { loyaltyPoints: order.loyaltyPointsRedeemed } });
  if (refund.matchedCount !== 1) {
    await Order.updateOne({ _id: order._id }, { $set: { loyaltyPointsRefunded: false } });
    throw new Error('Could not restore loyalty points for the cancelled order.');
  }
}

async function releasePromotionRedemption(order) {
  if (!order.promotionCode || order.promotionRedemptionReleased) return;
  const claim = await Order.updateOne(
    { _id: order._id, promotionRedemptionReleased: false },
    { $set: { promotionRedemptionReleased: true } }
  );
  if (!claim.modifiedCount) return;
  const release = await Promotion.updateOne(
    { restaurant: order.restaurant, code: order.promotionCode, redemptionCount: { $gt: 0 } },
    { $inc: { redemptionCount: -1 } }
  );
  if (release.matchedCount !== 1) {
    await Order.updateOne({ _id: order._id }, { $set: { promotionRedemptionReleased: false } });
    throw new Error('Could not restore the promotion redemption for the cancelled order.');
  }
  order.promotionRedemptionReleased = true;
}

async function awardLoyaltyPoints(order) {
  if (order.loyaltyPointsAwarded) return;
  const earned = Math.floor(order.total / 100);
  const award = await Order.updateOne(
    { _id: order._id, status: 'closed', loyaltyPointsAwarded: false },
    { $set: { loyaltyPointsAwarded: true, loyaltyPointsEarned: earned } }
  );
  if (award.modifiedCount && earned > 0) {
    const credited = await User.updateOne({ _id: order.user }, { $inc: { loyaltyPoints: earned } });
    if (credited.matchedCount !== 1) {
      await Order.updateOne({ _id: order._id }, { $set: { loyaltyPointsAwarded: false, loyaltyPointsEarned: 0 } });
      throw new Error('Could not credit loyalty points for the delivered order.');
    }
  }
  order.loyaltyPointsAwarded = true;
  order.loyaltyPointsEarned = earned;
}

async function awardReferralReward(order) {
  const setting = await PlatformSetting.findOne({ key: 'referralRewardPoints' }).select('value').lean();
  const rewardPoints = Number(setting?.value || 0);
  if (!Number.isInteger(rewardPoints) || rewardPoints <= 0) return;
  const referredStudent = await User.findOneAndUpdate(
    { _id: order.user, referredBy: { $ne: null }, referralRewardAwarded: false },
    { $set: { referralRewardAwarded: true } },
    { new: true }
  ).select('referredBy');
  if (!referredStudent) return;
  const credited = await User.updateOne({ _id: referredStudent.referredBy, isActive: true }, { $inc: { loyaltyPoints: rewardPoints } });
  if (credited.matchedCount !== 1) {
    await User.updateOne({ _id: order.user }, { $set: { referralRewardAwarded: false } });
    throw new Error('Could not credit the configured student referral reward.');
  }
}

function notifyCustomerByEmail(order, subject, detail) {
  void User.findById(order.user).select('firstName email').lean()
    .then(customer => {
      if (!customer?.email) return;
      return sendOrderEmail({
        to: customer.email,
        subject,
        text: `Hi ${customer.firstName},\n\n${detail}\nOrder: ${order.id}\nTotal: ৳${Number(order.total).toFixed(2)}\n\nHostelMania`
      });
    })
    .catch(error => console.error(`Could not send order email for ${order.id}:`, error.message));
}

app.post('/api/auth/register', asyncRoute(async (req, res) => {
  const username = cleanString(req.body.username).toLowerCase();
  const firstName = cleanString(req.body.firstName);
  const lastName = cleanString(req.body.lastName);
  const email = cleanString(req.body.email).toLowerCase();
  const phone = cleanString(req.body.phone);
  const address = cleanString(req.body.address);
  const role = req.body.role === 'restaurant_owner' ? 'restaurant_owner' : 'student';
  const referralCode = cleanString(req.body.referralCode).toUpperCase();
  const password = req.body.password;
  if (!/^[a-z0-9_]{3,30}$/.test(username) || !firstName || !lastName || !email || !phone || typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ message: 'Enter all required details and use a password with at least 8 characters.' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ message: 'Enter a valid email address.' });
  let referrer = null;
  if (role === 'student' && referralCode) {
    const { data, error } = await getSupabaseAdmin()
      .from('users')
      .select('id')
      .eq('referral_code', referralCode)
      .in('role', studentRoles)
      .eq('is_active', true)
      .maybeSingle();
    if (error) throw error;
    referrer = data;
    if (!referrer) return res.status(400).json({ message: 'That student referral code is not valid.' });
  }
  const [usernameResult, emailResult] = await Promise.all([
    getSupabaseAdmin().from('users').select('id').eq('username', username).maybeSingle(),
    getSupabaseAdmin().from('users').select('id').eq('email', email).maybeSingle()
  ]);
  if (usernameResult.error) throw usernameResult.error;
  if (emailResult.error) throw emailResult.error;
  if (usernameResult.data || emailResult.data) {
    return res.status(409).json({ message: 'That username or email is already registered.' });
  }

  const referralCodeForUser = role === 'student' ? `HM${randomBytes(5).toString('hex').toUpperCase()}` : '';
  const { data: created, error: createError } = await getSupabaseAdmin().auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: {
      username,
      firstName,
      lastName,
      phone,
      address
    }
  });
  if (createError) {
    if (['email_exists', 'user_already_exists'].includes(createError.code)) {
      return res.status(409).json({ message: 'That username or email is already registered.' });
    }
    throw createError;
  }
  if (!created?.user) throw new Error('Supabase Auth did not return the created user.');

  const { error: profileUpdateError } = await getSupabaseAdmin()
    .from('users')
    .update({
      role,
      referral_code: referralCodeForUser || null,
      referred_by: referrer?.id || null
    })
    .eq('id', created.user.id);
  if (profileUpdateError) {
    const { error: deleteError } = await getSupabaseAdmin().auth.admin.deleteUser(created.user.id);
    if (deleteError) console.error('Could not roll back Supabase Auth user after profile setup failed:', deleteError.code || deleteError.name);
    throw profileUpdateError;
  }

  const { data: profile, error: profileError } = await getSupabaseAdmin()
    .from('users')
    .select('*')
    .eq('id', created.user.id)
    .maybeSingle();
  if (profileError || !profile) {
    const { error: deleteError } = await getSupabaseAdmin().auth.admin.deleteUser(created.user.id);
    if (deleteError) console.error('Could not roll back Supabase Auth user after profile lookup failed:', deleteError.code || deleteError.name);
    if (profileError) throw profileError;
    throw new Error('Supabase Auth user profile was not created by the database trigger.');
  }

  const { data: signedIn, error: signInError } = await createSupabaseAuthClient().auth.signInWithPassword({ email, password });
  if (signInError || !signedIn.session) {
    if (created.user) {
      const { error: deleteError } = await getSupabaseAdmin().auth.admin.deleteUser(created.user.id);
      if (deleteError) console.error('Could not roll back Supabase Auth user after registration failed:', deleteError.code || deleteError.name);
    }
    if (signInError) console.error('Supabase sign-in after registration failed:', signInError.code || signInError.name);
    return res.status(503).json({ message: 'Account created, but sign-in could not be completed. Please try signing in.' });
  }
  setSessionCookies(res, signedIn.session);
  return res.status(201).json({ user: publicUser(profileFromRow(profile)) });
}));

app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const identity = cleanString(req.body.identity).toLowerCase();
  const password = req.body.password;
  if (!identity || typeof password !== 'string') return res.status(400).json({ message: 'Enter your username/email and password.' });
  let email = identity;
  if (!identity.includes('@')) {
    const { data: userByUsername, error } = await getSupabaseAdmin()
      .from('users')
      .select('email')
      .eq('username', identity)
      .maybeSingle();
    if (error) throw error;
    if (!userByUsername) return res.status(401).json({ message: 'The username/email or password is incorrect.' });
    email = userByUsername.email;
  }
  const { data: signedIn, error: signInError } = await createSupabaseAuthClient().auth.signInWithPassword({ email, password });
  if (signInError || !signedIn.user || !signedIn.session) {
    return res.status(401).json({ message: 'The username/email or password is incorrect.' });
  }
  const { data: profile, error } = await getSupabaseAdmin()
    .from('users')
    .select('*')
    .eq('id', signedIn.user.id)
    .maybeSingle();
  if (error) throw error;
  if (!profile || !profile.is_active) {
    await getSupabaseAdmin().auth.admin.signOut(signedIn.session.access_token, 'global');
    return res.status(401).json({ message: 'The username/email or password is incorrect.' });
  }
  if (profile.role === 'courier') {
    await getSupabaseAdmin().auth.admin.signOut(signedIn.session.access_token, 'global');
    return res.status(403).json({ message: 'Courier access has been retired. Please contact HostelMania support.' });
  }
  setSessionCookies(res, signedIn.session);
  return res.json({ user: publicUser(profileFromRow(profile)) });
}));

app.post('/api/auth/logout', asyncRoute(async (req, res) => {
  await revokeSession(req, res);
  res.status(204).end();
}));

app.get('/api/auth/me', requireUser, (req, res) => res.json({ user: publicUser(req.user) }));

app.get('/api/categories', asyncRoute(async (req, res) => {
  res.json(await Category.find().sort({ name: 1 }).lean());
}));

app.get('/api/dishes/popular', asyncRoute(async (req, res) => {
  const restaurants = await Restaurant.find({ isActive: true, isPublished: { $ne: false } }).distinct('_id');
  const dishes = await Dish.find({ restaurant: { $in: restaurants }, isAvailable: true }).sort({ createdAt: -1 }).limit(6).populate('restaurant', 'name address image').lean();
  res.json(dishes);
}));

app.get('/api/areas', asyncRoute(async (req, res) => {
  const areas = await Restaurant.distinct('serviceAreas', { isActive: true, isPublished: { $ne: false } });
  const unique = new Map();
  for (const area of areas.map(cleanString).filter(Boolean)) {
    if (!unique.has(area.toLocaleLowerCase())) unique.set(area.toLocaleLowerCase(), area);
  }
  res.json([...unique.values()].sort((a, b) => a.localeCompare(b)));
}));

app.get('/api/restaurants', asyncRoute(async (req, res) => {
  const filter = { isActive: true, isPublished: { $ne: false } };
  if (req.query.category && validId(req.query.category)) filter.category = req.query.category;
  if (req.query.q) filter.name = { $regex: escapeRegex(cleanString(req.query.q)), $options: 'i' };
  const area = cleanString(req.query.area);
  if (area.length > 80) return res.status(400).json({ message: 'Choose a valid hostel or neighborhood.' });
  if (area) filter.serviceAreas = { $regex: `^${escapeRegex(area)}$`, $options: 'i' };
  if (req.query.pickup === 'true') filter.pickupPoints = { $exists: true, $ne: [] };
  if (req.query.accepting === 'true') filter.isAcceptingOrders = true;
  const maxPrice = Number(req.query.maxPrice);
  if (req.query.maxPrice !== undefined && (!Number.isFinite(maxPrice) || maxPrice < 0)) {
    return res.status(400).json({ message: 'Enter a valid maximum meal price.' });
  }
  if (req.query.maxPrice !== undefined) {
    const restaurantIds = await Dish.distinct('restaurant', { isAvailable: true, price: { $lte: maxPrice } });
    filter._id = { $in: restaurantIds };
  }
  const restaurants = await Restaurant.find(filter).sort({ name: 1 }).populate('category', 'name').lean();
  const summaries = await Review.aggregate([
    { $match: { restaurant: { $in: restaurants.map(restaurant => restaurant._id) } } },
    { $group: { _id: '$restaurant', average: { $avg: '$rating' }, count: { $sum: 1 } } }
  ]);
  const summaryByRestaurant = new Map(summaries.map(summary => [
    String(summary._id),
    { average: Number(summary.average.toFixed(1)), count: summary.count }
  ]));
  res.json(restaurants.map(restaurant => ({
    ...restaurant,
    reviewSummary: summaryByRestaurant.get(String(restaurant._id)) || { average: 0, count: 0 }
  })));
}));

app.get('/api/restaurants/:id', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const restaurant = await Restaurant.findOne({ _id: req.params.id, isActive: true, isPublished: { $ne: false } }).populate('category', 'name').lean();
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  res.json(restaurant);
}));

app.get('/api/restaurants/:id/dishes', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const restaurant = await Restaurant.findOne({ _id: req.params.id, isActive: true, isPublished: { $ne: false } }).select('_id').lean();
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  const dishes = await Dish.find({ restaurant: req.params.id, isAvailable: true }).sort({ name: 1 }).lean();
  res.json(dishes);
}));

app.get('/api/orders/events', requireUser, requireCustomer, streamOrderEvents);

app.post('/api/group-orders', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  if (!validId(req.body.restaurantId)) return res.status(400).json({ message: 'Choose a valid restaurant.' });
  const restaurant = await Restaurant.findOne({
    _id: req.body.restaurantId, isActive: true, isPublished: { $ne: false },
    isAcceptingOrders: true, verificationStatus: { $in: ['approved', null] }
  }).select('serviceAreas');
  if (!restaurant) return res.status(404).json({ message: 'This restaurant is not currently accepting group orders.' });
  const deliveryArea = cleanString(req.body.deliveryArea);
  if (deliveryArea.length > 80 || (restaurant.serviceAreas.length &&
      !restaurant.serviceAreas.some(area => area.toLocaleLowerCase() === deliveryArea.toLocaleLowerCase()))) {
    return res.status(400).json({ message: 'Choose a hostel or neighborhood this restaurant serves.' });
  }
  const group = await GroupOrder.create({
    owner: req.user.id,
    restaurant: restaurant.id,
    inviteCode: randomBytes(9).toString('base64url'),
    deliveryArea,
    expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
    participants: [{ user: req.user.id, items: [] }]
  });
  res.status(201).json({ inviteCode: group.inviteCode, expiresAt: group.expiresAt });
}));

app.get('/api/group-orders/:code', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const group = await GroupOrder.findOne({ inviteCode: req.params.code }).populate('restaurant', 'name address image serviceAreas');
  if (!group || group.status !== 'open' || group.expiresAt <= new Date()) {
    if (group?.status === 'open' && group.expiresAt <= new Date()) {
      group.status = 'expired';
      await group.save();
    }
    return res.status(404).json({ message: 'This group order has closed or expired.' });
  }
  res.json({
    _id: group.id,
    inviteCode: group.inviteCode,
    owner: group.owner.toString(),
    restaurant: group.restaurant,
    deliveryArea: group.deliveryArea,
    expiresAt: group.expiresAt,
    participants: group.participants.map(participant => ({
      user: participant.user.toString(),
      itemCount: participant.items.reduce((sum, item) => sum + item.quantity, 0),
      items: participant.items
    }))
  });
}));

app.post('/api/group-orders/:code/items', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const dishId = req.body.dishId;
  const quantity = Number(req.body.quantity || 1);
  if (!validId(dishId) || !Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    return res.status(400).json({ message: 'Choose a valid menu item and quantity.' });
  }
  const group = await GroupOrder.findOne({ inviteCode: req.params.code, status: 'open', expiresAt: { $gt: new Date() } });
  if (!group) return res.status(404).json({ message: 'This group order has closed or expired.' });
  const dish = await Dish.findOne({ _id: dishId, restaurant: group.restaurant, isAvailable: true });
  if (!dish) return res.status(404).json({ message: 'That menu item is no longer available for this group order.' });
  let participant = group.participants.find(item => item.user.equals(req.user.id));
  if (!participant) {
    group.participants.push({ user: req.user.id, items: [] });
    participant = group.participants[group.participants.length - 1];
  }
  const existing = participant.items.find(item => item.dish.equals(dish.id));
  if (existing) {
    if (existing.quantity + quantity > 50) return res.status(400).json({ message: 'A group member cannot add more than 50 of one dish.' });
    existing.quantity += quantity;
  } else {
    participant.items.push({ dish: dish.id, name: dish.name, unitPrice: dish.price, quantity });
  }
  await group.save();
  res.json({ participants: group.participants.length });
}));

app.post('/api/group-orders/:code/checkout', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const group = await GroupOrder.findOneAndUpdate(
    { inviteCode: req.params.code, owner: req.user.id, status: 'open', expiresAt: { $gt: new Date() } },
    { $set: { status: 'checking_out' } },
    { new: true }
  );
  if (!group) return res.status(409).json({ message: 'Only the organizer can check out an open group order.' });
  const items = new Map();
  for (const participant of group.participants) {
    for (const item of participant.items) {
      const current = items.get(String(item.dish)) || 0;
      if (current + item.quantity > 50) {
        await GroupOrder.updateOne({ _id: group.id, status: 'checking_out' }, { $set: { status: 'open' } });
        return res.status(400).json({ message: 'The combined quantity of a dish cannot exceed 50.' });
      }
      items.set(String(item.dish), current + item.quantity);
    }
  }
  if (!items.size) {
    await GroupOrder.updateOne({ _id: group.id, status: 'checking_out' }, { $set: { status: 'open' } });
    return res.status(400).json({ message: 'Add food to the group order before checkout.' });
  }
  try {
    const order = await createOrderForUser(req.user, {
      items: [...items].map(([dishId, quantity]) => ({ dishId, quantity })),
      deliveryArea: group.deliveryArea,
      deliveryAddress: cleanString(req.body.deliveryAddress),
      fulfillmentMethod: 'delivery',
      scheduledFor: req.body.scheduledFor
    }, 'cod', group.id);
    await GroupOrder.updateOne({ _id: group.id, status: 'checking_out' }, { $set: { status: 'checked_out', order: order.id } });
    notifyCustomerByEmail(order, 'Your HostelMania group order is in', 'Your group order has been received by the restaurant.');
    return res.status(201).json({ orderId: order.id });
  } catch (error) {
    await GroupOrder.updateOne({ _id: group.id, status: 'checking_out' }, { $set: { status: 'open' } });
    throw error;
  }
}));

app.get('/api/orders', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const groups = await GroupOrder.find({ 'participants.user': req.user.id }).distinct('_id');
  const orders = await Order.find({ $or: [{ user: req.user.id }, { groupOrder: { $in: groups } }] }).sort({ createdAt: -1 })
    .populate('restaurant', 'name').populate('courier', 'firstName').lean();
  const reviews = await Review.find({ user: req.user.id, order: { $in: orders.map(order => order._id) } }).lean();
  const reviewsByOrder = new Map(reviews.map(review => [String(review.order), review]));
  res.json(orders.map(order => ({ ...order, review: reviewsByOrder.get(String(order._id)) || null })));
}));

app.get('/api/me/favorites', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const user = await User.findById(req.user.id).select('favoriteRestaurants').populate({
    path: 'favoriteRestaurants',
    match: { isActive: true, isPublished: { $ne: false } },
    populate: { path: 'category', select: 'name' }
  }).lean();
  res.json(user?.favoriteRestaurants || []);
}));

app.put('/api/me/favorites/:restaurantId', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  if (!validId(req.params.restaurantId)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const restaurant = await Restaurant.findOne({ _id: req.params.restaurantId, isActive: true, isPublished: { $ne: false } }).select('_id');
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  const user = await User.findById(req.user.id).select('favoriteRestaurants');
  const alreadySaved = user.favoriteRestaurants.some(id => id.equals(restaurant.id));
  if (alreadySaved) user.favoriteRestaurants.pull(restaurant.id);
  else user.favoriteRestaurants.addToSet(restaurant.id);
  await user.save();
  res.json({ favorite: !alreadySaved });
}));

app.get('/api/me/referral', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const [invites, setting] = await Promise.all([
    User.countDocuments({ referredBy: req.user.id }),
    PlatformSetting.findOne({ key: 'referralRewardPoints' }).select('value').lean()
  ]);
  res.json({
    code: req.user.referralCode || '',
    inviteUrl: `${process.env.CLIENT_URL || 'http://localhost:5173'}/register?ref=${encodeURIComponent(req.user.referralCode || '')}`,
    invitedStudents: invites,
    rewardPoints: Number(setting?.value || 0)
  });
}));

app.get('/api/loyalty', requireUser, requireCustomer, (req, res) => {
  res.json({
    points: req.user.loyaltyPoints || 0,
    earnRate: '1 point per ৳100 spent on delivered orders',
    redemption: '100 points = ৳50 off; maximum 50% of subtotal'
  });
});

app.get('/api/restaurants/:id/reviews', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const reviews = await Review.find({ restaurant: req.params.id }).sort({ createdAt: -1 }).limit(50)
    .populate('user', 'firstName').lean();
  const [summary] = await Review.aggregate([
    { $match: { restaurant: new mongoose.Types.ObjectId(req.params.id) } },
    { $group: { _id: null, average: { $avg: '$rating' }, count: { $sum: 1 } } }
  ]);
  res.json({ reviews, average: Number((summary?.average || 0).toFixed(1)), count: summary?.count || 0 });
}));

app.get('/api/restaurants/:id/promotions', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const now = new Date();
  const promotions = await Promotion.find({
    restaurant: req.params.id, isActive: true, startsAt: { $lte: now }, endsAt: { $gt: now }
  }).select('code discountType discountValue minimumOrder endsAt').lean();
  res.json(promotions);
}));

app.get('/api/restaurants/:id/meal-bundles', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  res.json(await MealBundle.find({ restaurant: req.params.id, isAvailable: true }).select('-owner').sort({ price: 1 }).lean());
}));

app.post('/api/reviews/:id/report', requireUser, asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid review id.' });
  const reason = cleanString(req.body.reason);
  if (reason.length < 10 || reason.length > 500) return res.status(400).json({ message: 'Explain the issue in 10 to 500 characters.' });
  if (!await Review.exists({ _id: req.params.id })) return res.status(404).json({ message: 'Review not found.' });
  const report = await ReviewReport.create({ review: req.params.id, reporter: req.user.id, reason });
  res.status(201).json({ status: report.status });
}));

app.use('/api/owner', requireUser, requireRestaurantOwner);

app.get('/api/owner/events', streamOrderEvents);
app.get('/api/owner/restaurants', asyncRoute(async (req, res) => {
  const restaurants = await Restaurant.find({ owner: req.user.id }).populate('category', 'name').sort({ name: 1 }).lean();
  res.json(restaurants);
}));

app.post('/api/owner/restaurants', asyncRoute(async (req, res) => {
  const body = req.body;
  if (!cleanString(body.name) || !validId(body.category) || !cleanString(body.address)) {
    return res.status(400).json({ message: 'Restaurant name, category, and address are required.' });
  }
  const restaurant = await Restaurant.create({
    owner: req.user.id,
    category: body.category,
    name: cleanString(body.name),
    email: cleanString(body.email),
    phone: cleanString(body.phone),
    website: cleanString(body.website),
    openingHours: cleanString(body.openingHours),
    closingHours: cleanString(body.closingHours),
    openingDays: cleanString(body.openingDays),
    address: cleanString(body.address),
    serviceAreas: parseServiceAreas(body.serviceAreas),
    pickupPoints: parseServiceAreas(body.pickupPoints),
    minimumOrder: Number(body.minimumOrder || 0),
    deliveryFee: Number(body.deliveryFee || 0),
    preparationMinutes: Number(body.preparationMinutes || 30),
    verificationStatus: 'pending',
    image: cleanString(body.image),
    isActive: true,
    isPublished: false
  });
  res.status(201).json(restaurant);
}));

app.patch('/api/owner/restaurants/:id', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const body = req.body;
  if (!cleanString(body.name) || !validId(body.category) || !cleanString(body.address)) {
    return res.status(400).json({ message: 'Restaurant name, category, and address are required.' });
  }
  const serviceAreas = parseServiceAreas(body.serviceAreas);
  const existingRestaurant = await Restaurant.findOne({ _id: req.params.id, owner: req.user.id })
    .select('isPublished verificationStatus name email phone website address');
  if (!existingRestaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  if (existingRestaurant.isPublished && !serviceAreas.length) {
    return res.status(409).json({ message: 'Keep at least one service area on a published restaurant, or unpublish it first.' });
  }
  const businessDetailsChanged = ['name', 'email', 'phone', 'website', 'address'].some(field => {
    const value = cleanString(body[field]);
    return value !== cleanString(existingRestaurant[field]);
  });
  const needsReview = businessDetailsChanged && existingRestaurant.verificationStatus === 'approved';
  const restaurant = await Restaurant.findOneAndUpdate(
    { _id: req.params.id, owner: req.user.id },
    {
      category: body.category,
      name: cleanString(body.name),
      email: cleanString(body.email),
      phone: cleanString(body.phone),
      website: cleanString(body.website),
      openingHours: cleanString(body.openingHours),
      closingHours: cleanString(body.closingHours),
      openingDays: cleanString(body.openingDays),
      address: cleanString(body.address),
      serviceAreas,
      pickupPoints: parseServiceAreas(body.pickupPoints),
      minimumOrder: Number(body.minimumOrder || 0),
      deliveryFee: Number(body.deliveryFee || 0),
      preparationMinutes: Number(body.preparationMinutes || 30),
      ...(needsReview ? { verificationStatus: 'pending', isPublished: false } : {}),
      image: cleanString(body.image)
    },
    { new: true, runValidators: true }
  ).populate('category', 'name');
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  res.json(restaurant);
}));

app.patch('/api/owner/restaurants/:id/publish', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  if (typeof req.body.isPublished !== 'boolean') return res.status(400).json({ message: 'Choose whether the restaurant should be published.' });
  const restaurant = await Restaurant.findOne({ _id: req.params.id, owner: req.user.id });
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  if (req.body.isPublished) {
    if (restaurant.verificationStatus !== 'approved') {
      return res.status(409).json({ message: 'Your restaurant must be approved by an administrator before publishing.' });
    }
    if (!restaurant.serviceAreas.length) return res.status(409).json({ message: 'Add at least one hostel or neighborhood before publishing.' });
    if (!await Dish.exists({ restaurant: restaurant.id, isAvailable: true })) {
      return res.status(409).json({ message: 'Add at least one available menu item before publishing.' });
    }
  }
  restaurant.isPublished = req.body.isPublished;
  await restaurant.save();
  res.json(restaurant);
}));

app.patch('/api/owner/restaurants/:id/operations', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  if (typeof req.body.isAcceptingOrders !== 'boolean') return res.status(400).json({ message: 'Choose whether the restaurant is accepting orders.' });
  const preparationMinutes = req.body.preparationMinutes === undefined ? undefined : Number(req.body.preparationMinutes);
  if (preparationMinutes !== undefined && (!Number.isInteger(preparationMinutes) || preparationMinutes < 5 || preparationMinutes > 240)) {
    return res.status(400).json({ message: 'Preparation time must be between 5 and 240 minutes.' });
  }
  const restaurant = await Restaurant.findOne({ _id: req.params.id, owner: req.user.id });
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  restaurant.isAcceptingOrders = req.body.isAcceptingOrders;
  if (preparationMinutes !== undefined) restaurant.preparationMinutes = preparationMinutes;
  await restaurant.save();
  res.json(restaurant);
}));

app.get('/api/owner/analytics', asyncRoute(async (req, res) => {
  const restaurantIds = await Restaurant.find({ owner: req.user.id }).distinct('_id');
  const [summary] = await Order.aggregate([
    { $match: { restaurant: { $in: restaurantIds }, status: 'closed' } },
    { $group: { _id: null, orders: { $sum: 1 }, sales: { $sum: '$total' } } }
  ]);
  const popular = await Order.aggregate([
    { $match: { restaurant: { $in: restaurantIds }, status: 'closed' } },
    { $unwind: '$items' },
    { $group: { _id: '$items.name', quantity: { $sum: '$items.quantity' }, sales: { $sum: { $multiply: ['$items.unitPrice', '$items.quantity'] } } } },
    { $sort: { quantity: -1 } },
    { $limit: 5 }
  ]);
  res.json({ completedOrders: summary?.orders || 0, sales: summary?.sales || 0, popularItems: popular });
}));

app.get('/api/owner/promotions', asyncRoute(async (req, res) => {
  const restaurants = await Restaurant.find({ owner: req.user.id }).distinct('_id');
  res.json(await Promotion.find({ restaurant: { $in: restaurants } }).populate('restaurant', 'name').sort({ createdAt: -1 }).lean());
}));

app.post('/api/owner/promotions', asyncRoute(async (req, res) => {
  const body = req.body;
  const restaurant = await Restaurant.findOne({ _id: body.restaurantId, owner: req.user.id, verificationStatus: 'approved' }).select('_id');
  if (!restaurant) return res.status(404).json({ message: 'Approved restaurant not found.' });
  const code = cleanString(body.code).toUpperCase();
  const discountType = body.discountType;
  const discountValue = Number(body.discountValue);
  const startsAt = new Date(body.startsAt);
  const endsAt = new Date(body.endsAt);
  const minimumOrder = Number(body.minimumOrder || 0);
  const maxRedemptions = body.maxRedemptions ? Number(body.maxRedemptions) : null;
  if (!/^[A-Z0-9_-]{3,24}$/.test(code) || !['percentage', 'fixed'].includes(discountType) ||
      !Number.isFinite(discountValue) || discountValue <= 0 ||
      (discountType === 'percentage' && discountValue > 100) ||
      !Number.isFinite(minimumOrder) || minimumOrder < 0 ||
      !Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime()) || endsAt <= startsAt ||
      (maxRedemptions !== null && (!Number.isInteger(maxRedemptions) || maxRedemptions < 1))) {
    return res.status(400).json({ message: 'Enter a valid code, discount, date range, and optional redemption limit.' });
  }
  const promotion = await Promotion.create({
    restaurant: restaurant.id, owner: req.user.id, code, discountType, discountValue,
    minimumOrder, startsAt, endsAt, maxRedemptions
  });
  res.status(201).json(promotion);
}));

app.delete('/api/owner/promotions/:id', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid promotion id.' });
  const restaurantIds = await Restaurant.find({ owner: req.user.id }).distinct('_id');
  const promotion = await Promotion.findOneAndUpdate(
    { _id: req.params.id, restaurant: { $in: restaurantIds } },
    { $set: { isActive: false } },
    { new: true }
  );
  if (!promotion) return res.status(404).json({ message: 'Promotion not found.' });
  res.json(promotion);
}));

app.get('/api/owner/meal-bundles', asyncRoute(async (req, res) => {
  const restaurants = await Restaurant.find({ owner: req.user.id }).distinct('_id');
  res.json(await MealBundle.find({ restaurant: { $in: restaurants } }).populate('restaurant', 'name').sort({ createdAt: -1 }).lean());
}));

app.post('/api/owner/meal-bundles', asyncRoute(async (req, res) => {
  const body = req.body;
  const restaurant = await Restaurant.findOne({ _id: body.restaurantId, owner: req.user.id, verificationStatus: 'approved' }).select('_id');
  const mealsIncluded = Number(body.mealsIncluded);
  const price = Number(body.price);
  const validityDays = Number(body.validityDays);
  if (!restaurant || !cleanString(body.name) || !Number.isInteger(mealsIncluded) || mealsIncluded < 2 ||
      mealsIncluded > 90 || !Number.isFinite(price) || price <= 0 ||
      !Number.isInteger(validityDays) || validityDays < 1 || validityDays > 365) {
    return res.status(400).json({ message: 'Provide an approved restaurant, bundle name, meal count, price, and validity period.' });
  }
  res.status(201).json(await MealBundle.create({
    restaurant: restaurant.id, owner: req.user.id, name: cleanString(body.name),
    description: cleanString(body.description), mealsIncluded, price, validityDays
  }));
}));

app.get('/api/owner/restaurants/:id/dishes', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const restaurant = await Restaurant.findOne({ _id: req.params.id, owner: req.user.id }).select('_id');
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  res.json(await Dish.find({ restaurant: restaurant.id }).sort({ name: 1 }).lean());
}));

app.post('/api/owner/dishes', asyncRoute(async (req, res) => {
  const body = req.body;
  const price = Number(body.price);
  if (!validId(body.restaurantId) || !cleanString(body.name) || !Number.isFinite(price) || price < 0) {
    return res.status(400).json({ message: 'Dish name, restaurant, and a valid price are required.' });
  }
  const restaurant = await Restaurant.findOne({ _id: body.restaurantId, owner: req.user.id }).select('_id');
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  const dish = await Dish.create({
    restaurant: restaurant.id,
    name: cleanString(body.name),
    description: cleanString(body.description),
    ingredients: parseServiceAreas(body.ingredients),
    allergens: parseServiceAreas(body.allergens),
    dietaryTags: parseServiceAreas(body.dietaryTags),
    spiceLevel: body.spiceLevel || 'none',
    modifierGroups: Array.isArray(body.modifierGroups) ? body.modifierGroups : [],
    price,
    image: cleanString(body.image)
  });
  res.status(201).json(dish);
}));

app.patch('/api/owner/dishes/:id', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid dish id.' });
  const body = req.body;
  const price = Number(body.price);
  if (!cleanString(body.name) || !Number.isFinite(price) || price < 0) {
    return res.status(400).json({ message: 'Dish name and a valid price are required.' });
  }
  const restaurants = await Restaurant.find({ owner: req.user.id }).distinct('_id');
  const currentDish = await Dish.findOne({ _id: req.params.id, restaurant: { $in: restaurants } });
  if (!currentDish) return res.status(404).json({ message: 'Menu item not found.' });
  if (body.isAvailable === false && currentDish.isAvailable) {
    const [availableCount, restaurant] = await Promise.all([
      Dish.countDocuments({ restaurant: currentDish.restaurant, isAvailable: true }),
      Restaurant.findOne({ _id: currentDish.restaurant, owner: req.user.id }).select('isPublished')
    ]);
    if (restaurant?.isPublished && availableCount <= 1) {
      return res.status(409).json({ message: 'Unpublish this restaurant before pausing its last available menu item.' });
    }
  }
  currentDish.set({
    name: cleanString(body.name),
    description: cleanString(body.description),
    ingredients: parseServiceAreas(body.ingredients),
    allergens: parseServiceAreas(body.allergens),
    dietaryTags: parseServiceAreas(body.dietaryTags),
    spiceLevel: body.spiceLevel || 'none',
    modifierGroups: Array.isArray(body.modifierGroups) ? body.modifierGroups : [],
    price,
    image: cleanString(body.image),
    isAvailable: body.isAvailable !== false
  });
  await currentDish.save();
  res.json(currentDish);
}));

app.delete('/api/owner/dishes/:id', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid dish id.' });
  const restaurants = await Restaurant.find({ owner: req.user.id }).distinct('_id');
  const dish = await Dish.findOne({ _id: req.params.id, restaurant: { $in: restaurants } });
  if (!dish) return res.status(404).json({ message: 'Menu item not found.' });
  if (dish.isAvailable) {
    const [availableCount, restaurant] = await Promise.all([
      Dish.countDocuments({ restaurant: dish.restaurant, isAvailable: true }),
      Restaurant.findOne({ _id: dish.restaurant, owner: req.user.id }).select('isPublished')
    ]);
    if (restaurant?.isPublished && availableCount <= 1) {
      return res.status(409).json({ message: 'Unpublish this restaurant before pausing its last available menu item.' });
    }
  }
  dish.isAvailable = false;
  await dish.save();
  res.json(dish);
}));

app.get('/api/owner/orders', asyncRoute(async (req, res) => {
  const restaurants = await Restaurant.find({ owner: req.user.id }).distinct('_id');
  const orders = await Order.find({ restaurant: { $in: restaurants } }).sort({ createdAt: -1 })
    .populate('user', 'firstName lastName phone address').populate('restaurant', 'name').lean();
  res.json(orders);
}));

app.patch('/api/owner/orders/:id/status', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid order id.' });
  const status = req.body.status;
  if (!Object.hasOwn(orderTransitions, status)) return res.status(400).json({ message: 'Choose a valid order status.' });
  const restaurants = await Restaurant.find({ owner: req.user.id }).distinct('_id');
  const order = await Order.findOne({ _id: req.params.id, restaurant: { $in: restaurants } });
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  if (status === order.status) return res.json(order);
  if (!orderTransitions[order.status]?.includes(status)) {
    return res.status(409).json({ message: 'That order status transition is not allowed.' });
  }
  if (['out for delivery', 'closed'].includes(status) && order.payment.method === 'sslcommerz' && order.payment.status !== 'paid') {
    return res.status(409).json({ message: 'An online-payment order cannot be dispatched or delivered until the payment is verified.' });
  }
  if (status === 'rejected' && order.payment.status === 'paid') {
    return res.status(409).json({ message: 'This order has a verified payment. Resolve its refund before cancelling it.' });
  }
  const previousStatus = order.status;
  order.status = status;
  if (status === 'rejected' && order.payment.status === 'pending') order.payment.status = 'cancelled';
  if (status === 'in process') {
    const restaurant = await Restaurant.findById(order.restaurant).select('preparationMinutes');
    const suppliedEta = req.body.estimatedReadyAt ? new Date(req.body.estimatedReadyAt) : null;
    if (suppliedEta && (!Number.isFinite(suppliedEta.getTime()) || suppliedEta <= new Date())) {
      return res.status(400).json({ message: 'Choose a preparation estimate in the future.' });
    }
    order.estimatedReadyAt = suppliedEta || order.scheduledFor || new Date(Date.now() + (restaurant?.preparationMinutes || 30) * 60 * 1000);
  }
  order.statusHistory.push({ status, note: cleanString(req.body.note) });
  await order.save();
  if (status === 'closed') {
    await awardLoyaltyPoints(order);
    await awardReferralReward(order);
  }
  if (status === 'rejected') {
    await refundRedeemedPoints(order);
    await releasePromotionRedemption(order);
  }
  await publishOrderUpdateToParticipants(order);
  const detail = {
    'in process': 'The restaurant accepted your order and is preparing it.',
    'out for delivery': 'Your restaurant has sent your order out for delivery.',
    closed: 'Your order has been delivered.',
    rejected: 'The restaurant could not complete your order.'
  }[status] || 'Your order status was updated.';
  if (previousStatus !== status) notifyCustomerByEmail(order, 'Your HostelMania order status changed', detail);
  res.json(order);
}));

app.post('/api/orders', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const order = await createOrderForUser(req.user, req.body, 'cod');
  notifyCustomerByEmail(order, 'We received your HostelMania order', 'Your order has been received and the restaurant will prepare it shortly.');
  return res.status(201).json(order);
}));

app.post('/api/payments/sslcommerz', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const config = getSslCommerzConfig();
  const order = await createOrderForUser(req.user, req.body, 'sslcommerz');
  try {
    const session = await createSslCommerzSession({ order, user: req.user, config });
    return res.status(201).json({ orderId: order.id, gatewayUrl: session.gatewayUrl });
  } catch (error) {
    order.status = 'rejected';
    order.payment.status = 'failed';
    order.statusHistory.push({ status: 'rejected', note: 'Online payment checkout could not be started.' });
    await order.save();
    await refundRedeemedPoints(order);
    await releasePromotionRedemption(order);
    await publishOrderUpdateToParticipants(order);
    throw error;
  }
}));

async function verifyPaymentCallback(req, res, next, responseMode) {
  try {
    const tranId = cleanString(req.body.tran_id);
    if (!tranId) throw new PaymentGatewayError('Payment callback is missing its order reference.', 400);
    const order = await Order.findOne({ 'payment.gatewayTranId': tranId });
    if (!order) throw new PaymentGatewayError('Payment order was not found.', 404);
    if (order.payment.status !== 'paid') {
      const valId = cleanString(req.body.val_id);
      const config = getSslCommerzConfig();
      const result = await validateSslCommerzPayment(valId, config);
      if (!matchesSslCommerzPayment(result, { tranId: order.payment.gatewayTranId, amount: order.total })) {
        throw new PaymentGatewayError('The payment could not be verified.', 400);
      }
      const updated = await Order.findOneAndUpdate(
        { _id: order._id, 'payment.status': { $ne: 'paid' } },
        {
          $set: { 'payment.status': 'paid', 'payment.gatewayValId': valId, 'payment.paidAt': new Date() },
          $push: { statusHistory: { status: order.status, note: 'Payment verified by the provider.' } }
        },
        { new: true, runValidators: true }
      );
      if (updated) {
        await publishOrderUpdateToParticipants(updated);
        notifyCustomerByEmail(updated, 'Payment received for your HostelMania order', 'Your online payment was verified successfully.');
      }
    }
    if (responseMode === 'ipn') return res.status(200).send('OK');
    const clientUrl = new URL('/payment/result?status=success', process.env.CLIENT_URL || 'http://localhost:5173');
    clientUrl.searchParams.set('order', order.id);
    return res.redirect(303, clientUrl.toString());
  } catch (error) {
    if (responseMode === 'ipn') return res.status(error.status || 500).send('Payment verification failed.');
    return next(error);
  }
}

app.post('/api/payments/sslcommerz/success', (req, res, next) => verifyPaymentCallback(req, res, next, 'return'));
app.post('/api/payments/sslcommerz/ipn', (req, res, next) => verifyPaymentCallback(req, res, next, 'ipn'));

async function failPaymentCallback(req, res, next, finalStatus) {
  try {
    const tranId = cleanString(req.body.tran_id);
    if (!tranId) throw new PaymentGatewayError('Payment callback is missing its order reference.', 400);
    const order = await Order.findOne({ 'payment.gatewayTranId': tranId });
    if (!order) throw new PaymentGatewayError('Payment order was not found.', 404);
    if (order.payment.status === 'pending') {
      order.payment.status = finalStatus;
      order.status = 'rejected';
      order.statusHistory.push({ status: 'rejected', note: finalStatus === 'cancelled' ? 'Online payment was cancelled.' : 'Online payment failed.' });
      await order.save();
      await refundRedeemedPoints(order);
      await releasePromotionRedemption(order);
      await publishOrderUpdateToParticipants(order);
      notifyCustomerByEmail(order, 'Your HostelMania payment was not completed', 'The online payment did not complete and the order was cancelled.');
    }
    const clientUrl = new URL('/payment/result', process.env.CLIENT_URL || 'http://localhost:5173');
    clientUrl.searchParams.set('status', order.payment.status === 'paid' ? 'success' : finalStatus);
    clientUrl.searchParams.set('order', order.id);
    return res.redirect(303, clientUrl.toString());
  } catch (error) {
    return next(error);
  }
}
app.post('/api/payments/sslcommerz/fail', (req, res, next) => failPaymentCallback(req, res, next, 'failed'));
app.post('/api/payments/sslcommerz/cancel', (req, res, next) => failPaymentCallback(req, res, next, 'cancelled'));

app.post('/api/orders/:id/review', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid order id.' });
  const order = await Order.findOne({ _id: req.params.id, user: req.user.id });
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  if (order.status !== 'closed') return res.status(409).json({ message: 'You can review an order after it has been delivered.' });
  const rating = Number(req.body.rating);
  const comment = cleanString(req.body.comment);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5 || comment.length > 1000) {
    return res.status(400).json({ message: 'Choose a rating from 1 to 5 and keep your comment under 1,000 characters.' });
  }
  const review = await Review.create({ user: req.user.id, order: order.id, restaurant: order.restaurant, rating, comment });
  res.status(201).json(review);
}));

app.patch('/api/orders/:id/cancel', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid order id.' });
  const order = await Order.findOne({ _id: req.params.id, user: req.user.id });
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  if (order.status !== 'pending') return res.status(409).json({ message: 'Only orders that have not been dispatched can be cancelled.' });
  order.status = 'rejected';
  order.statusHistory.push({ status: 'rejected', note: 'Cancelled by customer.' });
  if (order.payment.status === 'pending') order.payment.status = 'cancelled';
  await order.save();
  await refundRedeemedPoints(order);
  await releasePromotionRedemption(order);
  await publishOrderUpdateToParticipants(order);
  notifyCustomerByEmail(order, 'Your HostelMania order was cancelled', 'Your order was cancelled and any reserved reward points were restored.');
  return res.json(order);
}));

app.use('/api/admin', requireUser, requireAdmin);

app.get('/api/admin/dashboard', asyncRoute(async (req, res) => {
  const [restaurants, dishes, users, owners, orders, completed, pendingVerification, openReports] = await Promise.all([
    Restaurant.countDocuments(), Dish.countDocuments(), User.countDocuments({ role: { $in: studentRoles } }),
    User.countDocuments({ role: 'restaurant_owner' }),
    Order.countDocuments(), Order.aggregate([{ $match: { status: 'closed' } }, { $group: { _id: null, revenue: { $sum: '$total' } } }]),
    Restaurant.countDocuments({ owner: { $ne: null }, verificationStatus: 'pending' }),
    ReviewReport.countDocuments({ status: 'open' })
  ]);
  res.json({ restaurants, dishes, customers: users, owners, orders, revenue: completed[0]?.revenue || 0, pendingVerification, openReports });
}));

app.get('/api/admin/settings/referrals', asyncRoute(async (req, res) => {
  const setting = await PlatformSetting.findOne({ key: 'referralRewardPoints' }).select('value').lean();
  res.json({ rewardPoints: Number(setting?.value || 0) });
}));

app.put('/api/admin/settings/referrals', asyncRoute(async (req, res) => {
  const rewardPoints = Number(req.body.rewardPoints);
  if (!Number.isInteger(rewardPoints) || rewardPoints < 0 || rewardPoints > 10000) {
    return res.status(400).json({ message: 'Referral reward must be a whole number from 0 to 10,000 points.' });
  }
  const setting = await PlatformSetting.findOneAndUpdate(
    { key: 'referralRewardPoints' },
    { $set: { value: rewardPoints } },
    { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
  );
  res.json({ rewardPoints: setting.value });
}));

app.get('/api/admin/users', asyncRoute(async (req, res) => {
  res.json(await User.find({ role: { $in: [...studentRoles, 'restaurant_owner'] } }).select('-passwordHash').sort({ createdAt: -1 }).lean());
}));

app.patch('/api/admin/users/:id', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid user id.' });
  const updates = {};
  if (typeof req.body.isActive === 'boolean') updates.isActive = req.body.isActive;
  for (const field of ['firstName', 'lastName', 'phone', 'address']) {
    if (typeof req.body[field] === 'string') updates[field] = cleanString(req.body[field]);
  }
  if (typeof req.body.email === 'string') {
    const email = cleanString(req.body.email).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ message: 'Enter a valid email address.' });
    updates.email = email;
  }
  if (!Object.keys(updates).length) return res.status(400).json({ message: 'Provide account details to update.' });
  const user = await User.findOneAndUpdate(
    { _id: req.params.id, role: { $in: [...studentRoles, 'restaurant_owner'] } },
    { $set: updates },
    { new: true, runValidators: true }
  );
  if (!user) return res.status(404).json({ message: 'Account not found.' });
  res.json(publicUser(user));
}));

app.delete('/api/admin/users/:id', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid user id.' });
  const user = await User.findOneAndDelete({ _id: req.params.id, role: { $in: studentRoles } });
  if (!user) return res.status(404).json({ message: 'Student account not found.' });
  res.status(204).end();
}));

app.get('/api/admin/categories', asyncRoute(async (req, res) => res.json(await Category.find().sort({ name: 1 }).lean())));
app.post('/api/admin/categories', asyncRoute(async (req, res) => {
  const name = cleanString(req.body.name);
  if (!name) return res.status(400).json({ message: 'Category name is required.' });
  res.status(201).json(await Category.create({ name }));
}));
app.patch('/api/admin/categories/:id', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid category id.' });
  const category = await Category.findByIdAndUpdate(req.params.id, { name: cleanString(req.body.name) }, { new: true, runValidators: true });
  if (!category) return res.status(404).json({ message: 'Category not found.' });
  res.json(category);
}));
app.delete('/api/admin/categories/:id', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid category id.' });
  if (await Restaurant.exists({ category: req.params.id })) return res.status(409).json({ message: 'Move or delete its restaurants before removing this category.' });
  const category = await Category.findByIdAndDelete(req.params.id);
  if (!category) return res.status(404).json({ message: 'Category not found.' });
  res.status(204).end();
}));

app.get('/api/admin/restaurants', asyncRoute(async (req, res) => res.json(await Restaurant.find().populate('category', 'name').populate('owner', 'firstName lastName email').sort({ name: 1 }).lean())));
app.patch('/api/admin/restaurants/:id/verification', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const status = req.body.status;
  if (!['approved', 'rejected', 'pending'].includes(status)) return res.status(400).json({ message: 'Choose a valid verification status.' });
  const restaurant = await Restaurant.findOneAndUpdate(
    { _id: req.params.id, owner: { $ne: null } },
    { $set: { verificationStatus: status, verificationNote: cleanString(req.body.note), ...(status === 'rejected' ? { isPublished: false } : {}) } },
    { new: true, runValidators: true }
  ).populate('owner', 'firstName lastName email');
  if (!restaurant) return res.status(404).json({ message: 'Owner-managed restaurant not found.' });
  res.json(restaurant);
}));

app.get('/api/admin/review-reports', asyncRoute(async (req, res) => {
  res.json(await ReviewReport.find().sort({ createdAt: -1 })
    .populate('review', 'rating comment restaurant')
    .populate('reporter', 'firstName lastName email')
    .lean());
}));

app.patch('/api/admin/review-reports/:id', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid report id.' });
  const status = req.body.status;
  if (!['resolved', 'dismissed'].includes(status)) return res.status(400).json({ message: 'Choose resolved or dismissed.' });
  const report = await ReviewReport.findByIdAndUpdate(
    req.params.id,
    { $set: { status, adminNote: cleanString(req.body.adminNote) } },
    { new: true, runValidators: true }
  );
  if (!report) return res.status(404).json({ message: 'Review report not found.' });
  res.json(report);
}));
app.post('/api/admin/restaurants', asyncRoute(async (req, res) => {
  const body = req.body;
  if (!cleanString(body.name) || !validId(body.category) || !cleanString(body.address)) return res.status(400).json({ message: 'Restaurant name, category, and address are required.' });
  res.status(201).json(await Restaurant.create({
    category: body.category, name: cleanString(body.name), email: cleanString(body.email),
    phone: cleanString(body.phone), website: cleanString(body.website),
    openingHours: cleanString(body.openingHours), closingHours: cleanString(body.closingHours),
    openingDays: cleanString(body.openingDays), address: cleanString(body.address),
    serviceAreas: parseServiceAreas(body.serviceAreas), pickupPoints: parseServiceAreas(body.pickupPoints),
    minimumOrder: Number(body.minimumOrder || 0), deliveryFee: Number(body.deliveryFee || 0),
    preparationMinutes: Number(body.preparationMinutes || 30), image: cleanString(body.image),
    isActive: body.isActive !== false, isPublished: body.isPublished !== false
  }));
}));
app.patch('/api/admin/restaurants/:id', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const body = req.body;
  const restaurant = await Restaurant.findByIdAndUpdate(req.params.id, {
    category: body.category, name: cleanString(body.name), email: cleanString(body.email),
    phone: cleanString(body.phone), website: cleanString(body.website),
    openingHours: cleanString(body.openingHours), closingHours: cleanString(body.closingHours),
    openingDays: cleanString(body.openingDays), address: cleanString(body.address),
    serviceAreas: parseServiceAreas(body.serviceAreas), pickupPoints: parseServiceAreas(body.pickupPoints),
    minimumOrder: Number(body.minimumOrder || 0), deliveryFee: Number(body.deliveryFee || 0),
    preparationMinutes: Number(body.preparationMinutes || 30), image: cleanString(body.image),
    ...(typeof body.isAcceptingOrders === 'boolean' ? { isAcceptingOrders: body.isAcceptingOrders } : {}),
    ...(typeof body.isActive === 'boolean' ? { isActive: body.isActive } : {}),
    ...(typeof body.isPublished === 'boolean' ? { isPublished: body.isPublished } : {})
  }, { new: true, runValidators: true }).populate('category', 'name');
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  res.json(restaurant);
}));
app.delete('/api/admin/restaurants/:id', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  if (await Dish.exists({ restaurant: req.params.id })) return res.status(409).json({ message: 'Delete this restaurant’s menu items before removing the restaurant.' });
  const restaurant = await Restaurant.findByIdAndDelete(req.params.id);
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  res.status(204).end();
}));

app.get('/api/admin/dishes', asyncRoute(async (req, res) => res.json(await Dish.find().populate('restaurant', 'name').sort({ name: 1 }).lean())));
app.post('/api/admin/dishes', asyncRoute(async (req, res) => {
  const body = req.body;
  const price = Number(body.price);
  if (!cleanString(body.name) || !validId(body.restaurant) || !Number.isFinite(price) || price < 0) return res.status(400).json({ message: 'Dish name, restaurant, and a valid price are required.' });
  res.status(201).json(await Dish.create({
    restaurant: body.restaurant, name: cleanString(body.name), description: cleanString(body.description),
    ingredients: parseServiceAreas(body.ingredients), allergens: parseServiceAreas(body.allergens),
    dietaryTags: parseServiceAreas(body.dietaryTags), spiceLevel: body.spiceLevel || 'none',
    modifierGroups: Array.isArray(body.modifierGroups) ? body.modifierGroups : [],
    price, image: cleanString(body.image)
  }));
}));
app.patch('/api/admin/dishes/:id', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid dish id.' });
  const body = req.body;
  const dish = await Dish.findByIdAndUpdate(req.params.id, {
    restaurant: body.restaurant, name: cleanString(body.name), description: cleanString(body.description),
    ingredients: parseServiceAreas(body.ingredients), allergens: parseServiceAreas(body.allergens),
    dietaryTags: parseServiceAreas(body.dietaryTags), spiceLevel: body.spiceLevel || 'none',
    modifierGroups: Array.isArray(body.modifierGroups) ? body.modifierGroups : [],
    price: Number(body.price), image: cleanString(body.image), isAvailable: body.isAvailable !== false
  }, { new: true, runValidators: true }).populate('restaurant', 'name');
  if (!dish) return res.status(404).json({ message: 'Dish not found.' });
  res.json(dish);
}));
app.delete('/api/admin/dishes/:id', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid dish id.' });
  const dish = await Dish.findByIdAndDelete(req.params.id);
  if (!dish) return res.status(404).json({ message: 'Dish not found.' });
  res.status(204).end();
}));

app.get('/api/admin/orders', asyncRoute(async (req, res) => res.json(await Order.find().sort({ createdAt: -1 }).populate('user', 'username firstName lastName email phone address').populate('restaurant', 'name').lean())));
app.patch('/api/admin/orders/:id', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid order id.' });
  const status = req.body.status;
  if (!Object.hasOwn(orderTransitions, status)) return res.status(400).json({ message: 'Choose a valid order status.' });
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  if (['out for delivery', 'closed'].includes(status) && order.payment.method === 'sslcommerz' && order.payment.status !== 'paid') {
    return res.status(409).json({ message: 'An online-payment order cannot be dispatched or delivered until the payment is verified.' });
  }
  if (status === 'rejected' && order.payment.status === 'paid') {
    return res.status(409).json({ message: 'This order has a verified payment. Resolve its refund before cancelling it.' });
  }
  const previousStatus = order.status;
  if (previousStatus !== status && !orderTransitions[previousStatus]?.includes(status)) {
    return res.status(409).json({ message: 'That order status transition is not allowed.' });
  }
  order.status = status;
  if (status === 'rejected' && order.payment.status === 'pending') order.payment.status = 'cancelled';
  if (previousStatus !== status) order.statusHistory.push({ status, note: cleanString(req.body.note) });
  await order.save();
  if (status === 'closed') {
    await awardLoyaltyPoints(order);
    await awardReferralReward(order);
  }
  if (status === 'rejected') {
    await refundRedeemedPoints(order);
    await releasePromotionRedemption(order);
  }
  await publishOrderUpdateToParticipants(order);
  if (previousStatus !== status) {
    const message = {
      'in process': 'The restaurant accepted your order and is preparing it.',
      'out for delivery': 'Your restaurant has sent your order out for delivery.',
      closed: 'Your order has been delivered.',
      rejected: 'Your order was cancelled.'
    }[status] || 'Your order status was updated.';
    notifyCustomerByEmail(order, 'Your HostelMania order status changed', message);
  }
  return res.json(order);
}));
app.delete('/api/admin/orders/:id', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid order id.' });
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  if (order.payment.method === 'sslcommerz') return res.status(409).json({ message: 'Keep online-payment orders for provider reconciliation and refund tracking.' });
  if (await Review.exists({ order: order._id })) return res.status(409).json({ message: 'This order has a customer review and cannot be deleted.' });
  await order.deleteOne();
  res.status(204).end();
}));

app.use((req, res) => res.status(404).json({ message: 'API route not found.' }));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof PaymentGatewayError) return res.status(error.status).json({ message: error.message });
  if (error.code === 11000) return res.status(409).json({ message: 'A record with that unique value already exists.' });
  if (error.name === 'VersionError') return res.status(409).json({ message: 'This order changed at the same time. Refresh and try again.' });
  if (error.name === 'ValidationError' || error.name === 'CastError') return res.status(400).json({ message: error.message });
  console.error(error);
  return res.status(500).json({ message: 'An unexpected server error occurred.' });
});

export default app;
