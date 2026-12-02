import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';

const AuthContext = createContext(null);
const CartContext = createContext(null);
const LocaleContext = createContext(null);

const bengali = {
  Home: 'হোম',
  Restaurants: 'রেস্তোরাঁ',
  'My orders': 'আমার অর্ডার',
  'Your orders': 'আপনার অর্ডার',
  Cart: 'কার্ট',
  'Sign in': 'সাইন ইন',
  'Sign out': 'সাইন আউট',
  'Owner dashboard': 'রেস্টুরেন্ট ড্যাশবোর্ড',
  'Partner with us': 'আমাদের সাথে যুক্ত হোন',
  Explore: 'ঘুরে দেখুন',
  'Need a hand?': 'সাহায্য দরকার?',
  'Find your next favorite': 'আপনার পছন্দের খাবার খুঁজুন',
  'All restaurants': 'সব রেস্তোরাঁ',
  'Search restaurants, cuisines, or locations': 'রেস্তোরাঁ, খাবার বা এলাকা খুঁজুন',
  'Maximum meal price': 'সর্বোচ্চ খাবারের দাম',
  'Offers pickup': 'নিজে সংগ্রহ করা যাবে',
  'Accepting orders now': 'এখন অর্ডার নিচ্ছে',
  'On the menu': 'মেনুতে আছে',
  'Your bag': 'আপনার ব্যাগ',
  'Your orders.': 'আপনার অর্ডার',
  'Place my order': 'অর্ডার নিশ্চিত করুন',
  'Delivery address': 'ডেলিভারির ঠিকানা',
  'How would you like to get it?': 'কীভাবে খাবারটি পেতে চান?',
  'Schedule for (optional)': 'সময় নির্ধারণ করুন (ঐচ্ছিক)',
  'Good food, better together': 'একসাথে খাবার আরও ভালো',
  'Copy invite link': 'আমন্ত্রণের লিংক কপি করুন',
  'Sales insights': 'বিক্রির তথ্য',
  'Review reports': 'রিভিউ রিপোর্ট'
};

function readLanguage() {
  try { return localStorage.getItem('hostelmania-language') === 'bn' ? 'bn' : 'en'; }
  catch { return 'en'; }
}

export function LocaleProvider({ children }) {
  const [language, setLanguage] = useState(readLanguage);
  useEffect(() => {
    document.documentElement.lang = language === 'bn' ? 'bn' : 'en';
    try { localStorage.setItem('hostelmania-language', language); }
    catch (error) { console.error('Could not save the language preference:', error); }
  }, [language]);
  const value = useMemo(() => ({
    language,
    setLanguage,
    t: text => language === 'bn' ? bengali[text] || text : text
  }), [language]);
  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale() {
  return useContext(LocaleContext);
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api('/auth/me').then(data => setUser(data.user)).catch(() => setUser(null)).finally(() => setLoading(false));
  }, []);

  const value = useMemo(() => ({
    user,
    loading,
    async login(identity, password) {
      const data = await api('/auth/login', { method: 'POST', body: JSON.stringify({ identity, password }) });
      setUser(data.user);
      return data.user;
    },
    async register(values) {
      const data = await api('/auth/register', { method: 'POST', body: JSON.stringify(values) });
      setUser(data.user);
      return data.user;
    },
    async logout() {
      await api('/auth/logout', { method: 'POST' });
      setUser(null);
    },
    refresh: async () => {
      const data = await api('/auth/me');
      setUser(data.user);
      return data.user;
    }
  }), [user, loading]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}

const CART_KEY = 'hostelmania-cart';

