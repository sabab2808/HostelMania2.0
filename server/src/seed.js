import './config.js';
import bcrypt from 'bcryptjs';
import { Category, Dish, Restaurant, User } from './models.js';
import { connectDatabase, disconnectDatabase } from './database.js';

const categories = ['Continental', 'Italian', 'Chinese', 'American'];
const restaurants = [
  { name: 'North Street Tavern', category: 'Continental', email: 'nthavern@mail.com', phone: '3547854700', website: 'www.northstreettavern.com', openingHours: '8am', closingHours: '8pm', openingDays: 'mon-sat', address: '1128 North St, White Plains', image: '/restaurant-images/6290877b473ce.jpg' },
  { name: 'Eataly', category: 'Italian', email: 'eataly@gmail.com', phone: '0557426406', website: 'www.eataly.com', openingHours: '11am', closingHours: '9pm', openingDays: 'Mon-Sat', address: '800 Boylston St, Boston', image: '/restaurant-images/606d720b5fc71.jpg' },
  { name: 'Nan Xiang Xiao Long Bao', category: 'Chinese', email: 'nanxiangbao45@mail.com', phone: '1458745855', website: 'www.nanxiangbao45.com', openingHours: '9am', closingHours: '8pm', openingDays: 'mon-sat', address: 'Queens, New York', image: '/restaurant-images/6290860e72d1e.jpg' },
  { name: 'Highlands Bar & Grill', category: 'American', email: 'hbg@mail.com', phone: '6545687458', website: 'www.hbg.com', openingHours: '7am', closingHours: '8pm', openingDays: 'mon-sat', address: '812 Walter Street', image: '/restaurant-images/6290af6f81887.jpg' }
];
const dishes = [
  ['North Street Tavern', 'Yorkshire Lamb Patties', 'Lamb patties which melt in your mouth, and are quick and easy to make. Served hot with a crisp salad.', 14, '62908867a48e4.jpg'],
  ['North Street Tavern', 'Lobster Thermidor', 'Lobster Thermidor is a French dish of lobster meat cooked in a rich wine sauce, stuffed back into a lobster shell, and browned.', 36, '629089fee52b9.jpg'],
  ['Highlands Bar & Grill', 'Chicken Madeira', 'Chicken Madeira, like Chicken Marsala, is made with chicken, mushrooms, and a special fortified wine. But, the wines are different;', 23, '62908bdf2f581.jpg'],
  ['North Street Tavern', 'Stuffed Jacket Potatoes', 'Deep fry whole potatoes in oil for 8-10 minutes or coat each potato with little oil. Mix the onions, garlic, tomatoes and mushrooms. Add yoghurt, ginger, garlic, chillies, coriander', 8, '62908d393465b.jpg'],
  ['Eataly', 'Pink Spaghetti Gamberoni', 'Spaghetti with prawns in a fresh tomato sauce. This dish originates from Southern Italy and with the combination of prawns, garlic, chilli and pasta. Garnish each with remaining tablespoon parsley.', 21, '606d7491a9d13.jpg'],
  ['Eataly', 'Cheesy Mashed Potato', "Deliciously Cheesy Mashed Potato. The ultimate mash for your Thanksgiving table or the perfect accompaniment to vegan sausage casserole. Everyone will love it's fluffy, cheesy.", 5, '606d74c416da5.jpg'],
  ['Eataly', 'Crispy Chicken Strips', 'Fried chicken strips, served with special honey mustard sauce.', 8, '606d74f6ecbbb.jpg'],
  ['Eataly', 'Lemon Grilled Chicken And Pasta', 'Marinated rosemary grilled chicken breast served with mashed potatoes and your choice of pasta.', 11, '606d752a209c3.jpg'],
  ['Nan Xiang Xiao Long Bao', 'Vegetable Fried Rice', 'Chinese rice wok with cabbage, beans, carrots, and spring onions.', 5, '606d7575798fb.jpg'],
  ['Nan Xiang Xiao Long Bao', 'Prawn Crackers', '12 pieces deep-fried prawn crackers', 7, '606d75a7e21ec.jpg'],
  ['Nan Xiang Xiao Long Bao', 'Spring Rolls', 'Lightly seasoned shredded cabbage, onion and carrots, wrapped in house made spring roll wrappers, deep fried to golden brown.', 6, '606d75ce105d0.jpg'],
  ['Nan Xiang Xiao Long Bao', 'Manchurian Chicken', 'Chicken pieces slow cooked with spring onions in our house made manchurian style sauce.', 11, '606d7600dc54c.jpg'],
  ['Highlands Bar & Grill', 'Buffalo Wings', 'Fried chicken wings tossed in spicy Buffalo sauce served with crisp celery sticks and Blue cheese dip.', 11, '606d765f69a19.jpg'],
  ['Highlands Bar & Grill', 'Mac N Cheese Bites', 'Served with our traditional spicy queso and marinara sauce.', 9, '606d768a1b2a1.jpg'],
  ['Highlands Bar & Grill', 'Signature Potato Twisters', 'Spiral sliced potatoes, topped with our traditional spicy queso, Monterey Jack cheese, pico de gallo, sour cream and fresh cilantro.', 6, '606d76ad0c0cb.jpg'],
  ['Highlands Bar & Grill', 'Meatballs Penne Pasta', 'Garlic-herb beef meatballs tossed in our house-made marinara sauce and penne pasta topped with fresh parsley.', 10, '606d76eedbb99.jpg']
];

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
