import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { randomBytes } from 'node:crypto';
import { profileFromRow, publicUser, requireAdmin, requireCustomer, requireRestaurantOwner, requireUser, revokeSession, setSessionCookies } from './auth.js';
import { publishOrderUpdate, streamOrderEvents } from './orderEvents.js';
import { isEmailConfigured, sendOrderEmail, sendPasswordResetEmail } from './notifications.js';
import { checkDatabaseConnection, getLastDatabaseIssue, isDatabaseReady } from './database.js';
import { pickupHandoffIssue } from './orderWorkflow.js';
import { createSslCommerzSession, getSslCommerzConfig, matchesSslCommerzPayment, PaymentGatewayError, validateSslCommerzPayment } from './sslcommerz.js';
import { createSupabaseAuthClient, getSupabaseAdmin } from '../supabase.js';

const app = express();
const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const validUuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const cleanString = value => typeof value === 'string' ? value.trim() : '';
function resolveClientOrigin() {
  if (process.env.CLIENT_URL?.trim()) return new URL(process.env.CLIENT_URL.trim()).origin;
  const deploymentHost = process.env.VERCEL_ENV === 'production'
    ? process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL
    : process.env.VERCEL_URL || process.env.VERCEL_PROJECT_PRODUCTION_URL;
  if (deploymentHost?.trim()) return new URL(`https://${deploymentHost.trim().replace(/^https?:\/\//i, '')}`).origin;
  return 'http://localhost:5173';
}
const clientOrigin = resolveClientOrigin();
function isAllowedMutationOrigin(req) {
  const origin = req.get('origin');
  if (origin === clientOrigin) return true;
  if (process.env.CLIENT_URL?.trim() || !process.env.VERCEL_URL || !origin) return false;

  try {
    const requestOrigin = new URL(origin);
    const requestHost = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
    const requestProtocol = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
    return requestOrigin.host.toLowerCase() === requestHost.toLowerCase() &&
      requestOrigin.protocol === `${requestProtocol.replace(/:$/, '')}:`;
  } catch {
    return false;
  }
}
const studentRoles = ['student', 'customer'];
const orderTransitions = {
  pending: ['in process', 'rejected'],
  'in process': ['out for delivery', 'ready for pickup', 'rejected'],
  'out for delivery': ['closed'],
  'ready for pickup': ['closed'],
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

function mapCategory(row) {
  return { ...row, _id: row.id };
}

function mapRestaurant(row, category = row.category_id) {
  const owner = row.owner
    ? {
      _id: row.owner.id,
      id: row.owner.id,
      firstName: row.owner.first_name,
      lastName: row.owner.last_name,
      email: row.owner.email
    }
    : row.owner_id;
  return {
    _id: row.id,
    id: row.id,
    owner,
    category,
    name: row.name,
    email: row.email,
    phone: row.phone,
    website: row.website,
    openingHours: row.opening_hours,
    closingHours: row.closing_hours,
    openingDays: row.opening_days,
    address: row.address,
    serviceAreas: row.service_areas || [],
    pickupPoints: row.pickup_points || [],
    minimumOrder: Number(row.minimum_order),
    deliveryFee: Number(row.delivery_fee),
    preparationMinutes: row.preparation_minutes,
    isAcceptingOrders: row.is_accepting_orders,
    verificationStatus: row.verification_status,
    verificationNote: row.verification_note,
    image: row.image,
    isActive: row.is_active,
    isPublished: row.is_published,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapDish(row, restaurant = row.restaurant_id) {
  return {
    _id: row.id,
    id: row.id,
    restaurant,
    name: row.name,
    description: row.description,
    ingredients: row.ingredients || [],
    allergens: row.allergens || [],
    dietaryTags: row.dietary_tags || [],
    spiceLevel: row.spice_level,
    modifierGroups: row.modifier_groups || [],
    price: Number(row.price),
    image: row.image,
    isAvailable: row.is_available,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapReview(row, user = row.user_id) {
  return {
    _id: row.id,
    id: row.id,
    user,
    restaurant: row.restaurant_id,
    order: row.order_id,
    rating: row.rating,
    comment: row.comment,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapPromotion(row) {
  return {
    _id: row.id,
    id: row.id,
    restaurant: row.restaurant_id,
    owner: row.owner_id,
    code: row.code,
    discountType: row.discount_type,
    discountValue: Number(row.discount_value),
    minimumOrder: Number(row.minimum_order),
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    maxRedemptions: row.max_redemptions,
    redemptionCount: row.redemption_count,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapMealBundle(row, restaurant = row.restaurant_id) {
  return {
    _id: row.id,
    id: row.id,
    restaurant,
    name: row.name,
    description: row.description,
    mealsIncluded: row.meals_included,
    price: Number(row.price),
    validityDays: row.validity_days,
    isAvailable: row.is_available,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapOrder(row, relations = {}) {
  return {
    _id: row.id,
    id: row.id,
    user: relations.user || row.user_id,
    restaurant: relations.restaurant || row.restaurant_id,
    groupOrder: row.group_order_id,
    items: row.items || [],
    subtotal: Number(row.subtotal),
    total: Number(row.total),
    deliveryFee: Number(row.delivery_fee),
    discountAmount: Number(row.discount_amount),
    welcomeDiscountAmount: Number(row.welcome_discount_amount || 0),
    welcomeDiscountOrderNumber: row.welcome_discount_order_number || null,
    welcomeDiscountReleased: row.welcome_discount_released === true,
    rewardCouponId: row.reward_coupon_id || null,
    rewardCouponCode: row.reward_coupon_code || '',
    rewardCouponDiscountAmount: Number(row.reward_coupon_discount_amount || 0),
    promotionDiscountAmount: Number(row.promotion_discount_amount),
    promotionCode: row.promotion_code,
    promotionRedemptionReleased: row.promotion_redemption_released,
    loyaltyPointsRedeemed: row.loyalty_points_redeemed,
    loyaltyPointsEarned: row.loyalty_points_earned,
    loyaltyPointsAwarded: row.loyalty_points_awarded,
    loyaltyPointsRefunded: row.loyalty_points_refunded,
    courier: relations.courier || row.courier_id,
    courierLocation: row.courier_location,
    deliveryArea: row.delivery_area,
    deliveryAddress: row.delivery_address,
    deliveryCity: row.delivery_city,
    fulfillmentMethod: row.fulfillment_method,
    pickupPoint: row.pickup_point,
    pickupCode: row.pickup_code || '',
    scheduledFor: row.scheduled_for,
    estimatedReadyAt: row.estimated_ready_at,
    estimatedDeliveryAt: row.estimated_delivery_at,
    status: row.status,
    payment: {
      method: row.payment_method,
      status: row.payment_status,
      gatewayTranId: row.gateway_tran_id,
      gatewayValId: row.gateway_val_id,
      paidAt: row.paid_at
    },
    statusHistory: row.status_history || [],
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapRewardCoupon(row) {
  return {
    id: row.id,
    code: row.code,
    pointsRedeemed: Number(row.points_redeemed),
    discountAmount: Number(row.discount_amount),
    status: row.status,
    createdAt: row.created_at
  };
}

function mapGroupOrder(row, restaurant = row.restaurant_id) {
  return {
    _id: row.id,
    id: row.id,
    owner: row.owner_id,
    restaurant,
    inviteCode: row.invite_code,
    deliveryArea: row.delivery_area,
    status: row.status,
    participants: row.participants || [],
    order: row.order_id,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapProfile(row) {
  const user = profileFromRow(row);
  return { ...user, _id: row.id };
}

async function getCartForUser(userId) {
  const client = getSupabaseAdmin();
  const { data: cart, error } = await client
    .from('shopping_carts')
    .select('restaurant_id,service_area,items')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  if (!cart) return [];

  const savedItems = Array.isArray(cart.items) ? cart.items : [];
  if (savedItems.some(item => !item || !validUuid(item.dish_id) ||
      !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 50)) {
    throw new Error('The saved cart contains invalid items and cannot be loaded.');
  }
  const dishIds = savedItems.map(item => item.dish_id).filter(validUuid);
  const { data: dishes, error: dishError } = dishIds.length
    ? await client.from('dishes').select('id,name,price,image').in('id', dishIds)
    : { data: [], error: null };
  if (dishError) throw dishError;

  const dishesById = new Map(dishes.map(dish => [dish.id, dish]));
  return savedItems.filter(item => validUuid(item.dish_id)).map(item => {
    const dish = dishesById.get(item.dish_id);
    return {
      _id: item.dish_id,
      name: dish?.name || item.name,
      price: Number(dish?.price ?? item.price),
      image: dish?.image ?? item.image ?? '',
      quantity: item.quantity,
      restaurantId: cart.restaurant_id,
      serviceArea: cart.service_area
    };
  });
}

app.disable('x-powered-by');
app.use(helmet());
app.use(cors({
  origin: clientOrigin,
  credentials: true
}));
app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (/^\/api\/payments\/sslcommerz\/(success|fail|cancel|ipn)$/.test(req.path)) return next();
  if (!isAllowedMutationOrigin(req)) return res.status(403).json({ message: 'Request origin is not allowed.' });
  return next();
});
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '32kb' }));
app.use(cookieParser());

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false });
const pickupHandoffLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false });
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.use('/api/auth/password-reset', authLimiter);

app.get('/api/health', asyncRoute(async (req, res) => {
  const connected = await checkDatabaseConnection();
  return res.status(connected ? 200 : 503).json({
    status: connected ? 'ok' : 'degraded',
    backend: 'ok',
    database: connected ? 'connected' : 'disconnected',
    ...(!connected && getLastDatabaseIssue() ? { databaseIssue: getLastDatabaseIssue() } : {})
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

app.use('/api', asyncRoute(async (req, res, next) => {
  const path = req.path;
  if (path === '/health' || path === '/payments/availability' || path === '/auth/logout') return next();
  const usesDatabase = /^\/(?:auth\/(?:register|login|me)|me(?:\/|$)|cart(?:\/|$)|categories(?:\/|$)|dishes(?:\/|$)|areas$|restaurants(?:\/|$)|orders(?:\/|$)|notifications(?:\/|$)|group-orders(?:\/|$)|reviews(?:\/|$)|promotions(?:\/|$)|loyalty(?:\/|$)|welcome-offer$|owner(?:\/|$)|admin(?:\/|$)|payments\/sslcommerz(?:\/|$))/.test(path);
  if (!usesDatabase) return next();
  if (/^\/payments\/sslcommerz\/(?:success|fail|cancel|ipn)$/.test(path) && !cleanString(req.body?.tran_id)) return next();

  const requiresAuthentication = /^\/(?:auth\/me|me(?:\/|$)|cart(?:\/|$)|admin(?:\/|$)|owner(?:\/|$)|orders(?:\/|$)|notifications(?:\/|$)|group-orders(?:\/|$)|reviews(?:\/|$)|loyalty(?:\/|$)|welcome-offer$)/.test(path);
  if (requiresAuthentication && !req.cookies?.hostelmania_access && !req.cookies?.hostelmania_refresh) return next();
  if (!isDatabaseReady() && !await checkDatabaseConnection()) {
    return res.status(503).json({ message: 'The service is temporarily unavailable while the database reconnects. Please try again shortly.' });
  }
  return next();
}));

app.post('/api/promotions/validate', asyncRoute(async (req, res) => {
  const restaurantId = req.body.restaurantId;
  const code = cleanString(req.body.code).toUpperCase();
  const subtotal = Number(req.body.subtotal);
  if (!validUuid(restaurantId) || !/^[A-Z0-9_-]{3,24}$/.test(code) || !Number.isFinite(subtotal) || subtotal < 0) {
    return res.status(400).json({ message: 'Enter a valid promotion code and order subtotal.' });
  }
  const now = new Date();
  const { data: promotion, error } = await getSupabaseAdmin()
    .from('promotions')
    .select('discount_type,discount_value,minimum_order,max_redemptions,redemption_count')
    .eq('restaurant_id', restaurantId)
    .eq('code', code)
    .eq('is_active', true)
    .lte('starts_at', now.toISOString())
    .gt('ends_at', now.toISOString())
    .maybeSingle();
  if (error) throw error;
  if (!promotion || (promotion.max_redemptions !== null && promotion.redemption_count >= promotion.max_redemptions)) {
    return res.status(404).json({ message: 'That promotion is unavailable or has reached its limit.' });
  }
  if (subtotal < Number(promotion.minimum_order)) return res.status(400).json({ message: 'Your subtotal does not meet this promotion’s minimum order.' });
  const discount = promotion.discount_type === 'percentage'
    ? Number(Math.min(subtotal, subtotal * Number(promotion.discount_value) / 100).toFixed(2))
    : Number(Math.min(subtotal, Number(promotion.discount_value)).toFixed(2));
  res.json({ code, discount, message: `Promotion applied: ৳${discount.toFixed(2)} off.` });
}));

function calculateOrderItems(items) {
  if (!Array.isArray(items) || items.length === 0) throw new PaymentGatewayError('Your cart and delivery address are required.', 400);
  const quantities = new Map();
  for (const item of items) {
    if (!item || !validUuid(item.dishId) || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 50) {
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
  const { data: dishRows, error: dishError } = await getSupabaseAdmin()
    .from('dishes')
    .select('*')
    .in('id', [...quantities.keys()])
    .eq('is_available', true);
  if (dishError) throw dishError;
  const dishes = dishRows.map(row => mapDish(row));
  if (dishes.length !== quantities.size) {
    throw new PaymentGatewayError('One or more dishes are no longer available. Refresh your cart and try again.', 400);
  }
  const restaurantId = dishes[0].restaurant.toString();
  if (dishes.some(dish => dish.restaurant.toString() !== restaurantId)) {
    throw new PaymentGatewayError('Please place separate orders for dishes from different restaurants.', 400);
  }
  const { data: restaurantRow, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('*')
    .eq('id', restaurantId)
    .eq('is_active', true)
    .eq('is_published', true)
    .maybeSingle();
  if (restaurantError) throw restaurantError;
  const restaurant = restaurantRow ? mapRestaurant(restaurantRow) : null;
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
  const rewardCouponCode = cleanString(body.rewardCouponCode).toUpperCase();
  if (rewardCouponCode.length > 32) throw new PaymentGatewayError('Choose a valid reward coupon.', 400);
  if (rewardCouponCode && promotionCode) throw new PaymentGatewayError('A reward coupon cannot be combined with a promotion code.', 400);
  let selectedRewardCoupon = null;
  let rewardCouponDiscountAmount = 0;
  if (rewardCouponCode) {
    const { data, error } = await getSupabaseAdmin().from('reward_coupons')
      .select('id,discount_amount,status').eq('user_id', user.id).eq('code', rewardCouponCode).maybeSingle();
    if (error) {
      if (['PGRST202', 'PGRST204', 'PGRST205', '42703', '42P01'].includes(error.code)) {
        throw new PaymentGatewayError('Food reward coupons are being prepared. Your points remain available.', 503);
      }
      throw error;
    }
    if (!data || data.status !== 'available') throw new PaymentGatewayError('That reward coupon is unavailable or already in use.', 409);
    selectedRewardCoupon = data;
    rewardCouponDiscountAmount = Number(data.discount_amount);
    if (rewardCouponDiscountAmount > Number((subtotal * 0.5).toFixed(2))) {
      throw new PaymentGatewayError(`This coupon needs a food subtotal of at least BDT ${(rewardCouponDiscountAmount * 2).toFixed(2)}.`, 400);
    }
  }
  let promotion = null;
  let promotionDiscountAmount = 0;
  if (promotionCode) {
    const now = new Date().toISOString();
    const { data: promotionRow, error } = await getSupabaseAdmin()
      .from('promotions')
      .select('*')
      .eq('restaurant_id', restaurantId)
      .eq('code', promotionCode)
      .eq('is_active', true)
      .lte('starts_at', now)
      .gt('ends_at', now)
      .maybeSingle();
    if (error) throw error;
    promotion = promotionRow ? mapPromotion(promotionRow) : null;
    if (promotion?.maxRedemptions !== null && promotion?.redemptionCount >= promotion?.maxRedemptions) promotion = null;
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
  if (requestedPoints > 0 && rewardCouponCode) {
    throw new PaymentGatewayError('Choose either reward points or a reward coupon for this order.', 400);
  }
  if (requestedPoints % 100 !== 0) {
    throw new PaymentGatewayError('Points can be redeemed in 100-point increments.', 400);
  }
  const maxRedeemable = Math.floor((subtotal * 0.5) / 50) * 100;
  if (requestedPoints > maxRedeemable) {
    throw new PaymentGatewayError('Points can cover up to 50% of your food subtotal.', 400);
  }
  const discountAmount = Number((requestedPoints * 0.5).toFixed(2));
  const { data: profile, error: profileError } = await getSupabaseAdmin().from('users').select('welcome_discount_orders_used').eq('id', user.id).single();
  if (profileError) throw profileError;
  const welcomeDiscountAmount = Number((profile.welcome_discount_orders_used < 3 ? subtotal * 0.15 : 0).toFixed(2));
  const combinedDiscounts = discountAmount + welcomeDiscountAmount + rewardCouponDiscountAmount;
  promotionDiscountAmount = Number(Math.min(promotionDiscountAmount, Math.max(0, subtotal + deliveryFee - combinedDiscounts)).toFixed(2));
  const total = Number(Math.max(0, subtotal + deliveryFee - combinedDiscounts - promotionDiscountAmount).toFixed(2));
  if (method === 'sslcommerz' && (total < 10 || total > 500000)) {
    throw new PaymentGatewayError('Online checkout accepts totals from ৳10 to ৳500,000. Adjust your order or choose cash on delivery.', 400);
  }
  let debitedPoints = false;
  if (requestedPoints > 0) {
    const { data: pointsReserved, error } = await getSupabaseAdmin().rpc('adjust_user_loyalty_points', {
      p_user_id: user.id,
      p_delta: -requestedPoints
    });
    if (error) throw error;
    if (!pointsReserved) throw new PaymentGatewayError('Your loyalty points changed. Refresh and try again.', 409);
    user.loyaltyPoints -= requestedPoints;
    debitedPoints = true;
  }
  let order;
  let promotionClaimed = false;
  let welcomeDiscountOrderNumber = null;
  let claimedRewardCoupon = null;
  try {
    if (selectedRewardCoupon) {
      const { data, error } = await getSupabaseAdmin().rpc('claim_reward_coupon', {
        p_user_id: user.id,
        p_code: rewardCouponCode,
        p_max_discount: Number((subtotal * 0.5).toFixed(2))
      });
      if (error) throw error;
      claimedRewardCoupon = Array.isArray(data) ? data[0] : data;
      if (!claimedRewardCoupon) throw new PaymentGatewayError('That coupon was just used or your order is too small. Refresh checkout and try again.', 409);
    }
    if (welcomeDiscountAmount > 0) {
      const { data: claimed, error } = await getSupabaseAdmin().rpc('claim_welcome_discount_order', { p_user_id: user.id });
      if (error) throw error;
      welcomeDiscountOrderNumber = claimed;
      if (!welcomeDiscountOrderNumber) throw new PaymentGatewayError('Your welcome offer changed. Refresh checkout and try again.', 409);
    }
    if (promotion) {
      const { data: claim, error } = await getSupabaseAdmin().rpc('claim_promotion', {
        p_promotion_id: promotion.id
      });
      if (error) throw error;
      if (!claim?.length) throw new PaymentGatewayError('That promotion has just reached its redemption limit.', 409);
      promotionClaimed = true;
    }
    const orderRow = {
      user_id: user.id,
      restaurant_id: restaurantId,
      group_order_id: groupOrderId,
      items: orderItems,
      subtotal,
      total,
      delivery_fee: deliveryFee,
      discount_amount: discountAmount,
      welcome_discount_amount: welcomeDiscountAmount,
      welcome_discount_order_number: welcomeDiscountOrderNumber,
      ...(claimedRewardCoupon ? {
        reward_coupon_id: claimedRewardCoupon.id,
        reward_coupon_code: claimedRewardCoupon.code,
        reward_coupon_discount_amount: rewardCouponDiscountAmount
      } : {}),
      promotion_discount_amount: promotionDiscountAmount,
      promotion_code: promotionCode,
      loyalty_points_redeemed: requestedPoints,
      delivery_area: deliveryArea,
      delivery_address: fulfillmentMethod === 'pickup' ? `Pickup · ${pickupPoint}` : deliveryAddress,
      delivery_city: deliveryCity,
      fulfillment_method: fulfillmentMethod,
      pickup_point: fulfillmentMethod === 'pickup' ? pickupPoint : '',
      pickup_code: fulfillmentMethod === 'pickup' ? randomBytes(5).toString('hex').toUpperCase() : null,
      scheduled_for: scheduledFor?.toISOString() || null,
      estimated_ready_at: (scheduledFor || new Date(Date.now() + restaurant.preparationMinutes * 60 * 1000)).toISOString(),
      payment_method: method,
      payment_status: 'pending',
      gateway_tran_id: method === 'sslcommerz' ? `HM${randomBytes(12).toString('hex')}` : null,
      status_history: [{ status: 'pending', note: 'Order received.', changedAt: new Date().toISOString() }]
    };
    const { data: createdOrder, error: orderError } = await getSupabaseAdmin()
      .from('orders')
      .insert(orderRow)
      .select('*')
      .single();
    if (orderError) throw orderError;
    order = mapOrder(createdOrder);
    if (claimedRewardCoupon) {
      const { data: attached, error: attachError } = await getSupabaseAdmin().rpc('attach_reward_coupon_order', {
        p_coupon_id: claimedRewardCoupon.id,
        p_order_id: order.id
      });
      if (attachError) throw attachError;
      if (!attached) throw new Error('The reward coupon could not be attached to the order.');
    }
  } catch (error) {
    if (order?.id) {
      const { error: cancelError } = await getSupabaseAdmin().from('orders')
        .update({ status: 'rejected', status_history: [...order.statusHistory, { status: 'rejected', note: 'Order setup could not be completed.', changedAt: new Date().toISOString() }] })
        .eq('id', order.id).eq('status', 'pending');
      if (cancelError) throw cancelError;
    }
    if (claimedRewardCoupon) {
      if (order?.id) {
        const { error: releaseOrderError } = await getSupabaseAdmin().rpc('release_reward_coupon_for_order', { p_order_id: order.id });
        if (releaseOrderError) throw releaseOrderError;
      }
      const { error: releaseClaimError } = await getSupabaseAdmin().rpc('release_reward_coupon_claim', {
        p_coupon_id: claimedRewardCoupon.id,
        p_user_id: user.id
      });
      if (releaseClaimError) throw releaseClaimError;
    }
    if (welcomeDiscountOrderNumber) {
      const { error: releaseError } = await getSupabaseAdmin().rpc('release_welcome_discount_order', { p_user_id: user.id });
      if (releaseError) throw releaseError;
    }
    if (promotionClaimed) {
      const { data: released, error: releaseError } = await getSupabaseAdmin().rpc('release_promotion_redemption', {
        p_promotion_id: promotion.id
      });
      if (releaseError) throw releaseError;
      if (!released) throw new Error('Failed to restore the promotion redemption after order creation failed.');
    }
    if (debitedPoints) {
      const { data: refunded, error: refundError } = await getSupabaseAdmin().rpc('adjust_user_loyalty_points', {
        p_user_id: user.id,
        p_delta: requestedPoints
      });
      if (refundError) throw refundError;
      if (!refunded) throw new Error('Failed to restore loyalty points after order creation failed.');
      user.loyaltyPoints += requestedPoints;
    }
    throw error;
  }
  await saveOrderNotification(order, 'order_received', 'Order received', 'Your order has been received and the restaurant will prepare it shortly.');
  try {
    await publishOrderUpdateToParticipants(order);
  } catch (error) {
    // The order is already committed. A realtime fan-out issue must not make checkout look failed.
    console.error(`Order ${order.id} was placed, but realtime notification failed:`, error.code || error.name);
  }
  return order;
}

async function publishOrderUpdateToParticipants(order, additionalUserIds = [], options = {}) {
  const { data: restaurant, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('owner_id')
    .eq('id', order.restaurant)
    .maybeSingle();
  if (restaurantError) throw restaurantError;
  let groupParticipants = [];
  if (order.groupOrder) {
    const { data: group, error } = await getSupabaseAdmin()
      .from('group_orders')
      .select('participants')
      .eq('id', order.groupOrder)
      .maybeSingle();
    if (error) throw error;
    groupParticipants = (group?.participants || []).map(participant => participant.user);
  }
  publishOrderUpdate(order.user, order, [order.courier, restaurant?.owner_id, ...groupParticipants, ...additionalUserIds], options);
}

async function publishOrderUpdateSafely(order) {
  try { await publishOrderUpdateToParticipants(order); }
  catch (error) { console.error(`Could not publish an update for order ${order.id}:`, error.code || error.name); }
}

async function refundRedeemedPoints(order) {
  if (!order.loyaltyPointsRedeemed || order.loyaltyPointsRefunded) return;
  const { data: claim, error: claimError } = await getSupabaseAdmin()
    .from('orders')
    .update({ loyalty_points_refunded: true })
    .eq('id', order.id)
    .eq('loyalty_points_refunded', false)
    .select('id')
    .maybeSingle();
  if (claimError) throw claimError;
  if (!claim) return;
  const { data: refunded, error } = await getSupabaseAdmin().rpc('adjust_user_loyalty_points', {
    p_user_id: order.user,
    p_delta: order.loyaltyPointsRedeemed
  });
  if (error || !refunded) {
    const { error: rollbackError } = await getSupabaseAdmin()
      .from('orders')
      .update({ loyalty_points_refunded: false })
      .eq('id', order.id);
    if (rollbackError) throw rollbackError;
    if (error) throw error;
    throw new Error('Could not restore loyalty points for the cancelled order.');
  }
  order.loyaltyPointsRefunded = true;
}

async function releasePromotionRedemption(order) {
  if (!order.promotionCode || order.promotionRedemptionReleased) return;
  const { data: claim, error: claimError } = await getSupabaseAdmin()
    .from('orders')
    .update({ promotion_redemption_released: true })
    .eq('id', order.id)
    .eq('promotion_redemption_released', false)
    .select('id')
    .maybeSingle();
  if (claimError) throw claimError;
  if (!claim) return;
  const { data: promotion, error: promotionError } = await getSupabaseAdmin()
    .from('promotions')
    .select('id')
    .eq('restaurant_id', order.restaurant)
    .eq('code', order.promotionCode)
    .maybeSingle();
  if (promotionError) throw promotionError;
  const { data: released, error } = promotion
    ? await getSupabaseAdmin().rpc('release_promotion_redemption', { p_promotion_id: promotion.id })
    : { data: false, error: null };
  if (error || !released) {
    const { error: rollbackError } = await getSupabaseAdmin()
      .from('orders')
      .update({ promotion_redemption_released: false })
      .eq('id', order.id);
    if (rollbackError) throw rollbackError;
    if (error) throw error;
    throw new Error('Could not restore the promotion redemption for the cancelled order.');
  }
  order.promotionRedemptionReleased = true;
}

async function releaseWelcomeDiscountOrder(order) {
  if (!order.welcomeDiscountOrderNumber || order.welcomeDiscountReleased) return;
  const { data: claimed, error: claimError } = await getSupabaseAdmin()
    .from('orders').update({ welcome_discount_released: true })
    .eq('id', order.id).eq('welcome_discount_released', false).select('id').maybeSingle();
  if (claimError) throw claimError;
  if (!claimed) return;
  const { data: released, error } = await getSupabaseAdmin().rpc('release_welcome_discount_order', { p_user_id: order.user });
  if (error || !released) {
    const { error: rollbackError } = await getSupabaseAdmin().from('orders')
      .update({ welcome_discount_released: false }).eq('id', order.id);
    if (rollbackError) throw rollbackError;
    if (error) throw error;
    throw new Error('Could not restore the welcome offer after order cancellation.');
  }
  order.welcomeDiscountReleased = true;
}

async function releaseRewardCoupon(order) {
  if (!order.rewardCouponId) return;
  const { error } = await getSupabaseAdmin().rpc('release_reward_coupon_for_order', { p_order_id: order.id });
  if (error) throw error;
}

async function consumeRewardCoupon(order) {
  if (!order.rewardCouponId) return;
  const { error } = await getSupabaseAdmin().rpc('consume_reward_coupon_for_order', { p_order_id: order.id });
  if (error) throw error;
}

async function awardLoyaltyPoints(order) {
  if (order.loyaltyPointsAwarded) return;
  const earned = 10;
  const { data: award, error: awardError } = await getSupabaseAdmin()
    .from('orders')
    .update({ loyalty_points_awarded: true, loyalty_points_earned: earned })
    .eq('id', order.id)
    .eq('status', 'closed')
    .eq('loyalty_points_awarded', false)
    .select('id')
    .maybeSingle();
  if (awardError) throw awardError;
  if (award && earned > 0) {
    const { data: credited, error } = await getSupabaseAdmin().rpc('adjust_user_loyalty_points', {
      p_user_id: order.user,
      p_delta: earned
    });
    if (error || !credited) {
      const { error: rollbackError } = await getSupabaseAdmin()
        .from('orders')
        .update({ loyalty_points_awarded: false, loyalty_points_earned: 0 })
        .eq('id', order.id);
      if (rollbackError) throw rollbackError;
      if (error) throw error;
      throw new Error('Could not credit loyalty points for the delivered order.');
    }
  }
  order.loyaltyPointsAwarded = true;
  order.loyaltyPointsEarned = earned;
}

async function awardReferralReward(order) {
  const { data: setting, error: settingError } = await getSupabaseAdmin()
    .from('platform_settings')
    .select('value')
    .eq('key', 'referralRewardPoints')
    .maybeSingle();
  if (settingError) throw settingError;
  const rewardPoints = Number(setting?.value || 0);
  if (!Number.isInteger(rewardPoints) || rewardPoints <= 0) return;
  const { data: referredStudent, error } = await getSupabaseAdmin()
    .from('users')
    .update({ referral_reward_awarded: true })
    .eq('id', order.user)
    .eq('referral_reward_awarded', false)
    .not('referred_by', 'is', null)
    .select('referred_by')
    .maybeSingle();
  if (error) throw error;
  if (!referredStudent) return;
  const { data: credited, error: creditError } = await getSupabaseAdmin().rpc('adjust_user_loyalty_points', {
    p_user_id: referredStudent.referred_by,
    p_delta: rewardPoints
  });
  if (creditError || !credited) {
    const { error: rollbackError } = await getSupabaseAdmin()
      .from('users')
      .update({ referral_reward_awarded: false })
      .eq('id', order.user);
    if (rollbackError) throw rollbackError;
    if (creditError) throw creditError;
    throw new Error('Could not credit the configured student referral reward.');
  }
}

function notifyCustomerByEmail(order, subject, detail) {
  void getSupabaseAdmin().from('users').select('first_name,email').eq('id', order.user).maybeSingle()
    .then(customer => {
      if (customer.error) throw customer.error;
      if (!customer.data?.email) return;
      return sendOrderEmail({
        to: customer.data.email,
        subject,
        text: `Hi ${customer.data.first_name},\n\n${detail}\nOrder: ${order.id}\nTotal: ৳${Number(order.total).toFixed(2)}\n\nHostelMania`
      });
    })
    .catch(error => console.error(`Could not send order email for ${order.id}:`, error.message));
}

async function saveOrderNotification(order, kind, title, message) {
  try {
    const { error } = await getSupabaseAdmin().from('user_notifications').insert({
      user_id: order.user,
      order_id: order.id,
      kind,
      title,
      message
    });
    if (error) console.error(`Could not save notification for order ${order.id}:`, error.code || error.name);
  } catch (error) {
    console.error(`Could not save notification for order ${order.id}:`, error.code || error.name);
  }
}

app.get('/api/notifications', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const { data, error } = await getSupabaseAdmin().from('user_notifications')
    .select('id,order_id,kind,title,message,read_at,created_at')
    .eq('user_id', req.user.id)
    .order('created_at', { ascending: false })
    .limit(30);
  if (error) throw error;
  res.json(data || []);
}));

app.patch('/api/notifications/:id/read', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid notification id.' });
  const { data, error } = await getSupabaseAdmin().from('user_notifications')
    .update({ read_at: new Date().toISOString() })
    .eq('id', req.params.id)
    .eq('user_id', req.user.id)
    .is('read_at', null)
    .select('id,read_at')
    .maybeSingle();
  if (error) throw error;
  if (!data) return res.status(404).json({ message: 'Notification not found.' });
  res.json(data);
}));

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

app.post('/api/auth/password-reset', asyncRoute(async (req, res) => {
  const email = cleanString(req.body.email).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ message: 'Enter the email address for your account.' });
  }
  if (!isEmailConfigured()) {
    return res.status(503).json({ message: 'Password reset email is temporarily unavailable. Please contact support.' });
  }
  const clientUrl = new URL(clientOrigin);
  clientUrl.pathname = '/reset-password';
  clientUrl.search = '';
  clientUrl.hash = '';
  const redirectTo = clientUrl.toString();
  const { data, error } = await getSupabaseAdmin().auth.admin.generateLink({
    type: 'recovery',
    email,
    options: { redirectTo }
  });
  // Keep the response the same for known and unknown addresses to prevent account discovery.
  if (error || !data?.properties?.action_link) {
    if (error) console.error('Could not create a password reset link:', error.code || error.name);
    return res.json({ message: 'If an account uses that email, a password reset link is on its way.' });
  }
  try {
    await sendPasswordResetEmail({ to: email, resetUrl: data.properties.action_link });
  } catch (mailError) {
    console.error('Password reset email could not be sent:', mailError.code || mailError.name);
    return res.status(503).json({ message: 'Password reset email could not be sent. Please try again shortly.' });
  }
  return res.json({ message: 'If an account uses that email, a password reset link is on its way.' });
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
app.get('/api/auth/config', (req, res) => res.json({
  url: process.env.SUPABASE_URL,
  publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY
}));

app.get('/api/cart', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  res.json({ items: await getCartForUser(req.user.id) });
}));

app.put('/api/cart', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const items = req.body.items;
  if (!Array.isArray(items) || items.length > 100) {
    return res.status(400).json({ message: 'Your cart must contain no more than 100 menu items.' });
  }
  const client = getSupabaseAdmin();
  if (!items.length) {
    const { error } = await client.from('shopping_carts').delete().eq('user_id', req.user.id);
    if (error) throw error;
    return res.json({ items: [] });
  }

  const restaurantId = items[0]?.restaurantId;
  const serviceArea = cleanString(items[0]?.serviceArea);
  const dishIds = [];
  const quantities = new Map();
  for (const item of items) {
    const dishId = item?._id;
    const quantity = item?.quantity;
    if (!validUuid(dishId) || !validUuid(item?.restaurantId) ||
        item.restaurantId !== restaurantId ||
        cleanString(item.serviceArea).toLocaleLowerCase() !== serviceArea.toLocaleLowerCase() ||
        !Number.isInteger(quantity) || quantity < 1 || quantity > 50 ||
        quantities.has(dishId)) {
      return res.status(400).json({ message: 'Your cart contains an invalid menu item, restaurant, area, or quantity.' });
    }
    dishIds.push(dishId);
    quantities.set(dishId, quantity);
  }
  if (serviceArea.length > 80) return res.status(400).json({ message: 'Choose a valid hostel or neighborhood.' });

  const { data: dishes, error: dishError } = await client
    .from('dishes')
    .select('id,name,price,image,restaurant_id')
    .in('id', dishIds);
  if (dishError) throw dishError;
  if (dishes.length !== dishIds.length || dishes.some(dish => dish.restaurant_id !== restaurantId)) {
    return res.status(409).json({ message: 'One or more saved menu items are no longer available for this restaurant.' });
  }

  const savedItems = dishes.map(dish => ({
    dish_id: dish.id,
    name: dish.name,
    price: Number(dish.price),
    image: dish.image,
    quantity: quantities.get(dish.id)
  }));
  const { error } = await client.from('shopping_carts').upsert({
    user_id: req.user.id,
    restaurant_id: restaurantId,
    service_area: serviceArea,
    items: savedItems
  }, { onConflict: 'user_id' });
  if (error) throw error;
  res.json({ items: await getCartForUser(req.user.id) });
}));

app.delete('/api/cart', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const { error } = await getSupabaseAdmin()
    .from('shopping_carts')
    .delete()
    .eq('user_id', req.user.id);
  if (error) throw error;
  res.status(204).end();
}));

app.get('/api/categories', asyncRoute(async (req, res) => {
  const { data, error } = await getSupabaseAdmin().from('categories').select('*').order('name', { ascending: true });
  if (error) throw error;
  res.json(data.map(mapCategory));
}));

app.get('/api/dishes/popular', asyncRoute(async (req, res) => {
  const { data: restaurants, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('id,name,address,image,category_id,owner_id,service_areas,pickup_points,minimum_order,delivery_fee,preparation_minutes,is_accepting_orders,verification_status,verification_note,is_active,is_published,opening_hours,closing_hours,opening_days,email,phone,website,created_at,updated_at')
    .eq('is_active', true)
    .eq('is_published', true);
  if (restaurantError) throw restaurantError;
  if (!restaurants.length) return res.json([]);
  const { data: dishes, error: dishError } = await getSupabaseAdmin()
    .from('dishes')
    .select('*')
    .in('restaurant_id', restaurants.map(restaurant => restaurant.id))
    .eq('is_available', true)
    .order('created_at', { ascending: false })
    .limit(6);
  if (dishError) throw dishError;
  const restaurantById = new Map(restaurants.map(restaurant => [restaurant.id, mapRestaurant(restaurant)]));
  res.json(dishes.map(dish => mapDish(dish, restaurantById.get(dish.restaurant_id))));
}));

app.get('/api/areas', asyncRoute(async (req, res) => {
  const { data: restaurants, error } = await getSupabaseAdmin()
    .from('restaurants')
    .select('service_areas')
    .eq('is_active', true)
    .eq('is_published', true);
  if (error) throw error;
  const unique = new Map();
  for (const area of restaurants.flatMap(restaurant => restaurant.service_areas || []).map(cleanString).filter(Boolean)) {
    if (!unique.has(area.toLocaleLowerCase())) unique.set(area.toLocaleLowerCase(), area);
  }
  res.json([...unique.values()].sort((a, b) => a.localeCompare(b)));
}));

app.get('/api/restaurants', asyncRoute(async (req, res) => {
  let restaurantQuery = getSupabaseAdmin()
    .from('restaurants')
    .select('*')
    .eq('is_active', true)
    .eq('is_published', true);
  if (validUuid(req.query.category)) restaurantQuery = restaurantQuery.eq('category_id', req.query.category);
  if (req.query.accepting === 'true') restaurantQuery = restaurantQuery.eq('is_accepting_orders', true);
  const area = cleanString(req.query.area);
  if (area.length > 80) return res.status(400).json({ message: 'Choose a valid hostel or neighborhood.' });
  const maxPrice = Number(req.query.maxPrice);
  if (req.query.maxPrice !== undefined && (!Number.isFinite(maxPrice) || maxPrice < 0)) {
    return res.status(400).json({ message: 'Enter a valid maximum meal price.' });
  }
  const { data: rawRestaurants, error: restaurantError } = await restaurantQuery.order('name', { ascending: true });
  if (restaurantError) throw restaurantError;
  let restaurants = rawRestaurants;

  if (req.query.category && !validUuid(req.query.category)) {
    const categoryQuery = await getSupabaseAdmin().from('categories').select('id,name');
    if (categoryQuery.error) throw categoryQuery.error;
    const category = categoryQuery.data.find(item => item.name.toLocaleLowerCase() === cleanString(req.query.category).toLocaleLowerCase());
    restaurants = category ? restaurants.filter(item => item.category_id === category.id) : [];
  }
  if (area) {
    restaurants = restaurants.filter(item => (item.service_areas || []).some(value => value.toLocaleLowerCase() === area.toLocaleLowerCase()));
  }
  if (req.query.pickup === 'true') restaurants = restaurants.filter(item => (item.pickup_points || []).length > 0);
  const term = cleanString(req.query.q).toLocaleLowerCase();
  if (term) restaurants = restaurants.filter(item => `${item.name} ${item.address}`.toLocaleLowerCase().includes(term));
  if (req.query.maxPrice !== undefined) {
    const { data: dishes, error } = await getSupabaseAdmin()
      .from('dishes')
      .select('restaurant_id')
      .eq('is_available', true)
      .lte('price', maxPrice);
    if (error) throw error;
    const restaurantIds = new Set(dishes.map(dish => dish.restaurant_id));
    restaurants = restaurants.filter(item => restaurantIds.has(item.id));
  }
  if (!restaurants.length) return res.json([]);

  const restaurantIds = restaurants.map(item => item.id);
  const categoryIds = [...new Set(restaurants.map(item => item.category_id))];
  const [categoriesResult, reviewsResult] = await Promise.all([
    getSupabaseAdmin().from('categories').select('*').in('id', categoryIds),
    getSupabaseAdmin().rpc('get_restaurant_review_summaries', { p_restaurant_ids: restaurantIds })
  ]);
  if (categoriesResult.error) throw categoriesResult.error;
  if (reviewsResult.error) throw reviewsResult.error;

  const categoryById = new Map(categoriesResult.data.map(item => [item.id, mapCategory(item)]));
  const summaryByRestaurant = new Map(reviewsResult.data.map(summary => [
    summary.restaurant_id,
    { average: Number(Number(summary.average_rating).toFixed(1)), count: Number(summary.review_count) }
  ]));
  res.json(restaurants.map(restaurant => {
    const summary = summaryByRestaurant.get(restaurant.id) || { average: 0, count: 0 };
    return {
      ...mapRestaurant(restaurant, categoryById.get(restaurant.category_id) || null),
      reviewSummary: summary
    };
  }));
}));

app.get('/api/restaurants/:id', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const { data: restaurant, error } = await getSupabaseAdmin()
    .from('restaurants')
    .select('*,category:categories(*)')
    .eq('id', req.params.id)
    .eq('is_active', true)
    .eq('is_published', true)
    .maybeSingle();
  if (error) throw error;
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  res.json(mapRestaurant(restaurant, restaurant.category ? mapCategory(restaurant.category) : null));
}));

app.get('/api/restaurants/:id/dishes', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const { data: restaurant, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('id')
    .eq('id', req.params.id)
    .eq('is_active', true)
    .eq('is_published', true)
    .maybeSingle();
  if (restaurantError) throw restaurantError;
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  const { data: dishes, error } = await getSupabaseAdmin()
    .from('dishes')
    .select('*')
    .eq('restaurant_id', req.params.id)
    .eq('is_available', true)
    .order('name', { ascending: true });
  if (error) throw error;
  res.json(dishes.map(row => mapDish(row)));
}));

app.get('/api/orders/events', requireUser, requireCustomer, streamOrderEvents);

app.post('/api/group-orders', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  if (!validUuid(req.body.restaurantId)) return res.status(400).json({ message: 'Choose a valid restaurant.' });
  const { data: restaurant, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('id,service_areas')
    .eq('id', req.body.restaurantId)
    .eq('is_active', true)
    .eq('is_published', true)
    .eq('is_accepting_orders', true)
    .eq('verification_status', 'approved')
    .maybeSingle();
  if (restaurantError) throw restaurantError;
  if (!restaurant) return res.status(404).json({ message: 'This restaurant is not currently accepting group orders.' });
  const deliveryArea = cleanString(req.body.deliveryArea);
  if (deliveryArea.length > 80 || ((restaurant.service_areas || []).length &&
      !restaurant.service_areas.some(area => area.toLocaleLowerCase() === deliveryArea.toLocaleLowerCase()))) {
    return res.status(400).json({ message: 'Choose a hostel or neighborhood this restaurant serves.' });
  }
  const inviteCode = randomBytes(9).toString('base64url');
  const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const { data: group, error } = await getSupabaseAdmin()
    .from('group_orders')
    .insert({
      owner_id: req.user.id,
      restaurant_id: restaurant.id,
      invite_code: inviteCode,
      delivery_area: deliveryArea,
      expires_at: expiresAt,
      participants: [{ user: req.user.id, items: [] }]
    })
    .select('invite_code,expires_at')
    .single();
  if (error) throw error;
  res.status(201).json({ inviteCode: group.invite_code, expiresAt: group.expires_at });
}));

app.get('/api/group-orders/:code', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const { data: group, error } = await getSupabaseAdmin()
    .from('group_orders')
    .select('*,restaurant:restaurants(*)')
    .eq('invite_code', req.params.code)
    .maybeSingle();
  if (error) throw error;
  if (!group || group.status !== 'open' || new Date(group.expires_at) <= new Date()) {
    if (group?.status === 'open' && new Date(group.expires_at) <= new Date()) {
      const { error: updateError } = await getSupabaseAdmin()
        .from('group_orders')
        .update({ status: 'expired' })
        .eq('id', group.id)
        .eq('status', 'open');
      if (updateError) throw updateError;
    }
    return res.status(404).json({ message: 'This group order has closed or expired.' });
  }
  const mappedGroup = mapGroupOrder(group, group.restaurant ? mapRestaurant(group.restaurant) : null);
  res.json({
    _id: mappedGroup.id,
    inviteCode: mappedGroup.inviteCode,
    owner: String(mappedGroup.owner),
    restaurant: mappedGroup.restaurant,
    deliveryArea: mappedGroup.deliveryArea,
    expiresAt: mappedGroup.expiresAt,
    participants: mappedGroup.participants.map(participant => ({
      user: String(participant.user),
      itemCount: participant.items.reduce((sum, item) => sum + item.quantity, 0),
      items: participant.items
    }))
  });
}));

app.post('/api/group-orders/:code/items', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const dishId = req.body.dishId;
  const quantity = Number(req.body.quantity || 1);
  if (!validUuid(dishId) || !Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    return res.status(400).json({ message: 'Choose a valid menu item and quantity.' });
  }
  const now = new Date().toISOString();
  const { data: group, error: groupError } = await getSupabaseAdmin()
    .from('group_orders')
    .select('*')
    .eq('invite_code', req.params.code)
    .eq('status', 'open')
    .gt('expires_at', now)
    .maybeSingle();
  if (groupError) throw groupError;
  if (!group) return res.status(404).json({ message: 'This group order has closed or expired.' });
  const { data: dish, error: dishError } = await getSupabaseAdmin()
    .from('dishes')
    .select('*')
    .eq('id', dishId)
    .eq('restaurant_id', group.restaurant_id)
    .eq('is_available', true)
    .maybeSingle();
  if (dishError) throw dishError;
  if (!dish) return res.status(404).json({ message: 'That menu item is no longer available for this group order.' });
  const { data: participantCount, error } = await getSupabaseAdmin().rpc('add_group_order_item', {
    p_group_id: group.id,
    p_user_id: req.user.id,
    p_dish_id: dish.id,
    p_dish_name: dish.name,
    p_unit_price: dish.price,
    p_quantity: quantity
  });
  if (error) throw error;
  if (participantCount === null) return res.status(409).json({ message: 'This group order has closed or expired.' });
  if (participantCount === -1) return res.status(400).json({ message: 'A group member cannot add more than 50 of one dish.' });
  if (participantCount === -2) return res.status(404).json({ message: 'That menu item is no longer available for this group order.' });
  res.json({ participants: participantCount });
}));

