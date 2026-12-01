import './config.js';
import bcrypt from 'bcryptjs';
import { Category, Dish, Restaurant, User } from './models.js';
import { connectDatabase, disconnectDatabase } from './database.js';
import { categories, dishes, restaurants } from '../../shared/catalog.js';

if (!process.env.ADMIN_USERNAME || !process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD) {
  throw new Error('Set ADMIN_USERNAME, ADMIN_EMAIL, and ADMIN_PASSWORD before seeding.');
}
if (process.env.ADMIN_PASSWORD.length < 12) throw new Error('ADMIN_PASSWORD must be at least 12 characters.');

try {
  await connectDatabase();
  const categoryDocs = new Map();
  for (const name of categories) {
    categoryDocs.set(name, await Category.findOneAndUpdate({ name }, { name }, { upsert: true, new: true, setDefaultsOnInsert: true }));
  }
  const restaurantDocs = new Map();
  for (const item of restaurants) {
    const { category, ...data } = item;
    restaurantDocs.set(item.name, await Restaurant.findOneAndUpdate(
      { name: item.name },
      { ...data, category: categoryDocs.get(category).id },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ));
  }
  for (const [restaurantName, name, description, price, image] of dishes) {
    await Dish.findOneAndUpdate(
      { restaurant: restaurantDocs.get(restaurantName).id, name },
      { restaurant: restaurantDocs.get(restaurantName).id, name, description, price, image: `/dish-images/${image}` },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  }
  const username = process.env.ADMIN_USERNAME.trim();
  const email = process.env.ADMIN_EMAIL.trim().toLowerCase();
  const existingAdmin = await User.findOne({ role: 'admin' });
  const passwordHash = await bcrypt.hash(process.env.ADMIN_PASSWORD, 12);
  if (existingAdmin) {
    existingAdmin.username = username;
    existingAdmin.email = email;
    existingAdmin.passwordHash = passwordHash;
    existingAdmin.isActive = true;
    await existingAdmin.save();
  } else {
    await User.create({
      username, firstName: 'HostelMania', lastName: 'Admin', email, phone: '0000000000',
      passwordHash, role: 'admin'
    });
  }
  console.log('Seed complete: sample catalog loaded and administrator credentials applied.');
} finally {
  await disconnectDatabase();
}
