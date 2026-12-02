import './config.js';
import { getSupabaseAdmin } from '../supabase.js';
import { connectDatabase, disconnectDatabase } from './database.js';
import { categories, dishes, restaurants } from '../../shared/catalog.js';

const pageSize = 1000;

async function findAuthUserByEmail(client, email) {
  for (let page = 1; ; page += 1) {
    const { data, error } = await client.auth.admin.listUsers({ page, perPage: pageSize });
    if (error) throw error;
    const user = data.users.find(item => item.email?.toLowerCase() === email);
    if (user) return user;
    if (data.users.length < pageSize) return null;
  }
}

async function upsertBy(client, table, keys, values) {
  let lookup = client.from(table).select('id').limit(1);
  for (const [key, value] of Object.entries(keys)) lookup = lookup.eq(key, value);
  const { data: existing, error: lookupError } = await lookup.maybeSingle();
  if (lookupError) throw lookupError;

  const result = existing
    ? await client.from(table).update(values).eq('id', existing.id).select('*').single()
    : await client.from(table).insert(values).select('*').single();
  if (result.error) throw result.error;
  return result.data;
}

async function seedCatalog(client) {
  const categoryIds = new Map();
  for (const name of categories) {
    const category = await upsertBy(client, 'categories', { name }, { name });
    categoryIds.set(name, category.id);
  }

  const restaurantIds = new Map();
  for (const item of restaurants) {
    const values = {
      category_id: categoryIds.get(item.category),
      name: item.name,
      email: item.email,
      phone: item.phone,
      website: item.website,
      opening_hours: item.openingHours,
      closing_hours: item.closingHours,
      opening_days: item.openingDays,
      address: item.address,
      image: item.image,
      is_active: true,
      is_published: true,
      is_accepting_orders: true,
      verification_status: 'approved'
    };
    const restaurant = await upsertBy(client, 'restaurants', { name: item.name }, values);
    restaurantIds.set(item.name, restaurant.id);
  }

  for (const [restaurantName, name, description, price, image] of dishes) {
    const restaurantId = restaurantIds.get(restaurantName);
    await upsertBy(client, 'dishes', { restaurant_id: restaurantId, name }, {
      restaurant_id: restaurantId,
      name,
      description,
      price,
      image: `/dish-images/${image}`,
      is_available: true
    });
  }
}

async function configureAdmin(client) {
  const username = process.env.ADMIN_USERNAME?.trim().toLowerCase();
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !/^[a-z0-9_]{3,30}$/.test(username) || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Set a valid ADMIN_USERNAME and ADMIN_EMAIL in the backend environment.');
  }
  const masterEmail = (process.env.MASTER_ADMIN_EMAIL || 'sadmansabab2808@gmail.com').trim().toLowerCase();
  if (email !== masterEmail) throw new Error('ADMIN_EMAIL must match the configured HostelMania owner account.');
  if (typeof password !== 'string' || password.length < 8) {
    throw new Error('Set an ADMIN_PASSWORD of at least 8 characters in the backend environment.');
  }

  const authUser = await findAuthUserByEmail(client, email);
  let userId = authUser?.id;
  if (userId) {
    const { error } = await client.auth.admin.updateUserById(userId, {
      password,
      email_confirm: true
    });
    if (error) throw error;
  } else {
    const { data, error } = await client.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        username,
        firstName: 'HostelMania',
        lastName: 'Admin'
      }
    });
    if (error) throw error;
    userId = data.user?.id;
    if (!userId) throw new Error('Supabase Auth did not return the administrator account.');
  }

  const { error } = await client.from('users').upsert({
    id: userId,
    username,
    first_name: 'HostelMania',
    last_name: 'Admin',
    email,
    phone: '',
    address: '',
    role: 'admin',
    is_super_admin: true,
    is_active: true
  }, { onConflict: 'id' });
  if (error) throw error;
}

try {
  const client = getSupabaseAdmin();
  await connectDatabase();
  await seedCatalog(client);
  if (!process.argv.includes('--catalog-only')) {
    await configureAdmin(client);
    console.log('Supabase seed complete: starter catalog loaded and administrator configured through Supabase Auth.');
  } else {
    console.log('Supabase catalog seed complete: starter categories, restaurants, and dishes loaded.');
  }
} finally {
  await disconnectDatabase();
}
