import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { randomBytes } from 'node:crypto';
import { Category, Dish, Order, Restaurant, Review, User } from './models.js';
import { clearSessionCookie, publicUser, requireAdmin, requireCustomer, requireRestaurantOwner, requireUser, setSessionCookie } from './auth.js';
import { publishOrderUpdate, streamOrderEvents } from './orderEvents.js';
import { sendOrderEmail } from './notifications.js';
import { checkDatabaseConnection } from './database.js';
import { createSslCommerzSession, getSslCommerzConfig, matchesSslCommerzPayment, PaymentGatewayError, validateSslCommerzPayment } from './sslcommerz.js';

const app = express();
const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const validId = value => mongoose.isValidObjectId(value);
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

async function createOrderForUser(user, body, method) {
  const deliveryAddress = cleanString(body.deliveryAddress);
  const deliveryCity = cleanString(body.deliveryCity);
  const deliveryArea = cleanString(body.deliveryArea);
  if (!deliveryAddress) throw new PaymentGatewayError('Your delivery address is required.', 400);
  if (deliveryArea.length > 80) throw new PaymentGatewayError('Choose a valid hostel or neighborhood.', 400);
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
  const restaurant = await Restaurant.findOne({ _id: restaurantId, isActive: true, isPublished: { $ne: false } }).select('owner serviceAreas');
  if (!restaurant) throw new PaymentGatewayError('This restaurant is not currently accepting orders.', 409);
  if (restaurant.serviceAreas.length && !restaurant.serviceAreas.some(area => area.toLocaleLowerCase() === deliveryArea.toLocaleLowerCase())) {
    throw new PaymentGatewayError('Choose a hostel or neighborhood this restaurant serves.', 400);
  }
  const orderItems = dishes.map(dish => ({
    dish: dish.id,
    name: dish.name,
    unitPrice: dish.price,
    quantity: quantities.get(dish.id)
  }));
  const subtotal = Number(orderItems.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0).toFixed(2));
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
  const total = Number((subtotal - discountAmount).toFixed(2));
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
  try {
    order = await Order.create({
      user: user.id,
      restaurant: restaurantId,
      items: orderItems,
      total,
      discountAmount,
      loyaltyPointsRedeemed: requestedPoints,
      deliveryArea,
      deliveryAddress,
      deliveryCity,
      payment: {
        method,
        status: method === 'cod' ? 'not_required' : 'pending',
        ...(method === 'sslcommerz' ? { gatewayTranId: `HM${randomBytes(12).toString('hex')}` } : {})
      },
      statusHistory: [{ status: 'pending', note: 'Order received.' }]
    });
  } catch (error) {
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
  publishOrderUpdate(order.user, order, [order.courier, restaurant?.owner, ...additionalUserIds], options);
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
  const password = req.body.password;
  if (!username || username.length < 3 || !firstName || !lastName || !email || !phone || typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ message: 'Enter all required details and use a password with at least 8 characters.' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ message: 'Enter a valid email address.' });
  const existing = await User.findOne({ $or: [{ username }, { email }] });
  if (existing) return res.status(409).json({ message: 'That username or email is already registered.' });
  const user = await User.create({
    username, firstName, lastName, email, phone, address,
    passwordHash: await bcrypt.hash(password, 12),
    role
  });
  setSessionCookie(res, user.id);
  return res.status(201).json({ user: publicUser(user) });
}));

app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const identity = cleanString(req.body.identity).toLowerCase();
  const password = req.body.password;
  if (!identity || typeof password !== 'string') return res.status(400).json({ message: 'Enter your username/email and password.' });
  const user = await User.findOne({ $or: [{ username: identity }, { email: identity }] }).select('+passwordHash');
  if (!user || !user.isActive || !(await bcrypt.compare(password, user.passwordHash))) {
    return res.status(401).json({ message: 'The username/email or password is incorrect.' });
  }
  if (user.role === 'courier') return res.status(403).json({ message: 'Courier access has been retired. Please contact HostelMania support.' });
  setSessionCookie(res, user.id);
  return res.json({ user: publicUser(user) });
}));

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(res);
  res.status(204).end();
});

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