app.post('/api/group-orders/:code/checkout', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const now = new Date().toISOString();
  const { data: group, error } = await getSupabaseAdmin()
    .from('group_orders')
    .update({ status: 'checking_out' })
    .eq('invite_code', req.params.code)
    .eq('owner_id', req.user.id)
    .eq('status', 'open')
    .gt('expires_at', now)
    .select('*')
    .maybeSingle();
  if (error) throw error;
  if (!group) return res.status(409).json({ message: 'Only the organizer can check out an open group order.' });
  const items = new Map();
  for (const participant of group.participants) {
    for (const item of participant.items) {
      const current = items.get(String(item.dish)) || 0;
      if (current + item.quantity > 50) {
        const { error: resetError } = await getSupabaseAdmin().from('group_orders').update({ status: 'open' }).eq('id', group.id).eq('status', 'checking_out');
        if (resetError) throw resetError;
        return res.status(400).json({ message: 'The combined quantity of a dish cannot exceed 50.' });
      }
      items.set(String(item.dish), current + item.quantity);
    }
  }
  if (!items.size) {
    const { error: resetError } = await getSupabaseAdmin().from('group_orders').update({ status: 'open' }).eq('id', group.id).eq('status', 'checking_out');
    if (resetError) throw resetError;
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
    const { error: updateError } = await getSupabaseAdmin()
      .from('group_orders')
      .update({ status: 'checked_out', order_id: order.id })
      .eq('id', group.id)
      .eq('status', 'checking_out');
    if (updateError) throw updateError;
    notifyCustomerByEmail(order, 'Your HostelMania group order is in', 'Your group order has been received by the restaurant.');
    return res.status(201).json({ orderId: order.id });
  } catch (error) {
    const { error: resetError } = await getSupabaseAdmin()
      .from('group_orders')
      .update({ status: 'open' })
      .eq('id', group.id)
      .eq('status', 'checking_out');
    if (resetError) throw resetError;
    throw error;
  }
}));

