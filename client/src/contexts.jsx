import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { api } from './api.js';

const AuthContext = createContext(null);
const CartContext = createContext(null);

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

export function CartProvider({ children }) {
  const [items, setItems] = useState(readCart);
  const [message, setMessage] = useState('');

  useEffect(() => {
    localStorage.setItem(CART_KEY, JSON.stringify(items));
  }, [items]);

  const value = useMemo(() => ({
    items,
    message,
    clearMessage: () => setMessage(''),
    add(dish, restaurantId, serviceArea = '') {
      const firstRestaurant = items[0]?.restaurantId;
      if (firstRestaurant && firstRestaurant !== restaurantId) {
        setMessage('Your cart has items from another restaurant. Clear it to start a new order.');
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
          ? { ...item, quantity: item.quantity + 1, serviceArea: serviceArea || item.serviceArea || currentArea }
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
      setItems(current => current
        .map(item => item._id === dishId ? { ...item, quantity: Math.min(quantity, 50) } : item)
        .filter(item => item.quantity > 0));
    },
    remove(dishId) {
      setItems(current => current.filter(item => item._id !== dishId));
    },
    clear() {
      setItems([]);
      setMessage('');
    }
  }), [items, message]);

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart() {
  return useContext(CartContext);
}
