import mongoose from 'mongoose';

const { Schema, model } = mongoose;

const userSchema = new Schema({
  username: { type: String, required: true, unique: true, trim: true, minlength: 3, maxlength: 30 },
  firstName: { type: String, required: true, trim: true, maxlength: 60 },
  lastName: { type: String, required: true, trim: true, maxlength: 60 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  phone: { type: String, required: true, trim: true, maxlength: 30 },
  passwordHash: { type: String, required: true, select: false },
  address: { type: String, trim: true, maxlength: 500, default: '' },
  role: { type: String, enum: ['student', 'customer', 'restaurant_owner', 'admin', 'courier'], default: 'student' },
  loyaltyPoints: { type: Number, min: 0, default: 0 },
  isActive: { type: Boolean, default: true }
}, { timestamps: true });

const categorySchema = new Schema({
  name: { type: String, required: true, trim: true, unique: true, maxlength: 80 }
}, { timestamps: true });

const restaurantSchema = new Schema({
  owner: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  category: { type: Schema.Types.ObjectId, ref: 'Category', required: true },
  name: { type: String, required: true, trim: true, maxlength: 120 },
  email: { type: String, trim: true, lowercase: true, default: '' },
  phone: { type: String, trim: true, default: '' },
  website: { type: String, trim: true, default: '' },
  openingHours: { type: String, trim: true, default: '' },
  closingHours: { type: String, trim: true, default: '' },
  openingDays: { type: String, trim: true, default: '' },
  address: { type: String, required: true, trim: true, maxlength: 300 },
  serviceAreas: { type: [{ type: String, trim: true, maxlength: 80 }], default: [] },
  image: { type: String, trim: true, default: '' },
  isActive: { type: Boolean, default: true },
  isPublished: { type: Boolean, default: true }
}, { timestamps: true });

restaurantSchema.index({ owner: 1, isActive: 1, isPublished: 1 });

const dishSchema = new Schema({
  restaurant: { type: Schema.Types.ObjectId, ref: 'Restaurant', required: true },
  name: { type: String, required: true, trim: true, maxlength: 120 },
  description: { type: String, trim: true, maxlength: 1000, default: '' },
  price: { type: Number, required: true, min: 0 },
  image: { type: String, trim: true, default: '' },
  isAvailable: { type: Boolean, default: true }
}, { timestamps: true });

const orderItemSchema = new Schema({
  dish: { type: Schema.Types.ObjectId, ref: 'Dish', required: true },
  name: { type: String, required: true },
  unitPrice: { type: Number, required: true, min: 0 },
  quantity: { type: Number, required: true, min: 1, max: 50 }
}, { _id: false });

const orderSchema = new Schema({
  user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  restaurant: { type: Schema.Types.ObjectId, ref: 'Restaurant', required: true },
  items: { type: [orderItemSchema], required: true, validate: value => value.length > 0 },
  total: { type: Number, required: true, min: 0 },
  discountAmount: { type: Number, min: 0, default: 0 },
  loyaltyPointsRedeemed: { type: Number, min: 0, default: 0 },
  loyaltyPointsEarned: { type: Number, min: 0, default: 0 },
  loyaltyPointsAwarded: { type: Boolean, default: false },
  loyaltyPointsRefunded: { type: Boolean, default: false },
  courier: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  courierLocation: {
    latitude: { type: Number, min: -90, max: 90 },
    longitude: { type: Number, min: -180, max: 180 },
    accuracy: { type: Number, min: 0 },
    updatedAt: { type: Date }
  },
  deliveryArea: { type: String, trim: true, maxlength: 80, default: '' },
  deliveryAddress: { type: String, required: true, trim: true, maxlength: 500 },
  deliveryCity: { type: String, trim: true, maxlength: 100, default: '' },
  status: { type: String, enum: ['pending', 'in process', 'out for delivery', 'closed', 'rejected'], default: 'pending' },
  payment: {
    method: { type: String, enum: ['cod', 'sslcommerz'], default: 'cod' },
    status: { type: String, enum: ['not_required', 'pending', 'paid', 'failed', 'cancelled'], default: 'not_required' },
    gatewayTranId: { type: String },
    gatewayValId: { type: String },
    paidAt: { type: Date, default: null }
  },
  statusHistory: [{
    status: { type: String, enum: ['pending', 'in process', 'out for delivery', 'closed', 'rejected'] },
    note: { type: String, trim: true, maxlength: 500 },
    changedAt: { type: Date, default: Date.now }
  }]
}, { timestamps: true, optimisticConcurrency: true });

orderSchema.index({ user: 1, createdAt: -1 });
orderSchema.index({ status: 1, createdAt: -1 });
orderSchema.index({ courier: 1, status: 1, createdAt: -1 });
orderSchema.index({ 'payment.gatewayTranId': 1 }, { unique: true, sparse: true });

const reviewSchema = new Schema({
  user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  restaurant: { type: Schema.Types.ObjectId, ref: 'Restaurant', required: true },
  order: { type: Schema.Types.ObjectId, ref: 'Order', required: true },
  rating: { type: Number, required: true, min: 1, max: 5 },
  comment: { type: String, trim: true, maxlength: 1000, default: '' }
}, { timestamps: true });

reviewSchema.index({ order: 1 }, { unique: true });
reviewSchema.index({ restaurant: 1, createdAt: -1 });

export const User = model('User', userSchema);
export const Category = model('Category', categorySchema);
export const Restaurant = model('Restaurant', restaurantSchema);
export const Dish = model('Dish', dishSchema);
export const Order = model('Order', orderSchema);
export const Review = model('Review', reviewSchema);