app.get('/api/orders', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const { data: groupRows, error: groupError } = await getSupabaseAdmin().from('group_orders').select('id,participants');
  if (groupError) throw groupError;
  const groupIds = groupRows.filter(group => (group.participants || []).some(participant => String(participant.user) === req.user.id)).map(group => group.id);
  const [directOrders, groupOrders] = await Promise.all([
    getSupabaseAdmin().from('orders').select('*').eq('user_id', req.user.id),
    groupIds.length ? getSupabaseAdmin().from('orders').select('*').in('group_order_id', groupIds) : Promise.resolve({ data: [], error: null })
  ]);
  if (directOrders.error) throw directOrders.error;
  if (groupOrders.error) throw groupOrders.error;
  const orderRows = [...new Map([...directOrders.data, ...groupOrders.data].map(order => [order.id, order])).values()]
    .sort((left, right) => new Date(right.created_at) - new Date(left.created_at));
  if (!orderRows.length) return res.json([]);
  const restaurantIds = [...new Set(orderRows.map(order => order.restaurant_id))];
  const courierIds = [...new Set(orderRows.map(order => order.courier_id).filter(Boolean))];
  const [restaurantResult, courierResult, reviewsResult] = await Promise.all([
    getSupabaseAdmin().from('restaurants').select('id,name').in('id', restaurantIds),
    courierIds.length ? getSupabaseAdmin().from('users').select('id,first_name').in('id', courierIds) : Promise.resolve({ data: [], error: null }),
    getSupabaseAdmin().from('reviews').select('*').eq('user_id', req.user.id).in('order_id', orderRows.map(order => order.id))
  ]);
  if (restaurantResult.error) throw restaurantResult.error;
  if (courierResult.error) throw courierResult.error;
  if (reviewsResult.error) throw reviewsResult.error;
  const restaurantById = new Map(restaurantResult.data.map(item => [item.id, { _id: item.id, id: item.id, name: item.name }]));
  const courierById = new Map(courierResult.data.map(item => [item.id, { _id: item.id, id: item.id, firstName: item.first_name }]));
  const reviewByOrder = new Map(reviewsResult.data.map(review => [review.order_id, mapReview(review)]));
  res.json(orderRows.map(row => ({
    ...mapOrder(row, {
      restaurant: restaurantById.get(row.restaurant_id) || row.restaurant_id,
      courier: courierById.get(row.courier_id) || row.courier_id
    }),
    review: reviewByOrder.get(row.id) || null
  })));
}));