app.get('/api/orders', requireUser, requireCustomer, asyncRoute(async (req, res) => {
  const orders = await Order.find({ user: req.user.id }).sort({ createdAt: -1 })
    .populate('restaurant', 'name').populate('courier', 'firstName').lean();
  const reviews = await Review.find({ user: req.user.id, order: { $in: orders.map(order => order._id) } }).lean();
  const reviewsByOrder = new Map(reviews.map(review => [String(review.order), review]));
  res.json(orders.map(order => ({ ...order, review: reviewsByOrder.get(String(order._id)) || null })));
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
  const existingRestaurant = await Restaurant.findOne({ _id: req.params.id, owner: req.user.id }).select('isPublished');
  if (!existingRestaurant) return res.status(404).json({ message: 'Restaurant not found.' });
  if (existingRestaurant.isPublished && !serviceAreas.length) {
    return res.status(409).json({ message: 'Keep at least one service area on a published restaurant, or unpublish it first.' });
  }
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
    if (!restaurant.serviceAreas.length) return res.status(409).json({ message: 'Add at least one hostel or neighborhood before publishing.' });
    if (!await Dish.exists({ restaurant: restaurant.id, isAvailable: true })) {
      return res.status(409).json({ message: 'Add at least one available menu item before publishing.' });
    }
  }
  restaurant.isPublished = req.body.isPublished;
  await restaurant.save();
  res.json(restaurant);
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
  order.statusHistory.push({ status, note: cleanString(req.body.note) });
  await order.save();
  if (status === 'closed') await awardLoyaltyPoints(order);
  if (status === 'rejected') await refundRedeemedPoints(order);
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
  await publishOrderUpdateToParticipants(order);
  notifyCustomerByEmail(order, 'Your HostelMania order was cancelled', 'Your order was cancelled and any reserved reward points were restored.');
  return res.json(order);
}));

app.use('/api/admin', requireUser, requireAdmin);

app.get('/api/admin/dashboard', asyncRoute(async (req, res) => {
  const [restaurants, dishes, users, owners, orders, completed] = await Promise.all([
    Restaurant.countDocuments(), Dish.countDocuments(), User.countDocuments({ role: { $in: studentRoles } }),
    User.countDocuments({ role: 'restaurant_owner' }),
    Order.countDocuments(), Order.aggregate([{ $match: { status: 'closed' } }, { $group: { _id: null, revenue: { $sum: '$total' } } }])
  ]);
  res.json({ restaurants, dishes, customers: users, owners, orders, revenue: completed[0]?.revenue || 0 });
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
app.post('/api/admin/restaurants', asyncRoute(async (req, res) => {
  const body = req.body;
  if (!cleanString(body.name) || !validId(body.category) || !cleanString(body.address)) return res.status(400).json({ message: 'Restaurant name, category, and address are required.' });
  res.status(201).json(await Restaurant.create({
    category: body.category, name: cleanString(body.name), email: cleanString(body.email),
    phone: cleanString(body.phone), website: cleanString(body.website),
    openingHours: cleanString(body.openingHours), closingHours: cleanString(body.closingHours),
    openingDays: cleanString(body.openingDays), address: cleanString(body.address),
    serviceAreas: parseServiceAreas(body.serviceAreas), image: cleanString(body.image),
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
    serviceAreas: parseServiceAreas(body.serviceAreas), image: cleanString(body.image),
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
    price, image: cleanString(body.image)
  }));
}));
app.patch('/api/admin/dishes/:id', asyncRoute(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid dish id.' });
  const body = req.body;
  const dish = await Dish.findByIdAndUpdate(req.params.id, {
    restaurant: body.restaurant, name: cleanString(body.name), description: cleanString(body.description),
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
  if (status === 'closed') await awardLoyaltyPoints(order);
  if (status === 'rejected') await refundRedeemedPoints(order);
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
