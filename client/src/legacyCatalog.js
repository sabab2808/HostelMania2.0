import { categories, dishes, restaurants } from '../../shared/catalog.js';

const slugify = value => value.toLocaleLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const legacyCategories = categories.map(name => ({
  _id: `legacy-category-${slugify(name)}`,
  name,
  catalogPreview: true
}));
const categoriesByName = new Map(legacyCategories.map(category => [category.name, category]));
const legacyRestaurants = restaurants.map(item => ({
  ...item,
  _id: `legacy-restaurant-${slugify(item.name)}`,
  category: categoriesByName.get(item.category),
  serviceAreas: [],
  pickupPoints: [],
  minimumOrder: 0,
  deliveryFee: 0,
  isAcceptingOrders: true,
  isPublished: true,
  reviewSummary: { average: 0, count: 0 },
  catalogPreview: true
}));
const restaurantsByName = new Map(legacyRestaurants.map(restaurant => [restaurant.name, restaurant]));
const legacyDishes = dishes.map(([restaurantName, name, description, price, image]) => ({
  _id: `legacy-dish-${slugify(name)}`,
  restaurant: restaurantsByName.get(restaurantName),
  name,
  description,
  price,
  image: `/dish-images/${image}`,
  isAvailable: true,
  catalogPreview: true
}));

const queryValue = (params, key) => (params.get(key) || '').trim().toLocaleLowerCase();

export function legacyCatalogResponse(path) {
  const [pathname, query = ''] = path.split('?');
  const params = new URLSearchParams(query);

  if (pathname === '/categories') return legacyCategories;
  if (pathname === '/areas') return [];
  if (pathname === '/dishes/popular') return legacyDishes.slice(0, 6);

  const restaurantMatch = pathname.match(/^\/restaurants\/([^/]+)(?:\/(dishes|reviews))?$/);
  if (restaurantMatch) {
    const [, id, resource] = restaurantMatch;
    const restaurant = legacyRestaurants.find(item => item._id === id);
    if (!restaurant) return undefined;
    if (resource === 'dishes') return legacyDishes.filter(dish => dish.restaurant._id === id);
    if (resource === 'reviews') return { average: 0, count: 0, reviews: [] };
    return restaurant;
  }

  if (pathname !== '/restaurants') return undefined;

  const category = params.get('category');
  const area = queryValue(params, 'area');
  const term = queryValue(params, 'q');
  const maxPrice = params.has('maxPrice') ? Number(params.get('maxPrice')) : null;
  return legacyRestaurants.filter(restaurant => {
    if (category && category !== restaurant.category._id && category.toLocaleLowerCase() !== restaurant.category.name.toLocaleLowerCase()) return false;
    if (area && !restaurant.serviceAreas.some(item => item.toLocaleLowerCase() === area)) return false;
    if (term && !`${restaurant.name} ${restaurant.address} ${restaurant.category.name}`.toLocaleLowerCase().includes(term)) return false;
    if (params.get('pickup') === 'true') return false;
    if (params.get('accepting') === 'true' && !restaurant.isAcceptingOrders) return false;
    if (maxPrice !== null && !legacyDishes.some(dish => dish.restaurant._id === restaurant._id && dish.price <= maxPrice)) return false;
    return true;
  });
}

export function isLegacyRestaurantPath(path) {
  return /^\/restaurants\/legacy-restaurant-[a-z0-9-]+(?:\/(?:dishes|reviews))?(?:\?.*)?$/.test(path);
}