app.get('/api/me/favorites', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const { data: favorites, error } = await getSupabaseAdmin()
    .from('restaurant_favorites')
    .select('restaurant_id')
    .eq('user_id', req.user.id);
  if (error) throw error;
  if (!favorites.length) return res.json([]);
  const { data: restaurants, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('*,category:categories(*)')
    .in('id', favorites.map(favorite => favorite.restaurant_id))
    .eq('is_active', true)
    .eq('is_published', true);
  if (restaurantError) throw restaurantError;
  res.json(restaurants.map(restaurant => mapRestaurant(
    restaurant,
    restaurant.category ? mapCategory(restaurant.category) : null
  )));
}));

app.patch('/api/me/profile', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const firstName = cleanString(req.body.firstName);
  const lastName = cleanString(req.body.lastName);
  const phone = cleanString(req.body.phone);
  const address = cleanString(req.body.address);
  if (!firstName || !lastName || firstName.length > 80 || lastName.length > 80 || phone.length > 40 || address.length > 500) {
    return res.status(400).json({ message: 'Enter a first and last name, and keep your contact details within the limits.' });
  }
  const { data, error } = await getSupabaseAdmin().from('users')
    .update({ first_name: firstName, last_name: lastName, phone, address })
    .eq('id', req.user.id).select('*').single();
  if (error) throw error;
  res.json({ user: publicUser(profileFromRow(data)) });
}));

app.put('/api/me/favorites/:restaurantId', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  if (!validUuid(req.params.restaurantId)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const { data: restaurant, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('id')
    .eq('id', req.params.restaurantId)
    .eq('is_active', true)
    .eq('is_published', true)
    .maybeSingle();
  if (restaurantError) throw restaurantError;
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  const client = getSupabaseAdmin();
  const { data: existing, error: favoriteError } = await client
    .from('restaurant_favorites')
    .select('restaurant_id')
    .eq('user_id', req.user.id)
    .eq('restaurant_id', restaurant.id)
    .maybeSingle();
  if (favoriteError) throw favoriteError;
  const result = existing
    ? await client.from('restaurant_favorites').delete().eq('user_id', req.user.id).eq('restaurant_id', restaurant.id)
    : await client.from('restaurant_favorites').insert({ user_id: req.user.id, restaurant_id: restaurant.id });
  if (result.error) throw result.error;
  const alreadySaved = Boolean(existing);
  res.json({ favorite: !alreadySaved });
}));

app.get('/api/me/referral', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const [invites, setting] = await Promise.all([
    getSupabaseAdmin().from('users').select('id', { count: 'exact', head: true }).eq('referred_by', req.user.id),
    getSupabaseAdmin().from('platform_settings').select('value').eq('key', 'referralRewardPoints').maybeSingle()
  ]);
  if (invites.error) throw invites.error;
  if (setting.error) throw setting.error;
  res.json({
    code: req.user.referralCode || '',
    inviteUrl: `${clientOrigin}/register?ref=${encodeURIComponent(req.user.referralCode || '')}`,
    invitedStudents: invites.count || 0,
    rewardPoints: Number(setting.data?.value || 0)
  });
}));

app.get('/api/loyalty', requireUser, requireCustomer, (req, res) => {
  res.json({
    points: req.user.loyaltyPoints || 0,
    pointsPerDeliveredOrder: 10,
    earnRate: 'Earn 10 points for each delivered order.',
    redemption: 'Redeem 100 points for a ৳50 food coupon. Coupons can cover up to 50% of a food subtotal.'
  });
});

app.get('/api/loyalty/coupons', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const { data, error } = await getSupabaseAdmin().from('reward_coupons')
    .select('*').eq('user_id', req.user.id).order('created_at', { ascending: false }).limit(50);
  if (error) {
    if (['PGRST202', 'PGRST204', 'PGRST205', '42703', '42P01'].includes(error.code)) {
      return res.status(503).json({ message: 'Food reward coupons are being prepared. Your points still earn on delivered orders.' });
    }
    throw error;
  }
  res.json(data.map(mapRewardCoupon));
}));

app.post('/api/loyalty/coupons', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const points = Number(req.body.points);
  if (!Number.isInteger(points) || points < 100 || points > 10000 || points % 100 !== 0) {
    return res.status(400).json({ message: 'Choose between 100 and 10,000 points in 100-point increments.' });
  }
  const code = `HM-FOOD-${randomBytes(4).toString('hex').toUpperCase()}`;
  const { data, error } = await getSupabaseAdmin().rpc('redeem_loyalty_points_for_coupon', {
    p_user_id: req.user.id,
    p_points: points,
    p_code: code
  });
  if (error) {
    if (error.code === 'P0001') return res.status(409).json({ message: 'Your points balance changed. Refresh your profile and try again.' });
    if (['PGRST202', 'PGRST204', 'PGRST205', '42703', '42P01'].includes(error.code)) {
      return res.status(503).json({ message: 'Food reward coupons are being prepared. Your points have not been used.' });
    }
    throw error;
  }
  const coupon = Array.isArray(data) ? data[0] : data;
  if (!coupon) throw new Error('The reward coupon could not be created.');
  res.status(201).json(mapRewardCoupon(coupon));
}));

app.get('/api/welcome-offer', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const { data, error } = await getSupabaseAdmin().from('users').select('welcome_discount_orders_used').eq('id', req.user.id).single();
  if (error) throw error;
  const used = Number(data.welcome_discount_orders_used || 0);
  res.json({ eligible: used < 3, discountPercent: 15, ordersUsed: used, ordersRemaining: Math.max(0, 3 - used), nextOrderNumber: used < 3 ? used + 1 : null });
}));

app.get('/api/restaurants/:id/reviews', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const { data: allReviews, error } = await getSupabaseAdmin()
    .from('reviews')
    .select('*')
    .eq('restaurant_id', req.params.id)
    .order('created_at', { ascending: false });
  if (error) throw error;
  const visibleReviews = allReviews.slice(0, 50);
  const userIds = [...new Set(visibleReviews.map(review => review.user_id))];
  const { data: users, error: userError } = userIds.length
    ? await getSupabaseAdmin().from('users').select('id,first_name').in('id', userIds)
    : { data: [], error: null };
  if (userError) throw userError;
  const userById = new Map(users.map(user => [user.id, { _id: user.id, id: user.id, firstName: user.first_name }]));
  const average = allReviews.length
    ? Number((allReviews.reduce((sum, review) => sum + review.rating, 0) / allReviews.length).toFixed(1))
    : 0;
  res.json({
    reviews: visibleReviews.map(review => mapReview(review, userById.get(review.user_id) || review.user_id)),
    average,
    count: allReviews.length
  });
}));

app.get('/api/restaurants/:id/promotions', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const now = new Date();
  const { data, error } = await getSupabaseAdmin()
    .from('promotions')
    .select('id,restaurant_id,owner_id,code,discount_type,discount_value,minimum_order,starts_at,ends_at,max_redemptions,redemption_count,is_active,created_at,updated_at')
    .eq('restaurant_id', req.params.id)
    .eq('is_active', true)
    .lte('starts_at', now.toISOString())
    .gt('ends_at', now.toISOString());
  if (error) throw error;
  res.json(data.map(mapPromotion));
}));

app.get('/api/restaurants/:id/meal-bundles', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const { data, error } = await getSupabaseAdmin()
    .from('meal_bundles')
    .select('*')
    .eq('restaurant_id', req.params.id)
    .eq('is_available', true)
    .order('price', { ascending: true });
  if (error) throw error;
  res.json(data.map(bundle => mapMealBundle(bundle, undefined)));
}));

app.post('/api/reviews/:id/report', requireUser, asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid review id.' });
  const reason = cleanString(req.body.reason);
  if (reason.length < 10 || reason.length > 500) return res.status(400).json({ message: 'Explain the issue in 10 to 500 characters.' });
  const { data: review, error: reviewError } = await getSupabaseAdmin()
    .from('reviews')
    .select('id')
    .eq('id', req.params.id)
    .maybeSingle();
  if (reviewError) throw reviewError;
  if (!review) return res.status(404).json({ message: 'Review not found.' });
  const { data: report, error } = await getSupabaseAdmin()
    .from('review_reports')
    .insert({ review_id: review.id, reporter_id: req.user.id, reason })
    .select('status')
    .single();
  if (error) throw error;
  res.status(201).json({ status: report.status });
}));

app.use('/api/owner', requireUser, requireRestaurantOwner);

app.get('/api/owner/events', streamOrderEvents);
app.get('/api/owner/restaurants', asyncRoute(async (req, res) => {
  const { data: restaurants, error } = await getSupabaseAdmin()
    .from('restaurants')
    .select('*,category:categories(*)')
    .eq('owner_id', req.user.id)
    .order('name', { ascending: true });
  if (error) throw error;
  res.json(restaurants.map(restaurant => mapRestaurant(
    restaurant,
    restaurant.category ? mapCategory(restaurant.category) : null
  )));
}));

app.post('/api/owner/restaurants', asyncRoute(async (req, res) => {
  const body = req.body;
  if (!cleanString(body.name) || !validUuid(body.category) || !cleanString(body.address)) {
    return res.status(400).json({ message: 'Restaurant name, category, and address are required.' });
  }
  const { data: restaurant, error } = await getSupabaseAdmin()
    .from('restaurants')
    .insert({
    owner_id: req.user.id,
    category_id: body.category,
    name: cleanString(body.name),
    email: cleanString(body.email),
    phone: cleanString(body.phone),
    website: cleanString(body.website),
    opening_hours: cleanString(body.openingHours),
    closing_hours: cleanString(body.closingHours),
    opening_days: cleanString(body.openingDays),
    address: cleanString(body.address),
    service_areas: parseServiceAreas(body.serviceAreas),
    pickup_points: parseServiceAreas(body.pickupPoints),
    minimum_order: Number(body.minimumOrder || 0),
    delivery_fee: Number(body.deliveryFee || 0),
    preparation_minutes: Number(body.preparationMinutes || 30),
    verification_status: 'pending',
    image: cleanString(body.image),
    is_active: true,
    is_published: false
    })
    .select('*,category:categories(*)')
    .single();
  if (error) throw error;
  res.status(201).json(mapRestaurant(restaurant, restaurant.category ? mapCategory(restaurant.category) : null));
}));