function readCart() {
  try {
    const stored = JSON.parse(localStorage.getItem(CART_KEY) || '[]');
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

function canMergeCarts(first, second) {
  const firstItem = first[0];
  const secondItem = second[0];
  return firstItem?.restaurantId === secondItem?.restaurantId &&
    (firstItem?.serviceArea || '').toLocaleLowerCase() === (secondItem?.serviceArea || '').toLocaleLowerCase();
}

function mergeCarts(savedItems, guestItems) {
  if (!guestItems.length) return { items: savedItems, clearGuest: false, conflict: false };
  if (!savedItems.length) return { items: guestItems, clearGuest: true, conflict: false };
  if (!canMergeCarts(savedItems, guestItems)) {
    return { items: savedItems, clearGuest: false, conflict: true };
  }

  const merged = new Map(savedItems.map(item => [item._id, item]));
  for (const guestItem of guestItems) {
    const savedItem = merged.get(guestItem._id);
    if (savedItem) {
      merged.set(guestItem._id, {
        ...savedItem,
        quantity: Math.min(50, savedItem.quantity + guestItem.quantity)
      });
    } else {
      merged.set(guestItem._id, guestItem);
    }
  }
  return { items: [...merged.values()], clearGuest: true, conflict: false };
}

export function CartProvider({ children }) {
  const { user, loading: authLoading } = useAuth();
  const userId = user?.id || null;
  const isCustomer = ['student', 'customer'].includes(user?.role);
  const [items, setItems] = useState(readCart);
  const [message, setMessage] = useState('');
  const [cartReadyFor, setCartReadyFor] = useState(null);
  const pendingGuestClear = useRef(false);
  const saveQueue = useRef(Promise.resolve());

  useEffect(() => {
    if (authLoading) return undefined;
    let active = true;
    if (!userId || !isCustomer) {
      pendingGuestClear.current = false;
      setItems(readCart());
      setCartReadyFor('guest');
      return () => { active = false; };
    }

    setCartReadyFor(null);
    api('/cart').then(data => {
      if (!active) return;
      const merged = mergeCarts(data.items || [], readCart());
      pendingGuestClear.current = merged.clearGuest;
      setItems(merged.items);
      setMessage(merged.conflict
        ? 'Your account cart was restored. Your separate guest cart is still saved on this device.'
        : '');
      setCartReadyFor(userId);
    }).catch(error => {
      if (!active) return;
      pendingGuestClear.current = false;
      setMessage(`Could not load your saved cart: ${error.message}`);
      console.error('Could not load the signed-in cart:', error);
    });
    return () => { active = false; };
  }, [authLoading, userId, isCustomer]);

  useEffect(() => {
    if (authLoading) return undefined;
    if (!userId || !isCustomer) {
      try {
        localStorage.setItem(CART_KEY, JSON.stringify(items));
      } catch (error) {
        console.error('Could not save the guest cart:', error);
        setMessage('Your cart could not be saved in this browser.');
      }
      return undefined;
    }
    if (cartReadyFor !== userId) return undefined;

    let active = true;
    const snapshot = items;
    const timeout = setTimeout(() => {
      const save = saveQueue.current.then(() => api('/cart', {
        method: 'PUT',
        body: JSON.stringify({ items: snapshot })
      }));
      saveQueue.current = save.then(() => {
        if (!active || !pendingGuestClear.current) return;
        try {
          localStorage.removeItem(CART_KEY);
          pendingGuestClear.current = false;
        } catch (error) {
          console.error('Could not clear the merged guest cart:', error);
          setMessage('Your signed-in cart was saved, but the old guest cart remains on this device.');
        }
      }, error => {
        console.error('Could not save the signed-in cart:', error);
        if (active) setMessage(`Could not save your cart: ${error.message}`);
      });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [items, authLoading, userId, isCustomer, cartReadyFor]);

  const value = useMemo(() => ({
    items,
    message,
    clearMessage: () => setMessage(''),
    add(dish, restaurantId, serviceArea = '') {
      if (authLoading || (isCustomer && cartReadyFor !== userId)) {
        setMessage('Your saved cart is loading. Try again in a moment.');
        return false;
      }
      const firstRestaurant = items[0]?.restaurantId;
      if (firstRestaurant && firstRestaurant !== restaurantId) {
        setMessage('Your cart has items from another restaurant. Clear it to start a new order.');
        return false;
      }
      const existingItem = items.find(item => item._id === dish._id);
      if (existingItem?.quantity >= 50) {
        setMessage('You can add up to 50 of each dish.');
        return false;
      }
      const currentArea = items[0]?.serviceArea || '';
      if (currentArea && serviceArea && currentArea.toLocaleLowerCase() !== serviceArea.toLocaleLowerCase()) {
        setMessage('Your cart is set to another hostel or neighborhood. Clear it to start a new order.');
        return false;
      }
      setItems(current => {
        const found = current.find(item => item._id === dish._id);
        if (found) return current.map(item => item._id === dish._id
          ? { ...item, quantity: Math.min(50, item.quantity + 1), serviceArea: serviceArea || item.serviceArea || currentArea }
          : { ...item, serviceArea: serviceArea || item.serviceArea || currentArea });
        return [...current, {
          _id: dish._id, name: dish.name, price: dish.price, image: dish.image,
          quantity: 1, restaurantId, serviceArea
        }];
      });
      setMessage('');
      return true;
    },
    setQuantity(dishId, quantity) {
      if (authLoading || (isCustomer && cartReadyFor !== userId)) return;
      setItems(current => current
        .map(item => item._id === dishId ? { ...item, quantity: Math.min(quantity, 50) } : item)
        .filter(item => item.quantity > 0));
    },
    remove(dishId) {
      if (authLoading || (isCustomer && cartReadyFor !== userId)) return;
      setItems(current => current.filter(item => item._id !== dishId));
    },
    clear() {
      if (authLoading || (isCustomer && cartReadyFor !== userId)) return;
      setItems([]);
      setMessage('');
    }
  }), [items, message, authLoading, isCustomer, cartReadyFor, userId]);

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart() {
  return useContext(CartContext);
}