app.patch('/api/owner/restaurants/:id', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const body = req.body;
  if (!cleanString(body.name) || !validUuid(body.category) || !cleanString(body.address)) {
    return res.status(400).json({ message: 'Restaurant name, category, and address are required.' });
  }
  const serviceAreas = parseServiceAreas(body.serviceAreas);
  const { data: existingRow, error: existingError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('*')
    .eq('id', req.params.id)
    .eq('owner_id', req.user.id)
    .maybeSingle();
  if (existingError) throw existingError;
  const existingRestaurant = existingRow ? mapRestaurant(existingRow) : null;
  if (!existingRestaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  if (existingRestaurant.isPublished && !serviceAreas.length) {
    return res.status(409).json({ message: 'Keep at least one service area on a published restaurant, or unpublish it first.' });
  }
  const businessDetailsChanged = ['name', 'email', 'phone', 'website', 'address'].some(field => {
    const value = cleanString(body[field]);
    return value !== cleanString(existingRestaurant[field]);
  });
  const needsReview = businessDetailsChanged && existingRestaurant.verificationStatus === 'approved';
  const { data: restaurant, error } = await getSupabaseAdmin()
    .from('restaurants')
    .update({
      category_id: body.category,
      name: cleanString(body.name),
      email: cleanString(body.email),
      phone: cleanString(body.phone),
      website: cleanString(body.website),
      opening_hours: cleanString(body.openingHours),
      closing_hours: cleanString(body.closingHours),
      opening_days: cleanString(body.openingDays),
      address: cleanString(body.address),
      service_areas: serviceAreas,
      pickup_points: parseServiceAreas(body.pickupPoints),
      minimum_order: Number(body.minimumOrder || 0),
      delivery_fee: Number(body.deliveryFee || 0),
      preparation_minutes: Number(body.preparationMinutes || 30),
      ...(needsReview ? { verification_status: 'pending', is_published: false } : {}),
      image: cleanString(body.image)
    })
    .eq('id', req.params.id)
    .eq('owner_id', req.user.id)
    .select('*,category:categories(*)')
    .maybeSingle();
  if (error) throw error;
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  res.json(mapRestaurant(restaurant, restaurant.category ? mapCategory(restaurant.category) : null));
}));

app.patch('/api/owner/restaurants/:id/publish', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  if (typeof req.body.isPublished !== 'boolean') return res.status(400).json({ message: 'Choose whether the restaurant should be published.' });
  const { data: restaurantRow, error } = await getSupabaseAdmin()
    .from('restaurants')
    .select('*')
    .eq('id', req.params.id)
    .eq('owner_id', req.user.id)
    .maybeSingle();
  if (error) throw error;
  const restaurant = restaurantRow ? mapRestaurant(restaurantRow) : null;
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  if (req.body.isPublished) {
    if (restaurant.verificationStatus !== 'approved') {
      return res.status(409).json({ message: 'Your restaurant must be approved by an administrator before publishing.' });
    }
    if (!restaurant.serviceAreas.length) return res.status(409).json({ message: 'Add at least one hostel or neighborhood before publishing.' });
    const { data: availableDish, error: dishError } = await getSupabaseAdmin()
      .from('dishes')
      .select('id')
      .eq('restaurant_id', restaurant.id)
      .eq('is_available', true)
      .limit(1)
      .maybeSingle();
    if (dishError) throw dishError;
    if (!availableDish) {
      return res.status(409).json({ message: 'Add at least one available menu item before publishing.' });
    }
  }
  const { data: updated, error: updateError } = await getSupabaseAdmin()
    .from('restaurants')
    .update({ is_published: req.body.isPublished })
    .eq('id', restaurant.id)
    .eq('owner_id', req.user.id)
    .select('*')
    .single();
  if (updateError) throw updateError;
  res.json(mapRestaurant(updated));
}));

app.patch('/api/owner/restaurants/:id/operations', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  if (typeof req.body.isAcceptingOrders !== 'boolean') return res.status(400).json({ message: 'Choose whether the restaurant is accepting orders.' });
  const preparationMinutes = req.body.preparationMinutes === undefined ? undefined : Number(req.body.preparationMinutes);
  if (preparationMinutes !== undefined && (!Number.isInteger(preparationMinutes) || preparationMinutes < 5 || preparationMinutes > 240)) {
    return res.status(400).json({ message: 'Preparation time must be between 5 and 240 minutes.' });
  }
  const { data: restaurant, error } = await getSupabaseAdmin()
    .from('restaurants')
    .update({
      is_accepting_orders: req.body.isAcceptingOrders,
      ...(preparationMinutes !== undefined ? { preparation_minutes: preparationMinutes } : {})
    })
    .eq('id', req.params.id)
    .eq('owner_id', req.user.id)
    .select('*')
    .maybeSingle();
  if (error) throw error;
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  res.json(mapRestaurant(restaurant));
}));

app.get('/api/owner/analytics', asyncRoute(async (req, res) => {
  const { data: restaurants, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('id')
    .eq('owner_id', req.user.id);
  if (restaurantError) throw restaurantError;
  const restaurantIds = restaurants.map(restaurant => restaurant.id);
  if (!restaurantIds.length) return res.json({ completedOrders: 0, sales: 0, popularItems: [] });
  const { data: orders, error } = await getSupabaseAdmin()
    .from('orders')
    .select('total,items')
    .in('restaurant_id', restaurantIds)
    .eq('status', 'closed');
  if (error) throw error;
  const popularByName = new Map();
  for (const order of orders) {
    for (const item of order.items || []) {
      const current = popularByName.get(item.name) || { _id: item.name, quantity: 0, sales: 0 };
      current.quantity += item.quantity;
      current.sales += item.unitPrice * item.quantity;
      popularByName.set(item.name, current);
    }
  }
  const popularItems = [...popularByName.values()]
    .sort((left, right) => right.quantity - left.quantity)
    .slice(0, 5);
  res.json({
    completedOrders: orders.length,
    sales: orders.reduce((sum, order) => sum + Number(order.total), 0),
    popularItems
  });
}));

app.get('/api/owner/promotions', asyncRoute(async (req, res) => {
  const { data: restaurants, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('id,name')
    .eq('owner_id', req.user.id);
  if (restaurantError) throw restaurantError;
  if (!restaurants.length) return res.json([]);
  const { data: promotions, error } = await getSupabaseAdmin()
    .from('promotions')
    .select('*')
    .in('restaurant_id', restaurants.map(restaurant => restaurant.id))
    .order('created_at', { ascending: false });
  if (error) throw error;
  const nameById = new Map(restaurants.map(restaurant => [restaurant.id, { _id: restaurant.id, id: restaurant.id, name: restaurant.name }]));
  res.json(promotions.map(promotion => mapPromotion(promotion) && ({
    ...mapPromotion(promotion),
    restaurant: nameById.get(promotion.restaurant_id) || promotion.restaurant_id
  })));
}));

app.post('/api/owner/promotions', asyncRoute(async (req, res) => {
  const body = req.body;
  if (!validUuid(body.restaurantId)) return res.status(404).json({ message: 'Approved restaurant not found.' });
  const { data: restaurant, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('id')
    .eq('id', body.restaurantId)
    .eq('owner_id', req.user.id)
    .eq('verification_status', 'approved')
    .maybeSingle();
  if (restaurantError) throw restaurantError;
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
  const { data: promotion, error } = await getSupabaseAdmin()
    .from('promotions')
    .insert({
      restaurant_id: restaurant.id,
      owner_id: req.user.id,
      code,
      discount_type: discountType,
      discount_value: discountValue,
      minimum_order: minimumOrder,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      max_redemptions: maxRedemptions
    })
    .select('*')
    .single();
  if (error) throw error;
  res.status(201).json(mapPromotion(promotion));
}));

app.delete('/api/owner/promotions/:id', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid promotion id.' });
  const { data: promotion, error } = await getSupabaseAdmin()
    .from('promotions')
    .update({ is_active: false })
    .eq('id', req.params.id)
    .eq('owner_id', req.user.id)
    .select('*')
    .maybeSingle();
  if (error) throw error;
  if (!promotion) return res.status(404).json({ message: 'Promotion not found.' });
  res.json(mapPromotion(promotion));
}));

app.get('/api/owner/meal-bundles', asyncRoute(async (req, res) => {
  const { data: restaurants, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('id,name')
    .eq('owner_id', req.user.id);
  if (restaurantError) throw restaurantError;
  if (!restaurants.length) return res.json([]);
  const { data: bundles, error } = await getSupabaseAdmin()
    .from('meal_bundles')
    .select('*')
    .in('restaurant_id', restaurants.map(restaurant => restaurant.id))
    .order('created_at', { ascending: false });
  if (error) throw error;
  const nameById = new Map(restaurants.map(restaurant => [restaurant.id, { _id: restaurant.id, id: restaurant.id, name: restaurant.name }]));
  res.json(bundles.map(bundle => mapMealBundle(bundle, nameById.get(bundle.restaurant_id) || bundle.restaurant_id)));
}));

app.post('/api/owner/meal-bundles', asyncRoute(async (req, res) => {
  const body = req.body;
  const { data: restaurant, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('id')
    .eq('id', body.restaurantId)
    .eq('owner_id', req.user.id)
    .eq('verification_status', 'approved')
    .maybeSingle();
  if (restaurantError) throw restaurantError;
  const mealsIncluded = Number(body.mealsIncluded);
  const price = Number(body.price);
  const validityDays = Number(body.validityDays);
  if (!restaurant || !cleanString(body.name) || !Number.isInteger(mealsIncluded) || mealsIncluded < 2 ||
      mealsIncluded > 90 || !Number.isFinite(price) || price <= 0 ||
      !Number.isInteger(validityDays) || validityDays < 1 || validityDays > 365) {
    return res.status(400).json({ message: 'Provide an approved restaurant, bundle name, meal count, price, and validity period.' });
  }
  const { data: bundle, error } = await getSupabaseAdmin()
    .from('meal_bundles')
    .insert({
      restaurant_id: restaurant.id,
      owner_id: req.user.id,
      name: cleanString(body.name),
      description: cleanString(body.description),
      meals_included: mealsIncluded,
      price,
      validity_days: validityDays
    })
    .select('*')
    .single();
  if (error) throw error;
  res.status(201).json(mapMealBundle(bundle));
}));

app.get('/api/owner/restaurants/:id/dishes', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const { data: restaurant, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('id')
    .eq('id', req.params.id)
    .eq('owner_id', req.user.id)
    .maybeSingle();
  if (restaurantError) throw restaurantError;
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  const { data: dishes, error } = await getSupabaseAdmin()
    .from('dishes')
    .select('*')
    .eq('restaurant_id', restaurant.id)
    .order('name', { ascending: true });
  if (error) throw error;
  res.json(dishes.map(row => mapDish(row)));
}));

app.post('/api/owner/dishes', asyncRoute(async (req, res) => {
  const body = req.body;
  const price = Number(body.price);
  if (!validUuid(body.restaurantId) || !cleanString(body.name) || !Number.isFinite(price) || price < 0) {
    return res.status(400).json({ message: 'Dish name, restaurant, and a valid price are required.' });
  }
  const { data: restaurant, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('id')
    .eq('id', body.restaurantId)
    .eq('owner_id', req.user.id)
    .maybeSingle();
  if (restaurantError) throw restaurantError;
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  const { data: dish, error } = await getSupabaseAdmin()
    .from('dishes')
    .insert({
    restaurant_id: restaurant.id,
    name: cleanString(body.name),
    description: cleanString(body.description),
    ingredients: parseServiceAreas(body.ingredients),
    allergens: parseServiceAreas(body.allergens),
    dietary_tags: parseServiceAreas(body.dietaryTags),
    spice_level: body.spiceLevel || 'none',
    modifier_groups: Array.isArray(body.modifierGroups) ? body.modifierGroups : [],
    price,
    image: cleanString(body.image)
    })
    .select('*')
    .single();
  if (error) throw error;
  res.status(201).json(mapDish(dish));
}));

app.patch('/api/owner/dishes/:id', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid dish id.' });
  const body = req.body;
  const price = Number(body.price);
  if (!cleanString(body.name) || !Number.isFinite(price) || price < 0) {
    return res.status(400).json({ message: 'Dish name and a valid price are required.' });
  }
  const { data: restaurants, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('id')
    .eq('owner_id', req.user.id);
  if (restaurantError) throw restaurantError;
  const restaurantIds = restaurants.map(restaurant => restaurant.id);
  const { data: dishRow, error: dishError } = restaurantIds.length
    ? await getSupabaseAdmin().from('dishes').select('*').eq('id', req.params.id).in('restaurant_id', restaurantIds).maybeSingle()
    : { data: null, error: null };
  if (dishError) throw dishError;
  const currentDish = dishRow ? mapDish(dishRow) : null;
  if (!currentDish) return res.status(404).json({ message: 'Menu item not found.' });
  if (body.isAvailable === false && currentDish.isAvailable) {
    const [availableCount, restaurant] = await Promise.all([
      getSupabaseAdmin().from('dishes').select('id', { count: 'exact', head: true }).eq('restaurant_id', currentDish.restaurant).eq('is_available', true),
      getSupabaseAdmin().from('restaurants').select('is_published').eq('id', currentDish.restaurant).eq('owner_id', req.user.id).maybeSingle()
    ]);
    if (availableCount.error) throw availableCount.error;
    if (restaurant.error) throw restaurant.error;
    if (restaurant.data?.is_published && availableCount.count <= 1) {
      return res.status(409).json({ message: 'Unpublish this restaurant before pausing its last available menu item.' });
    }
  }
  const { data: updated, error } = await getSupabaseAdmin()
    .from('dishes')
    .update({
    name: cleanString(body.name),
    description: cleanString(body.description),
    ingredients: parseServiceAreas(body.ingredients),
    allergens: parseServiceAreas(body.allergens),
    dietary_tags: parseServiceAreas(body.dietaryTags),
    spice_level: body.spiceLevel || 'none',
    modifier_groups: Array.isArray(body.modifierGroups) ? body.modifierGroups : [],
    price,
    image: cleanString(body.image),
    is_available: body.isAvailable !== false
    })
    .eq('id', currentDish.id)
    .in('restaurant_id', restaurantIds)
    .select('*')
    .single();
  if (error) throw error;
  res.json(mapDish(updated));
}));

app.delete('/api/owner/dishes/:id', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid dish id.' });
  const { data: restaurants, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('id')
    .eq('owner_id', req.user.id);
  if (restaurantError) throw restaurantError;
  const restaurantIds = restaurants.map(restaurant => restaurant.id);
  const { data: dishRow, error: dishError } = restaurantIds.length
    ? await getSupabaseAdmin().from('dishes').select('*').eq('id', req.params.id).in('restaurant_id', restaurantIds).maybeSingle()
    : { data: null, error: null };
  if (dishError) throw dishError;
  const dish = dishRow ? mapDish(dishRow) : null;
  if (!dish) return res.status(404).json({ message: 'Menu item not found.' });
  if (dish.isAvailable) {
    const [availableCount, restaurant] = await Promise.all([
      getSupabaseAdmin().from('dishes').select('id', { count: 'exact', head: true }).eq('restaurant_id', dish.restaurant).eq('is_available', true),
      getSupabaseAdmin().from('restaurants').select('is_published').eq('id', dish.restaurant).eq('owner_id', req.user.id).maybeSingle()
    ]);
    if (availableCount.error) throw availableCount.error;
    if (restaurant.error) throw restaurant.error;
    if (restaurant.data?.is_published && availableCount.count <= 1) {
      return res.status(409).json({ message: 'Unpublish this restaurant before pausing its last available menu item.' });
    }
  }
  const { data: updated, error } = await getSupabaseAdmin()
    .from('dishes')
    .update({ is_available: false })
    .eq('id', dish.id)
    .in('restaurant_id', restaurantIds)
    .select('*')
    .single();
  if (error) throw error;
  res.json(mapDish(updated));
}));

app.get('/api/owner/orders', asyncRoute(async (req, res) => {
  const { data: restaurants, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('id,name')
    .eq('owner_id', req.user.id);
  if (restaurantError) throw restaurantError;
  const restaurantIds = restaurants.map(restaurant => restaurant.id);
  if (!restaurantIds.length) return res.json([]);
  const { data: orders, error } = await getSupabaseAdmin()
    .from('orders')
    .select('*')
    .in('restaurant_id', restaurantIds)
    .order('created_at', { ascending: false });
  if (error) throw error;
  if (!orders.length) return res.json([]);
  const userIds = [...new Set(orders.map(order => order.user_id))];
  const [usersResult] = await Promise.all([
    getSupabaseAdmin().from('users').select('id,first_name,last_name,phone,address').in('id', userIds)
  ]);
  if (usersResult.error) throw usersResult.error;
  const restaurantById = new Map(restaurants.map(restaurant => [restaurant.id, { _id: restaurant.id, id: restaurant.id, name: restaurant.name }]));
  const userById = new Map(usersResult.data.map(user => [user.id, {
    _id: user.id, id: user.id, firstName: user.first_name, lastName: user.last_name, phone: user.phone, address: user.address
  }]));
  res.json(orders.map(order => mapOrder(order, {
    user: userById.get(order.user_id) || order.user_id,
    restaurant: restaurantById.get(order.restaurant_id) || order.restaurant_id
  })));
}));

app.patch('/api/owner/orders/:id/status', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid order id.' });
  const status = req.body.status;
  if (!Object.hasOwn(orderTransitions, status)) return res.status(400).json({ message: 'Choose a valid order status.' });
  const { data: restaurants, error: restaurantError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('id,preparation_minutes')
    .eq('owner_id', req.user.id);
  if (restaurantError) throw restaurantError;
  const restaurantById = new Map(restaurants.map(restaurant => [restaurant.id, restaurant]));
  const { data: orderRow, error: orderError } = restaurants.length
    ? await getSupabaseAdmin().from('orders').select('*').eq('id', req.params.id).in('restaurant_id', [...restaurantById.keys()]).maybeSingle()
    : { data: null, error: null };
  if (orderError) throw orderError;
  const order = orderRow ? mapOrder(orderRow) : null;
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  if (status === order.status) return res.json(order);
  if (!orderTransitions[order.status]?.includes(status)) {
    return res.status(409).json({ message: 'That order status transition is not allowed.' });
  }
  if ((status === 'out for delivery' && order.fulfillmentMethod === 'pickup') || (status === 'ready for pickup' && order.fulfillmentMethod !== 'pickup')) {
    return res.status(409).json({ message: 'Choose the status that matches this order’s delivery or pickup method.' });
  }
  if (status === 'closed' && order.fulfillmentMethod === 'pickup') {
    return res.status(409).json({ message: 'Enter the student’s pickup code to confirm this handoff.' });
  }
  if (['out for delivery', 'ready for pickup', 'closed'].includes(status) && order.payment.method === 'sslcommerz' && order.payment.status !== 'paid') {
    return res.status(409).json({ message: 'An online-payment order cannot be dispatched or delivered until the payment is verified.' });
  }
  if (status === 'closed' && order.payment.method === 'cod' && order.payment.status !== 'paid') {
    return res.status(409).json({ message: 'Confirm cash collection before marking this order delivered.' });
  }
  if (status === 'rejected' && order.payment.status === 'paid') {
    return res.status(409).json({ message: 'This order has a verified payment. Resolve its refund before cancelling it.' });
  }
  const previousStatus = order.status;
  const updates = {
    status,
    status_history: [
      ...order.statusHistory,
      { status, note: cleanString(req.body.note), changedAt: new Date().toISOString() }
    ]
  };
  if (status === 'rejected' && order.payment.status === 'pending') updates.payment_status = 'cancelled';
  let estimatedReadyAt = order.estimatedReadyAt;
  if (status === 'in process') {
    const suppliedEta = req.body.estimatedReadyAt ? new Date(req.body.estimatedReadyAt) : null;
    if (suppliedEta && (!Number.isFinite(suppliedEta.getTime()) || suppliedEta <= new Date())) {
      return res.status(400).json({ message: 'Choose a preparation estimate in the future.' });
    }
    estimatedReadyAt = suppliedEta || (order.scheduledFor ? new Date(order.scheduledFor) : null) ||
      new Date(Date.now() + (restaurantById.get(order.restaurant)?.preparation_minutes || 30) * 60 * 1000);
    updates.estimated_ready_at = estimatedReadyAt.toISOString();
  }
  const { data: updatedRow, error: updateError } = await getSupabaseAdmin()
    .from('orders')
    .update(updates)
    .eq('id', order.id)
    .eq('status', previousStatus)
    .select('*')
    .maybeSingle();
  if (updateError) throw updateError;
  if (!updatedRow) return res.status(409).json({ message: 'This order changed at the same time. Refresh and try again.' });
  const updatedOrder = mapOrder(updatedRow);
  if (status === 'closed') {
    await awardLoyaltyPoints(updatedOrder);
    await awardReferralReward(updatedOrder);
    await consumeRewardCoupon(updatedOrder);
  }
  if (status === 'rejected') {
    await refundRedeemedPoints(updatedOrder);
    await releasePromotionRedemption(updatedOrder);
    await releaseWelcomeDiscountOrder(updatedOrder);
    await releaseRewardCoupon(updatedOrder);
  }
  const detail = {
    'in process': 'The restaurant accepted your order and is preparing it.',
    'out for delivery': 'Your restaurant has sent your order out for delivery.',
    'ready for pickup': `Your food is ready for pickup at ${updatedOrder.pickupPoint}. Show pickup code ${updatedOrder.pickupCode} to the restaurant when you collect it.`,
    closed: updatedOrder.fulfillmentMethod === 'pickup' ? 'Your order has been handed over at the restaurant.' : 'Your order has been delivered.',
    rejected: 'The restaurant could not complete your order.'
  }[status] || 'Your order status was updated.';
  if (previousStatus !== status) {
    const kind = status === 'ready for pickup' ? 'ready_for_pickup' : 'order_status';
    await saveOrderNotification(updatedOrder, kind, status === 'ready for pickup' ? 'Your food is ready for pickup' : 'Your order was updated', detail);
    notifyCustomerByEmail(updatedOrder, status === 'ready for pickup' ? 'Your HostelMania food is ready for pickup' : 'Your HostelMania order status changed', detail);
  }
  await publishOrderUpdateSafely(updatedOrder);
  res.json(updatedOrder);
}));

async function confirmCodPaymentReceived(orderId, ownerId = null) {
  const client = getSupabaseAdmin();
  const { data: row, error } = await client.from('orders').select('*').eq('id', orderId).maybeSingle();
  if (error) throw error;
  if (!row) return { error: 'not_found' };
  if (ownerId) {
    const { data: restaurant, error: restaurantError } = await client.from('restaurants')
      .select('id').eq('id', row.restaurant_id).eq('owner_id', ownerId).maybeSingle();
    if (restaurantError) throw restaurantError;
    if (!restaurant) return { error: 'not_found' };
  }
  if (row.payment_method !== 'cod') return { error: 'not_cod' };
  if (row.payment_status === 'paid') return { order: mapOrder(row), alreadyPaid: true };
  const collectionStatus = row.fulfillment_method === 'pickup' ? 'ready for pickup' : 'out for delivery';
  if (row.status !== collectionStatus || row.payment_status !== 'pending') return { error: 'not_collectible' };
  const { data: updated, error: updateError } = await client.from('orders')
    .update({ payment_status: 'paid', paid_at: new Date().toISOString() })
    .eq('id', row.id).eq('status', collectionStatus).eq('payment_method', 'cod').eq('payment_status', 'pending')
    .select('*').maybeSingle();
  if (updateError) throw updateError;
  if (!updated) return { error: 'changed' };
  const order = mapOrder(updated);
  const message = `Cash on delivery payment of ৳${Number(order.total).toFixed(2)} has been recorded as received.`;
  await saveOrderNotification(order, 'payment_received', 'Cash payment received', message);
  await publishOrderUpdateSafely(order);
  notifyCustomerByEmail(order, 'Cash received for your HostelMania order', message);
  return { order };
}

app.patch('/api/owner/orders/:id/cod-payment', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid order id.' });
  const result = await confirmCodPaymentReceived(req.params.id, req.user.id);
  if (result.error === 'not_found') return res.status(404).json({ message: 'Order not found.' });
  if (result.error === 'not_cod') return res.status(409).json({ message: 'This order does not use cash on delivery.' });
  if (result.error === 'not_collectible') return res.status(409).json({ message: 'Cash can be recorded when the order is ready for pickup or out for delivery.' });
  if (result.error === 'changed') return res.status(409).json({ message: 'This order changed at the same time. Refresh and try again.' });
  return res.json(result.order);
}));

async function confirmPickupHandoff(orderId, suppliedCode, ownerId = null) {
  const client = getSupabaseAdmin();
  const { data: row, error } = await client.from('orders').select('*').eq('id', orderId).maybeSingle();
  if (error) throw error;
  if (!row) return { error: 'not_found' };
  if (ownerId) {
    const { data: restaurant, error: restaurantError } = await client.from('restaurants')
      .select('id').eq('id', row.restaurant_id).eq('owner_id', ownerId).maybeSingle();
    if (restaurantError) throw restaurantError;
    if (!restaurant) return { error: 'not_found' };
  }
  const code = cleanString(suppliedCode).toUpperCase();
  if (row.fulfillment_method === 'pickup' && row.status === 'closed' && row.payment_status === 'paid' && code && code === row.pickup_code) {
    return { order: mapOrder(row), alreadyComplete: true };
  }
  const handoffIssue = pickupHandoffIssue(row, code);
  if (handoffIssue) return { error: handoffIssue };
  const statusHistory = [...(Array.isArray(row.status_history) ? row.status_history : []), {
    status: 'closed', note: 'Pickup code verified and order handed over.', changedAt: new Date().toISOString()
  }];
  const { data: updated, error: updateError } = await client.from('orders')
    .update({ status: 'closed', status_history: statusHistory })
    .eq('id', row.id).eq('status', 'ready for pickup').eq('fulfillment_method', 'pickup')
    .eq('pickup_code', code).eq('payment_status', 'paid')
    .select('*').maybeSingle();
  if (updateError) throw updateError;
  if (!updated) return { error: 'changed' };
  const order = mapOrder(updated);
  await awardLoyaltyPoints(order);
  await awardReferralReward(order);
  await consumeRewardCoupon(order);
  const message = 'Your pickup code was verified and your order was handed over.';
  await saveOrderNotification(order, 'order_status', 'Order collected', message);
  await publishOrderUpdateSafely(order);
  notifyCustomerByEmail(order, 'Your HostelMania order was collected', message);
  return { order };
}

app.post('/api/owner/orders/:id/pickup-handoff', pickupHandoffLimiter, asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid order id.' });
  const result = await confirmPickupHandoff(req.params.id, req.body.code, req.user.id);
  if (result.error === 'not_found') return res.status(404).json({ message: 'Order not found.' });
  if (result.error === 'not_pickup') return res.status(409).json({ message: 'This order is not a pickup order.' });
  if (result.error === 'not_ready') return res.status(409).json({ message: 'This order is not ready for pickup.' });
  if (result.error === 'invalid_code') return res.status(400).json({ message: 'That pickup code does not match this order.' });
  if (result.error === 'payment_required') return res.status(409).json({ message: 'Record payment before completing the pickup handoff.' });
  if (result.error === 'changed') return res.status(409).json({ message: 'This order changed at the same time. Refresh and try again.' });
  return res.json(result.order);
}));

app.post('/api/orders', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const order = await createOrderForUser(req.user, req.body, 'cod');
  const message = 'Your order has been received and the restaurant will prepare it shortly.';
  notifyCustomerByEmail(order, 'We received your HostelMania order', message);
  return res.status(201).json(order);
}));

app.post('/api/payments/sslcommerz', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const config = getSslCommerzConfig();
  const order = await createOrderForUser(req.user, req.body, 'sslcommerz');
  try {
    const session = await createSslCommerzSession({ order, user: req.user, config });
    return res.status(201).json({ orderId: order.id, gatewayUrl: session.gatewayUrl });
  } catch (error) {
    const updatedOrder = {
      ...order,
      status: 'rejected',
      payment: { ...order.payment, status: 'failed' },
      statusHistory: [
        ...order.statusHistory,
        { status: 'rejected', note: 'Online payment checkout could not be started.', changedAt: new Date().toISOString() }
      ]
    };
    const { error: updateError } = await getSupabaseAdmin()
      .from('orders')
      .update({
        status: 'rejected',
        payment_status: 'failed',
        status_history: updatedOrder.statusHistory
      })
      .eq('id', order.id)
      .eq('payment_status', 'pending');
    if (updateError) throw updateError;
    await refundRedeemedPoints(updatedOrder);
    await releasePromotionRedemption(updatedOrder);
    await releaseWelcomeDiscountOrder(updatedOrder);
    await releaseRewardCoupon(updatedOrder);
    await publishOrderUpdateToParticipants(updatedOrder);
    throw error;
  }
}));

async function verifyPaymentCallback(req, res, next, responseMode) {
  try {
    const tranId = cleanString(req.body.tran_id);
    if (!tranId) throw new PaymentGatewayError('Payment callback is missing its order reference.', 400);
    const { data: row, error: orderError } = await getSupabaseAdmin()
      .from('orders')
      .select('*')
      .eq('gateway_tran_id', tranId)
      .maybeSingle();
    if (orderError) throw orderError;
    const order = row ? mapOrder(row) : null;
    if (!order) throw new PaymentGatewayError('Payment order was not found.', 404);
    if (order.payment.status !== 'paid') {
      const valId = cleanString(req.body.val_id);
      const config = getSslCommerzConfig();
      const result = await validateSslCommerzPayment(valId, config);
      if (!matchesSslCommerzPayment(result, { tranId: order.payment.gatewayTranId, amount: order.total })) {
        throw new PaymentGatewayError('The payment could not be verified.', 400);
      }
      const { data: updatedRow, error: updateError } = await getSupabaseAdmin()
        .from('orders')
        .update({
          payment_status: 'paid',
          gateway_val_id: valId,
          paid_at: new Date().toISOString(),
          status_history: [
            ...order.statusHistory,
            { status: order.status, note: 'Payment verified by the provider.', changedAt: new Date().toISOString() }
          ]
        })
        .eq('id', order.id)
        .neq('payment_status', 'paid')
        .select('*')
        .maybeSingle();
      if (updateError) throw updateError;
      if (updatedRow) {
        const updated = mapOrder(updatedRow);
        await saveOrderNotification(updated, 'payment_received', 'Payment received', 'Your online payment was verified successfully.');
        await publishOrderUpdateSafely(updated);
        notifyCustomerByEmail(updated, 'Payment received for your HostelMania order', 'Your online payment was verified successfully.');
      }
    }
    if (responseMode === 'ipn') return res.status(200).send('OK');
    const clientUrl = new URL('/payment/result?status=success', clientOrigin);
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
    const { data: row, error: orderError } = await getSupabaseAdmin()
      .from('orders')
      .select('*')
      .eq('gateway_tran_id', tranId)
      .maybeSingle();
    if (orderError) throw orderError;
    let order = row ? mapOrder(row) : null;
    if (!order) throw new PaymentGatewayError('Payment order was not found.', 404);
    if (order.payment.status === 'pending') {
      const statusHistory = [
        ...order.statusHistory,
        {
          status: 'rejected',
          note: finalStatus === 'cancelled' ? 'Online payment was cancelled.' : 'Online payment failed.',
          changedAt: new Date().toISOString()
        }
      ];
      const { data: updatedRow, error: updateError } = await getSupabaseAdmin()
        .from('orders')
        .update({ payment_status: finalStatus, status: 'rejected', status_history: statusHistory })
        .eq('id', order.id)
        .eq('payment_status', 'pending')
        .select('*')
        .maybeSingle();
      if (updateError) throw updateError;
      if (updatedRow) {
        order = mapOrder(updatedRow);
      } else {
        const { data: current, error } = await getSupabaseAdmin().from('orders').select('*').eq('id', order.id).single();
        if (error) throw error;
        order = mapOrder(current);
      }
      await refundRedeemedPoints(order);
      await releasePromotionRedemption(order);
      await releaseWelcomeDiscountOrder(order);
      await releaseRewardCoupon(order);
      await saveOrderNotification(order, 'order_status', 'Payment not completed', 'The online payment did not complete and the order was cancelled.');
      await publishOrderUpdateSafely(order);
      notifyCustomerByEmail(order, 'Your HostelMania payment was not completed', 'The online payment did not complete and the order was cancelled.');
    }
    const clientUrl = new URL('/payment/result', clientOrigin);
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
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid order id.' });
  const { data: row, error: orderError } = await getSupabaseAdmin()
    .from('orders')
    .select('*')
    .eq('id', req.params.id)
    .eq('user_id', req.user.id)
    .maybeSingle();
  if (orderError) throw orderError;
  const order = row ? mapOrder(row) : null;
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  if (order.status !== 'closed') return res.status(409).json({ message: 'You can review an order after it has been delivered.' });
  const rating = Number(req.body.rating);
  const comment = cleanString(req.body.comment);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5 || comment.length > 1000) {
    return res.status(400).json({ message: 'Choose a rating from 1 to 5 and keep your comment under 1,000 characters.' });
  }
  const { data: review, error } = await getSupabaseAdmin()
    .from('reviews')
    .insert({
      user_id: req.user.id,
      order_id: order.id,
      restaurant_id: order.restaurant,
      rating,
      comment
    })
    .select('*')
    .single();
  if (error) throw error;
  res.status(201).json(mapReview(review));
}));

app.patch('/api/orders/:id/cancel', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid order id.' });
  const { data: row, error: orderError } = await getSupabaseAdmin()
    .from('orders')
    .select('*')
    .eq('id', req.params.id)
    .eq('user_id', req.user.id)
    .maybeSingle();
  if (orderError) throw orderError;
  const order = row ? mapOrder(row) : null;
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  if (order.status !== 'pending') return res.status(409).json({ message: 'Only orders that have not been dispatched can be cancelled.' });
  const statusHistory = [
    ...order.statusHistory,
    { status: 'rejected', note: 'Cancelled by customer.', changedAt: new Date().toISOString() }
  ];
  const { data: updatedRow, error } = await getSupabaseAdmin()
    .from('orders')
    .update({
      status: 'rejected',
      payment_status: order.payment.status === 'pending' ? 'cancelled' : order.payment.status,
      status_history: statusHistory
    })
    .eq('id', order.id)
    .eq('user_id', req.user.id)
    .eq('status', 'pending')
    .select('*')
    .maybeSingle();
  if (error) throw error;
  if (!updatedRow) return res.status(409).json({ message: 'Only orders that have not been dispatched can be cancelled.' });
  const updatedOrder = mapOrder(updatedRow);
  await refundRedeemedPoints(updatedOrder);
  await releasePromotionRedemption(updatedOrder);
  await releaseWelcomeDiscountOrder(updatedOrder);
  await releaseRewardCoupon(updatedOrder);
  const message = 'Your order was cancelled and any reserved reward points were restored.';
  await saveOrderNotification(updatedOrder, 'order_status', 'Order cancelled', message);
  await publishOrderUpdateSafely(updatedOrder);
  notifyCustomerByEmail(updatedOrder, 'Your HostelMania order was cancelled', message);
  return res.json(updatedOrder);
}));

app.use('/api/admin', requireUser, requireAdmin);

app.get('/api/admin/dashboard', asyncRoute(async (req, res) => {
  const { data, error } = await getSupabaseAdmin().rpc('get_admin_dashboard_stats');
  if (error) throw error;
  res.json({
    restaurants: Number(data.restaurants),
    dishes: Number(data.dishes),
    customers: Number(data.customers),
    owners: Number(data.owners),
    orders: Number(data.orders),
    revenue: Number(data.revenue),
    pendingVerification: Number(data.pendingVerification),
    openReports: Number(data.openReports)
  });
}));

app.get('/api/admin/settings/referrals', asyncRoute(async (req, res) => {
  const { data, error } = await getSupabaseAdmin()
    .from('platform_settings')
    .select('value')
    .eq('key', 'referralRewardPoints')
    .maybeSingle();
  if (error) throw error;
  res.json({ rewardPoints: Number(data?.value || 0) });
}));

app.put('/api/admin/settings/referrals', asyncRoute(async (req, res) => {
  const rewardPoints = Number(req.body.rewardPoints);
  if (!Number.isInteger(rewardPoints) || rewardPoints < 0 || rewardPoints > 10000) {
    return res.status(400).json({ message: 'Referral reward must be a whole number from 0 to 10,000 points.' });
  }
  const { data, error } = await getSupabaseAdmin()
    .from('platform_settings')
    .upsert({ key: 'referralRewardPoints', value: rewardPoints }, { onConflict: 'key' })
    .select('value')
    .single();
  if (error) throw error;
  res.json({ rewardPoints: Number(data.value) });
}));

app.get('/api/admin/users', asyncRoute(async (req, res) => {
  const { data, error } = await getSupabaseAdmin()
    .from('users')
    .select('*')
    .in('role', [...studentRoles, 'restaurant_owner', 'admin'])
    .order('created_at', { ascending: false });
  if (error) throw error;
  res.json(data.map(mapProfile));
}));

app.patch('/api/admin/users/:id', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid user id.' });
  const updates = {};
  if (req.body.role !== undefined) {
    if (!req.user.isSuperAdmin) return res.status(403).json({ message: 'Only the HostelMania owner can change administrator access.' });
    if (!['student', 'restaurant_owner', 'admin'].includes(req.body.role)) return res.status(400).json({ message: 'Choose a valid account role.' });
    updates.role = req.body.role;
  }
  if (typeof req.body.isActive === 'boolean') updates.is_active = req.body.isActive;
  for (const field of ['firstName', 'lastName', 'phone', 'address']) {
    if (typeof req.body[field] === 'string') updates[field.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)] = cleanString(req.body[field]);
  }
  if (typeof req.body.email === 'string') {
    const email = cleanString(req.body.email).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ message: 'Enter a valid email address.' });
    updates.email = email;
  }
  if (!Object.keys(updates).length) return res.status(400).json({ message: 'Provide account details to update.' });
  const client = getSupabaseAdmin();
  const { data: current, error: currentError } = await client
    .from('users')
    .select('*')
    .eq('id', req.params.id)
    .in('role', [...studentRoles, 'restaurant_owner', 'admin'])
    .maybeSingle();
  if (currentError) throw currentError;
  if (!current) return res.status(404).json({ message: 'Account not found.' });
  if (current.is_super_admin && ((updates.role && updates.role !== 'admin') || updates.is_active === false)) {
    return res.status(403).json({ message: 'The owner account cannot be demoted or paused.' });
  }
  if (updates.email && updates.email !== current.email) {
    const { error: authError } = await client.auth.admin.updateUserById(current.id, {
      email: updates.email,
      email_confirm: true
    });
    if (authError) throw authError;
  }
  const { data: user, error } = await client
    .from('users')
    .update(updates)
    .eq('id', req.params.id)
    .select('*')
    .maybeSingle();
  if (error) throw error;
  if (!user) return res.status(404).json({ message: 'Account not found.' });
  res.json(publicUser(profileFromRow(user)));
}));

app.delete('/api/admin/users/:id', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid user id.' });
  const client = getSupabaseAdmin();
  const { data: user, error: userError } = await client
    .from('users')
    .select('id')
    .eq('id', req.params.id)
    .in('role', studentRoles)
    .maybeSingle();
  if (userError) throw userError;
  if (!user) return res.status(404).json({ message: 'Student account not found.' });
  const { count, error: orderError } = await client
    .from('orders')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', user.id);
  if (orderError) throw orderError;
  if (count) return res.status(409).json({ message: 'This account has order history and cannot be deleted.' });
  const { error } = await client.auth.admin.deleteUser(user.id);
  if (error) throw error;
  res.status(204).end();
}));

app.get('/api/admin/categories', asyncRoute(async (req, res) => {
  const { data, error } = await getSupabaseAdmin().from('categories').select('*').order('name', { ascending: true });
  if (error) throw error;
  res.json(data.map(mapCategory));
}));
app.post('/api/admin/categories', asyncRoute(async (req, res) => {
  const name = cleanString(req.body.name);
  if (!name) return res.status(400).json({ message: 'Category name is required.' });
  const { data, error } = await getSupabaseAdmin().from('categories').insert({ name }).select('*').single();
  if (error) throw error;
  res.status(201).json(mapCategory(data));
}));
app.patch('/api/admin/categories/:id', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid category id.' });
  const { data: category, error } = await getSupabaseAdmin()
    .from('categories')
    .update({ name: cleanString(req.body.name) })
    .eq('id', req.params.id)
    .select('*')
    .maybeSingle();
  if (error) throw error;
  if (!category) return res.status(404).json({ message: 'Category not found.' });
  res.json(mapCategory(category));
}));
app.delete('/api/admin/categories/:id', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid category id.' });
  const { data: used, error: usageError } = await getSupabaseAdmin()
    .from('restaurants')
    .select('id')
    .eq('category_id', req.params.id)
    .limit(1)
    .maybeSingle();
  if (usageError) throw usageError;
  if (used) return res.status(409).json({ message: 'Move or delete its restaurants before removing this category.' });
  const { data: category, error } = await getSupabaseAdmin()
    .from('categories')
    .delete()
    .eq('id', req.params.id)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  if (!category) return res.status(404).json({ message: 'Category not found.' });
  res.status(204).end();
}));

app.get('/api/admin/restaurants', asyncRoute(async (req, res) => {
  const { data: restaurants, error } = await getSupabaseAdmin()
    .from('restaurants')
    .select('*,category:categories(*),owner:users!restaurants_owner_id_fkey(id,first_name,last_name,email)')
    .order('name', { ascending: true });
  if (error) throw error;
  res.json(restaurants.map(restaurant => mapRestaurant(
    restaurant,
    restaurant.category ? mapCategory(restaurant.category) : null
  )));
}));
app.patch('/api/admin/restaurants/:id/verification', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const status = req.body.status;
  if (!['approved', 'rejected', 'pending'].includes(status)) return res.status(400).json({ message: 'Choose a valid verification status.' });
  const { data: restaurant, error } = await getSupabaseAdmin()
    .from('restaurants')
    .update({
      verification_status: status,
      verification_note: cleanString(req.body.note),
      ...(status === 'rejected' ? { is_published: false } : {})
    })
    .eq('id', req.params.id)
    .not('owner_id', 'is', null)
    .select('*,owner:users!restaurants_owner_id_fkey(id,first_name,last_name,email)')
    .maybeSingle();
  if (error) throw error;
  if (!restaurant) return res.status(404).json({ message: 'Owner-managed restaurant not found.' });
  res.json(mapRestaurant(restaurant));
}));

app.get('/api/admin/review-reports', asyncRoute(async (req, res) => {
  const { data: reports, error } = await getSupabaseAdmin()
    .from('review_reports')
    .select('*,review:reviews(id,rating,comment,restaurant_id),reporter:users!review_reports_reporter_id_fkey(id,first_name,last_name,email)')
    .order('created_at', { ascending: false });
  if (error) throw error;
  res.json(reports.map(report => ({
    _id: report.id,
    id: report.id,
    review: report.review ? {
      _id: report.review.id,
      id: report.review.id,
      rating: report.review.rating,
      comment: report.review.comment,
      restaurant: report.review.restaurant_id
    } : report.review_id,
    reporter: report.reporter ? {
      _id: report.reporter.id,
      id: report.reporter.id,
      firstName: report.reporter.first_name,
      lastName: report.reporter.last_name,
      email: report.reporter.email
    } : report.reporter_id,
    reason: report.reason,
    status: report.status,
    adminNote: report.admin_note,
    createdAt: report.created_at,
    updatedAt: report.updated_at
  })));
}));

app.patch('/api/admin/review-reports/:id', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid report id.' });
  const status = req.body.status;
  if (!['resolved', 'dismissed'].includes(status)) return res.status(400).json({ message: 'Choose resolved or dismissed.' });
  const { data: report, error } = await getSupabaseAdmin()
    .from('review_reports')
    .update({ status, admin_note: cleanString(req.body.adminNote) })
    .eq('id', req.params.id)
    .select('*')
    .maybeSingle();
  if (error) throw error;
  if (!report) return res.status(404).json({ message: 'Review report not found.' });
  res.json({
    _id: report.id,
    id: report.id,
    review: report.review_id,
    reporter: report.reporter_id,
    reason: report.reason,
    status: report.status,
    adminNote: report.admin_note,
    createdAt: report.created_at,
    updatedAt: report.updated_at
  });
}));
app.post('/api/admin/restaurants', asyncRoute(async (req, res) => {
  const body = req.body;
  if (!cleanString(body.name) || !validUuid(body.category) || !cleanString(body.address)) return res.status(400).json({ message: 'Restaurant name, category, and address are required.' });
  const { data: restaurant, error } = await getSupabaseAdmin()
    .from('restaurants')
    .insert({
    category_id: body.category, name: cleanString(body.name), email: cleanString(body.email),
    phone: cleanString(body.phone), website: cleanString(body.website),
    opening_hours: cleanString(body.openingHours), closing_hours: cleanString(body.closingHours),
    opening_days: cleanString(body.openingDays), address: cleanString(body.address),
    service_areas: parseServiceAreas(body.serviceAreas), pickup_points: parseServiceAreas(body.pickupPoints),
    minimum_order: Number(body.minimumOrder || 0), delivery_fee: Number(body.deliveryFee || 0),
    preparation_minutes: Number(body.preparationMinutes || 30), image: cleanString(body.image),
    is_active: body.isActive !== false, is_published: body.isPublished !== false
    })
    .select('*,category:categories(*)')
    .single();
  if (error) throw error;
  res.status(201).json(mapRestaurant(restaurant, restaurant.category ? mapCategory(restaurant.category) : null));
}));
app.patch('/api/admin/restaurants/:id', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const body = req.body;
  if (body.category !== undefined && !validUuid(body.category)) return res.status(400).json({ message: 'Choose a valid category.' });
  const { data: restaurant, error } = await getSupabaseAdmin()
    .from('restaurants')
    .update({
    ...(body.category !== undefined ? { category_id: body.category } : {}),
    name: cleanString(body.name), email: cleanString(body.email),
    phone: cleanString(body.phone), website: cleanString(body.website),
    opening_hours: cleanString(body.openingHours), closing_hours: cleanString(body.closingHours),
    opening_days: cleanString(body.openingDays), address: cleanString(body.address),
    service_areas: parseServiceAreas(body.serviceAreas), pickup_points: parseServiceAreas(body.pickupPoints),
    minimum_order: Number(body.minimumOrder || 0), delivery_fee: Number(body.deliveryFee || 0),
    preparation_minutes: Number(body.preparationMinutes || 30), image: cleanString(body.image),
    ...(typeof body.isAcceptingOrders === 'boolean' ? { is_accepting_orders: body.isAcceptingOrders } : {}),
    ...(typeof body.isActive === 'boolean' ? { is_active: body.isActive } : {}),
    ...(typeof body.isPublished === 'boolean' ? { is_published: body.isPublished } : {})
    })
    .eq('id', req.params.id)
    .select('*,category:categories(*)')
    .maybeSingle();
  if (error) throw error;
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  res.json(mapRestaurant(restaurant, restaurant.category ? mapCategory(restaurant.category) : null));
}));
app.delete('/api/admin/restaurants/:id', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid restaurant id.' });
  const client = getSupabaseAdmin();
  const [{ data: order, error: orderError }, { data: groupOrder, error: groupOrderError }] = await Promise.all([
    client.from('orders').select('id').eq('restaurant_id', req.params.id).limit(1).maybeSingle(),
    client.from('group_orders').select('id').eq('restaurant_id', req.params.id).limit(1).maybeSingle()
  ]);
  if (orderError) throw orderError;
  if (groupOrderError) throw groupOrderError;
  if (order) return res.status(409).json({ message: 'This restaurant has order history and cannot be deleted.' });
  if (groupOrder) return res.status(409).json({ message: 'This restaurant has group orders and cannot be deleted. Resolve those group orders first.' });
  const { data: restaurant, error } = await client
    .from('restaurants')
    .delete()
    .eq('id', req.params.id)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  if (!restaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  res.status(204).end();
}));

app.get('/api/admin/dishes', asyncRoute(async (req, res) => {
  const { data: dishes, error } = await getSupabaseAdmin()
    .from('dishes')
    .select('*,restaurant:restaurants(id,name)')
    .order('name', { ascending: true });
  if (error) throw error;
  res.json(dishes.map(dish => mapDish(dish, dish.restaurant ? {
    _id: dish.restaurant.id,
    id: dish.restaurant.id,
    name: dish.restaurant.name
  } : dish.restaurant_id)));
}));
app.post('/api/admin/dishes', asyncRoute(async (req, res) => {
  const body = req.body;
  const price = Number(body.price);
  if (!cleanString(body.name) || !validUuid(body.restaurant) || !Number.isFinite(price) || price < 0) return res.status(400).json({ message: 'Dish name, restaurant, and a valid price are required.' });
  const { data: dish, error } = await getSupabaseAdmin()
    .from('dishes')
    .insert({
      restaurant_id: body.restaurant,
      name: cleanString(body.name),
      description: cleanString(body.description),
      ingredients: parseServiceAreas(body.ingredients),
      allergens: parseServiceAreas(body.allergens),
      dietary_tags: parseServiceAreas(body.dietaryTags),
      spice_level: body.spiceLevel || 'none',
      modifier_groups: Array.isArray(body.modifierGroups) ? body.modifierGroups : [],
      price,
      image: cleanString(body.image)
    })
    .select('*,restaurant:restaurants(id,name)')
    .single();
  if (error) throw error;
  res.status(201).json(mapDish(dish, dish.restaurant ? {
    _id: dish.restaurant.id,
    id: dish.restaurant.id,
    name: dish.restaurant.name
  } : dish.restaurant_id));
}));
app.patch('/api/admin/dishes/:id', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid dish id.' });
  const body = req.body;
  if (body.restaurant !== undefined && !validUuid(body.restaurant)) return res.status(400).json({ message: 'Choose a valid restaurant.' });
  const price = Number(body.price);
  if (body.price !== undefined && (!Number.isFinite(price) || price < 0)) return res.status(400).json({ message: 'Enter a valid dish price.' });
  const { data: dish, error } = await getSupabaseAdmin()
    .from('dishes')
    .update({
      ...(body.restaurant !== undefined ? { restaurant_id: body.restaurant } : {}),
      ...(body.name !== undefined ? { name: cleanString(body.name) } : {}),
      ...(body.description !== undefined ? { description: cleanString(body.description) } : {}),
      ...(body.ingredients !== undefined ? { ingredients: parseServiceAreas(body.ingredients) } : {}),
      ...(body.allergens !== undefined ? { allergens: parseServiceAreas(body.allergens) } : {}),
      ...(body.dietaryTags !== undefined ? { dietary_tags: parseServiceAreas(body.dietaryTags) } : {}),
      ...(body.spiceLevel !== undefined ? { spice_level: body.spiceLevel } : {}),
      ...(body.modifierGroups !== undefined ? { modifier_groups: Array.isArray(body.modifierGroups) ? body.modifierGroups : [] } : {}),
      ...(body.price !== undefined ? { price } : {}),
      ...(body.image !== undefined ? { image: cleanString(body.image) } : {}),
      ...(typeof body.isAvailable === 'boolean' ? { is_available: body.isAvailable } : {})
    })
    .eq('id', req.params.id)
    .select('*,restaurant:restaurants(id,name)')
    .maybeSingle();
  if (error) throw error;
  if (!dish) return res.status(404).json({ message: 'Dish not found.' });
  res.json(mapDish(dish, dish.restaurant ? {
    _id: dish.restaurant.id,
    id: dish.restaurant.id,
    name: dish.restaurant.name
  } : dish.restaurant_id));
}));
app.delete('/api/admin/dishes/:id', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid dish id.' });
  const { data: dish, error } = await getSupabaseAdmin()
    .from('dishes')
    .delete()
    .eq('id', req.params.id)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  if (!dish) return res.status(404).json({ message: 'Dish not found.' });
  res.status(204).end();
}));

app.get('/api/admin/orders', asyncRoute(async (req, res) => {
  const { data: orders, error } = await getSupabaseAdmin()
    .from('orders')
    .select('*,user:users!orders_user_id_fkey(id,username,first_name,last_name,email,phone,address),restaurant:restaurants(id,name)')
    .order('created_at', { ascending: false });
  if (error) throw error;
  res.json(orders.map(order => mapOrder(order, {
    user: order.user ? {
      _id: order.user.id,
      id: order.user.id,
      username: order.user.username,
      firstName: order.user.first_name,
      lastName: order.user.last_name,
      email: order.user.email,
      phone: order.user.phone,
      address: order.user.address
    } : order.user_id,
    restaurant: order.restaurant ? {
      _id: order.restaurant.id,
      id: order.restaurant.id,
      name: order.restaurant.name
    } : order.restaurant_id
  })));
}));
app.patch('/api/admin/orders/:id', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid order id.' });
  const status = req.body.status;
  if (!Object.hasOwn(orderTransitions, status)) return res.status(400).json({ message: 'Choose a valid order status.' });
  const { data: row, error: readError } = await getSupabaseAdmin().from('orders').select('*').eq('id', req.params.id).maybeSingle();
  if (readError) throw readError;
  if (!row) return res.status(404).json({ message: 'Order not found.' });
  const order = mapOrder(row);
  if (['out for delivery', 'closed'].includes(status) && order.payment.method === 'sslcommerz' && order.payment.status !== 'paid') {
    return res.status(409).json({ message: 'An online-payment order cannot be dispatched or delivered until the payment is verified.' });
  }
  if ((status === 'out for delivery' && order.fulfillmentMethod === 'pickup') || (status === 'ready for pickup' && order.fulfillmentMethod !== 'pickup')) {
    return res.status(409).json({ message: 'Choose the status that matches this order’s delivery or pickup method.' });
  }
  if (status === 'closed' && order.fulfillmentMethod === 'pickup') {
    return res.status(409).json({ message: 'Enter the student’s pickup code to confirm this handoff.' });
  }
  if (status === 'ready for pickup' && order.payment.method === 'sslcommerz' && order.payment.status !== 'paid') {
    return res.status(409).json({ message: 'An online-payment order cannot be marked ready until payment is verified.' });
  }
  if (status === 'closed' && order.payment.method === 'cod' && order.payment.status !== 'paid') {
    return res.status(409).json({ message: 'Confirm cash collection before marking this order delivered.' });
  }
  if (status === 'rejected' && order.payment.status === 'paid') {
    return res.status(409).json({ message: 'This order has a verified payment. Resolve its refund before cancelling it.' });
  }
  const previousStatus = order.status;
  if (previousStatus !== status && !orderTransitions[previousStatus]?.includes(status)) {
    return res.status(409).json({ message: 'That order status transition is not allowed.' });
  }
  const statusHistory = order.statusHistory || [];
  if (previousStatus !== status) statusHistory.push({ status, note: cleanString(req.body.note), changedAt: new Date().toISOString() });
  const paymentStatus = status === 'rejected' && order.payment.status === 'pending' ? 'cancelled' : order.payment.status;
  const { data: updatedRow, error: updateError } = await getSupabaseAdmin()
    .from('orders')
    .update({ status, payment_status: paymentStatus, status_history: statusHistory })
    .eq('id', order.id)
    .eq('status', previousStatus)
    .select('*')
    .maybeSingle();
  if (updateError) throw updateError;
  if (!updatedRow) return res.status(409).json({ message: 'This order changed at the same time. Refresh and try again.' });
  const updatedOrder = mapOrder(updatedRow);
  if (status === 'closed') {
    await awardLoyaltyPoints(updatedOrder);
    await awardReferralReward(updatedOrder);
    await consumeRewardCoupon(updatedOrder);
  }
  if (status === 'rejected') {
    await refundRedeemedPoints(updatedOrder);
    await releasePromotionRedemption(updatedOrder);
    await releaseWelcomeDiscountOrder(updatedOrder);
    await releaseRewardCoupon(updatedOrder);
  }
  if (previousStatus !== status) {
    const message = {
      'in process': 'The restaurant accepted your order and is preparing it.',
      'out for delivery': 'Your restaurant has sent your order out for delivery.',
      'ready for pickup': `Your food is ready for pickup at ${updatedOrder.pickupPoint}. Show pickup code ${updatedOrder.pickupCode} to the restaurant when you collect it.`,
      closed: updatedOrder.fulfillmentMethod === 'pickup' ? 'Your order has been handed over at the restaurant.' : 'Your order has been delivered.',
      rejected: 'Your order was cancelled.'
    }[status] || 'Your order status was updated.';
    const kind = status === 'ready for pickup' ? 'ready_for_pickup' : 'order_status';
    await saveOrderNotification(updatedOrder, kind, status === 'ready for pickup' ? 'Your food is ready for pickup' : 'Your order was updated', message);
    notifyCustomerByEmail(updatedOrder, status === 'ready for pickup' ? 'Your HostelMania food is ready for pickup' : 'Your HostelMania order status changed', message);
  }
  await publishOrderUpdateSafely(updatedOrder);
  return res.json(updatedOrder);
}));
app.patch('/api/admin/orders/:id/cod-payment', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid order id.' });
  const result = await confirmCodPaymentReceived(req.params.id);
  if (result.error === 'not_found') return res.status(404).json({ message: 'Order not found.' });
  if (result.error === 'not_cod') return res.status(409).json({ message: 'This order does not use cash on delivery.' });
  if (result.error === 'not_collectible') return res.status(409).json({ message: 'Cash can be recorded when the order is ready for pickup or out for delivery.' });
  if (result.error === 'changed') return res.status(409).json({ message: 'This order changed at the same time. Refresh and try again.' });
  return res.json(result.order);
}));
app.post('/api/admin/orders/:id/pickup-handoff', pickupHandoffLimiter, asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid order id.' });
  const result = await confirmPickupHandoff(req.params.id, req.body.code);
  if (result.error === 'not_found') return res.status(404).json({ message: 'Order not found.' });
  if (result.error === 'not_pickup') return res.status(409).json({ message: 'This order is not a pickup order.' });
  if (result.error === 'not_ready') return res.status(409).json({ message: 'This order is not ready for pickup.' });
  if (result.error === 'invalid_code') return res.status(400).json({ message: 'That pickup code does not match this order.' });
  if (result.error === 'payment_required') return res.status(409).json({ message: 'Record payment before completing the pickup handoff.' });
  if (result.error === 'changed') return res.status(409).json({ message: 'This order changed at the same time. Refresh and try again.' });
  return res.json(result.order);
}));
app.delete('/api/admin/orders/:id', asyncRoute(async (req, res) => {
  if (!validUuid(req.params.id)) return res.status(400).json({ message: 'Invalid order id.' });
  const { data: order, error: orderError } = await getSupabaseAdmin()
    .from('orders')
    .select('id,user_id,payment_method,reward_coupon_id')
    .eq('id', req.params.id)
    .maybeSingle();
  if (orderError) throw orderError;
  if (!order) return res.status(404).json({ message: 'Order not found.' });
  if (order.payment_method === 'sslcommerz') return res.status(409).json({ message: 'Keep online-payment orders for provider reconciliation and refund tracking.' });
  const { data: review, error: reviewError } = await getSupabaseAdmin()
    .from('reviews')
    .select('id')
    .eq('order_id', req.params.id)
    .limit(1)
    .maybeSingle();
  if (reviewError) throw reviewError;
  if (review) return res.status(409).json({ message: 'This order has a customer review and cannot be deleted.' });
  const { data: deleted, error } = await getSupabaseAdmin()
    .from('orders')
    .delete()
    .eq('id', req.params.id)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  if (!deleted) return res.status(404).json({ message: 'Order not found.' });
  if (order.reward_coupon_id) {
    const { error: releaseError } = await getSupabaseAdmin().rpc('release_reward_coupon_claim', {
      p_coupon_id: order.reward_coupon_id,
      p_user_id: order.user_id
    });
    if (releaseError) throw releaseError;
  }
  res.status(204).end();
}));

app.use((req, res) => res.status(404).json({ message: 'API route not found.' }));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof PaymentGatewayError) return res.status(error.status).json({ message: error.message });
  if (error.code === '23505') return res.status(409).json({ message: 'A record with that unique value already exists.' });
  console.error(error);
  return res.status(500).json({ message: 'An unexpected server error occurred.' });
});

export default app;
