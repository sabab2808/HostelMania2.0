import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, Outlet, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowDown, ArrowRight, ArrowUpRight, BadgeCheck, Bike, Check, ChevronDown, ChevronLeft, ChevronRight, Clock3, CookingPot, CreditCard, Heart, Leaf, LogOut, MapPin, Menu, Minus, Plus, Search, ShieldCheck, ShoppingBag, Sparkles, Star, Trash2, Truck, UtensilsCrossed, X } from 'lucide-react';
import { api, imageUrl } from './api.js';
import { useAuth, useCart } from './contexts.jsx';

const money = amount => `৳${Number(amount || 0).toFixed(2)}`;

function App() {
  return (
    <Routes>
      <Route element={<SiteLayout />}>
        <Route index element={<HomePage />} />
        <Route path="/restaurants" element={<RestaurantsPage />} />
        <Route path="/restaurants/:id" element={<RestaurantPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/owner/register" element={<RegisterPage role="restaurant_owner" />} />
        <Route path="/cart" element={<CartPage />} />
        <Route path="/checkout" element={<Protected role="student"><CheckoutPage /></Protected>} />
        <Route path="/orders" element={<Protected role="student"><OrdersPage /></Protected>} />
        <Route path="/owner" element={<Protected role="restaurant_owner"><OwnerPage /></Protected>} />
        <Route path="/payment/result" element={<PaymentResultPage />} />
      </Route>
      <Route path="/admin/login" element={<AdminLoginPage />} />
      <Route path="/admin" element={<AdminPage />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

function SiteLayout() {
  const { user, logout } = useAuth();
  const { items, message, clearMessage } = useCart();
  const [mobileOpen, setMobileOpen] = useState(false);
  const navigate = useNavigate();
  const count = items.reduce((sum, item) => sum + item.quantity, 0);

  async function handleLogout() {
    await logout();
    navigate('/');
  }

  return (
    <>
      <header className="site-header">
        <div className="nav-shell">
          <Link className="brand" to="/" aria-label="HostelMania home">
            <span className="brand-mark"><CookingPot size={21} strokeWidth={2.2} /></span>
            <span>hostel<span className="brand-accent">mania</span><small>GOOD FOOD, GOOD MOOD</small></span>
          </Link>
          <button className="mobile-menu" onClick={() => setMobileOpen(open => !open)} aria-label="Toggle menu">
            {mobileOpen ? <X size={21} /> : <Menu size={21} />}
          </button>
          <nav className={`main-nav ${mobileOpen ? 'is-open' : ''}`}>
            <Link to="/" onClick={() => setMobileOpen(false)}>Home</Link>
            <Link to="/restaurants" onClick={() => setMobileOpen(false)}>Restaurants</Link>
            {user?.role === 'student' && <Link to="/orders" onClick={() => setMobileOpen(false)}>My orders</Link>}
            {user?.role === 'restaurant_owner' && <Link to="/owner" onClick={() => setMobileOpen(false)}>Owner dashboard</Link>}
            {(!user || user?.role === 'student') && <Link to="/cart" className="nav-cart" onClick={() => setMobileOpen(false)}>
              <ShoppingBag size={17} /> Cart{count > 0 && <span className="cart-count">{count}</span>}
            </Link>}
            {user ? (
              <button className="nav-user" onClick={handleLogout}><span className="avatar">{user.firstName?.[0]}</span><span>{user.firstName}</span><LogOut size={15} /></button>
            ) : <Link className="nav-signin" to="/login">Sign in <ArrowUpRight size={16} /></Link>}
          </nav>
        </div>
      </header>
      {message && <div className="cart-toast" role="status"><span>{message}</span><button onClick={clearMessage} aria-label="Dismiss"><X size={16} /></button></div>}
      <main><Outlet /></main>
      <Footer />
    </>
  );
}

function Footer() {
  return <footer className="site-footer">
    <div className="footer-main">
      <div className="footer-brand">
        <Link className="brand brand-light" to="/"><span className="brand-mark"><CookingPot size={20} /></span><span>hostel<span className="brand-accent">mania</span><small>GOOD FOOD, GOOD MOOD</small></span></Link>
        <p>Bringing your neighborhood’s best flavors right to your door.</p>
      </div>
      <div><h4>Explore</h4><Link to="/restaurants">Restaurants</Link><Link to="/orders">Your orders</Link></div>
      <div><h4>Need a hand?</h4><a href="mailto:hello@hostelmania.example">hello@hostelmania.example</a><span>Delivery made with care.</span></div>
      <div className="footer-promise"><span className="footer-icon"><Heart size={20} /></span><p>Made for food<br />people, by food<br />people.</p></div>
    </div>
    <div className="footer-bottom"><span>© {new Date().getFullYear()} HostelMania. Made with appetite.</span><span><Link to="/owner/register">Partner with us</Link><span className="footer-dot">·</span><Link to="/admin/login">Admin</Link><span className="footer-dot">·</span> Fresh food. Fair prices.</span></div>
  </footer>;
}

function Protected({ children, role }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <Loading />;
  if (!user) return <Navigate to="/login" state={{ from: `${location.pathname}${location.search}` }} replace />;
  if (role && user.role !== role) return <Navigate to={user.role === 'admin' ? '/admin' : user.role === 'restaurant_owner' ? '/owner' : '/'} replace />;
  return children;
}

function Loading({ label = 'Getting things ready' }) {
  return <div className="loading-state"><span className="spinner" /><p>{label}…</p></div>;
}

function ErrorState({ error, retry }) {
  return <div className="error-state"><div className="error-icon">!</div><h3>We couldn’t load this just now</h3><p>{error}</p>{retry && <button className="button button-outline" onClick={retry}>Try again</button>}</div>;
}

function useRemote(load, deps = []) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  async function refresh() {
    setLoading(true);
    setError('');
    try { setData(await load()); }
    catch (err) { setError(err.message); }
    finally { setLoading(false); }
  }
  useEffect(() => { refresh(); }, deps);
  return { data, error, loading, refresh, setData };
}

function HomePage() {
  const restaurantsState = useRemote(() => api('/restaurants'));
  const dishesState = useRemote(() => api('/dishes/popular'));
  const [query, setQuery] = useState('');
  const [categories, setCategories] = useState([]);
  useEffect(() => { api('/categories').then(setCategories).catch(() => setCategories([])); }, []);

  return <>
    <section className="hero">
      <div className="hero-noise" />
      <div className="hero-grid">
        <div className="hero-copy">
          <span className="eyebrow eyebrow-light"><Sparkles size={14} /> GOOD FOOD, RIGHT AROUND YOU</span>
          <h1>Good food.<br /><em>Good mood.</em><br />Delivered.</h1>
          <p>Discover the places your neighborhood loves, and find your new favorite bite.</p>
          <form className="hero-search" onSubmit={event => { event.preventDefault(); window.location.href = `/restaurants?q=${encodeURIComponent(query)}`; }}>
            <MapPin size={19} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="What are you craving today?" aria-label="Search restaurants" /><button aria-label="Search"><ArrowRight size={19} /></button>
          </form>
          <div className="hero-trust"><span><span className="trust-dot" /> Handpicked local spots</span><span><span className="trust-dot" /> Fresh, made to order</span></div>
        </div>
        <div className="hero-art">
          <div className="hero-orbit orbit-one" /><div className="hero-orbit orbit-two" />
          <div className="hero-food-photo" role="img" aria-label="Freshly prepared meal" />
          <div className="hero-note"><span className="note-star"><Star size={15} fill="currentColor" /></span><span><b>Good things</b><small>are on the menu</small></span></div>
          <div className="hero-sticker"><span>MADE FRESH</span><strong>every<br />day</strong><Leaf size={19} /></div>
        </div>
      </div>
      <div className="hero-bottom">
        <div><span className="hero-bottom-icon"><UtensilsCrossed size={17} /></span><span><b>Local favorites</b><small>Curated with love</small></span></div>
        <div><span className="hero-bottom-icon"><Bike size={18} /></span><span><b>Easy ordering</b><small>From menu to doorstep</small></span></div>
        <div><span className="hero-bottom-icon"><BadgeCheck size={18} /></span><span><b>Made with care</b><small>Good food, always</small></span></div>
        <a href="#popular" className="hero-scroll">SCROLL TO EXPLORE <ArrowDown size={14} /></a>
      </div>
    </section>

    <section className="section-wrap category-section">
      <div className="section-heading"><div><span className="eyebrow">A LITTLE OF EVERYTHING</span><h2>What sounds good?</h2></div><Link className="text-link" to="/restaurants">All restaurants <ArrowRight size={16} /></Link></div>
      <div className="category-pills">
        {(categories.length ? categories : [{ name: 'Comfort food' }, { name: 'Italian' }, { name: 'Asian' }, { name: 'Something sweet' }]).map((category, index) => (
          <Link to={`/restaurants?category=${encodeURIComponent(category._id || category.name)}`} className={`category-pill category-${index % 4}`} key={category._id || category.name}>
            <span>{['✳', '◉', '✿', '⌁'][index % 4]}</span>{category.name}<ArrowUpRight size={15} />
          </Link>
        ))}
      </div>
    </section>

    <section className="section-wrap popular-section" id="popular">
      <div className="section-heading"><div><span className="eyebrow">THE CROWD-PLEASERS</span><h2>Popular right now</h2><p className="section-subtitle">A few delicious reasons to skip the dishes.</p></div><Link className="text-link" to="/restaurants">Browse the menu <ArrowRight size={16} /></Link></div>
      {dishesState.loading ? <Loading label="Finding the favorites" /> : dishesState.error ? <ErrorState error={dishesState.error} retry={dishesState.refresh} /> : (
        <div className="dish-grid">
          {dishesState.data?.map((dish, index) => <DishCard dish={dish} key={dish._id} index={index} />)}
          {!dishesState.data?.length && <EmptyState title="The menu is getting ready" text="Check back soon for fresh picks." />}
        </div>
      )}
    </section>

    <section className="story-banner">
      <div className="story-art"><div className="story-blob" /><div className="story-photo" /></div>
      <div className="story-copy"><span className="eyebrow eyebrow-light">A BETTER WAY TO EAT LOCAL</span><h2>Your next favorite<br /><em>is closer than you think.</em></h2><p>From a quick lunch to a proper feast, discover independent kitchens serving something special in your neighborhood.</p><Link className="button button-cream" to="/restaurants">Meet your new favorite <ArrowRight size={17} /></Link></div>
      <div className="story-stamp"><span>LOCAL<br />LOVE</span><Heart size={19} fill="currentColor" /></div>
    </section>

    <section className="section-wrap restaurant-preview">
      <div className="section-heading"><div><span className="eyebrow">GOOD NEIGHBORS, GREAT FOOD</span><h2>Worth knowing about</h2></div><Link className="text-link" to="/restaurants">See all spots <ArrowRight size={16} /></Link></div>
      {restaurantsState.loading ? <Loading label="Finding local spots" /> : restaurantsState.error ? <ErrorState error={restaurantsState.error} retry={restaurantsState.refresh} /> : (
        <div className="restaurant-grid">
          {restaurantsState.data?.slice(0, 3).map((restaurant, index) => <RestaurantCard restaurant={restaurant} key={restaurant._id} index={index} />)}
        </div>
      )}
    </section>
  </>;
}

function DishCard({ dish, index = 0 }) {
  const { add } = useCart();
  const restaurantId = dish.restaurant?._id || dish.restaurant;
  return <article className="dish-card">
    <Link className={`dish-image food-image-${(index % 6) + 1}`} to={restaurantId ? `/restaurants/${restaurantId}` : '/restaurants'} style={dish.image ? { backgroundImage: `url("${imageUrl(dish.image)}")` } : undefined}>
      <span className="dish-tag">{index === 0 ? 'FAN FAVORITE' : 'MADE FRESH'}</span><span className="dish-image-arrow"><ArrowUpRight size={17} /></span>
    </Link>
    <div className="dish-info"><div><span className="dish-restaurant">{dish.restaurant?.name || 'FROM OUR KITCHEN'}</span><h3>{dish.name}</h3></div><button className="add-dish" onClick={() => add(dish, restaurantId)} aria-label={`Add ${dish.name} to cart`}><Plus size={19} /></button></div>
    <p className="dish-description">{dish.description}</p><div className="dish-bottom"><span className="dish-price">{money(dish.price)}</span><span className="dish-made"><Leaf size={13} /> Made with care</span></div>
  </article>;
}

function RestaurantCard({ restaurant, index = 0, area = '' }) {
  const menuPath = `/restaurants/${restaurant._id}${area ? `?area=${encodeURIComponent(area)}` : ''}`;
  return <Link className="restaurant-card" to={menuPath}>
    <div className={`restaurant-image restaurant-image-${index + 1}`} style={restaurant.image ? { backgroundImage: `url("${imageUrl(restaurant.image)}")` } : undefined}>
      <span className="restaurant-category">{restaurant.category?.name || 'LOCAL FAVORITE'}</span><span className="restaurant-arrow"><ArrowUpRight size={18} /></span>
    </div>
    <div className="restaurant-card-info"><div><h3>{restaurant.name}</h3><p><MapPin size={13} /> {restaurant.address}</p></div><span className="restaurant-rating">{restaurant.reviewSummary?.count ? <><Star size={13} fill="currentColor" /> {restaurant.reviewSummary.average}</> : 'NEW'}</span></div>
    <div className="restaurant-meta"><span><Clock3 size={14} /> {restaurant.openingHours || 'Open today'}</span><span>View menu <ArrowRight size={14} /></span></div>
  </Link>;
}

function RestaurantsPage() {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [area, setArea] = useState('');
  const [sort, setSort] = useState('recommended');
  const [categories, setCategories] = useState([]);
  const [areas, setAreas] = useState([]);
  const [searchParams] = useSearchParams();
  const initialQuery = searchParams.get('q') || '';
  const initialCategory = searchParams.get('category') || '';
  const initialArea = searchParams.get('area') || '';
  const state = useRemote(() => {
    const params = new URLSearchParams();
    if (category) params.set('category', category);
    if (area) params.set('area', area);
    const query = params.toString();
    return api(`/restaurants${query ? `?${query}` : ''}`);
  }, [category, area]);
  useEffect(() => {
    if (initialQuery) setSearch(initialQuery);
    if (initialCategory) setCategory(initialCategory);
    if (initialArea) setArea(initialArea);
  }, [initialQuery, initialCategory, initialArea]);
  useEffect(() => { api('/categories').then(setCategories).catch(() => setCategories([])); }, []);
  useEffect(() => { api('/areas').then(setAreas).catch(() => setAreas([])); }, []);
  const filtered = (state.data || []).filter(restaurant => {
    const term = search.trim().toLowerCase();
    return !term || `${restaurant.name} ${restaurant.address} ${restaurant.category?.name || ''} ${(restaurant.serviceAreas || []).join(' ')}`.toLowerCase().includes(term);
  });
  const sortedRestaurants = [...filtered].sort((first, second) => {
    if (sort === 'name') return first.name.localeCompare(second.name);
    if (sort === 'rating') return (second.reviewSummary?.average || 0) - (first.reviewSummary?.average || 0);
    return 0;
  });
  return <div className="page-shell">
    <section className="page-hero restaurants-hero"><div><span className="eyebrow eyebrow-light">FIND YOUR NEXT FAVORITE</span><h1>Good things<br /><em>are around the corner.</em></h1><p>Get to know the local kitchens making good food happen.</p></div><div className="page-hero-mark"><CookingPot size={76} strokeWidth={1} /></div></section>
    <section className="section-wrap listing-section">
      <div className="filter-toolbar">
        <label className="filter-search"><Search size={18} aria-hidden="true" /><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search restaurants, cuisines, or locations" aria-label="Search restaurants" />{search && <button type="button" className="filter-clear" onClick={() => setSearch('')} aria-label="Clear restaurant search"><X size={16} /></button>}</label>
        <label className="restaurant-area-select"><MapPin size={16} aria-hidden="true" /><select value={area} onChange={event => setArea(event.target.value)} aria-label="Choose a hostel or neighborhood"><option value="">All hostels & neighborhoods</option>{areas.map(item => <option value={item} key={item}>{item}</option>)}</select></label>
        <label className="restaurant-sort"><span>Sort by</span><select value={sort} onChange={event => setSort(event.target.value)} aria-label="Sort restaurants"><option value="recommended">Recommended</option><option value="rating">Top rated</option><option value="name">Name A–Z</option></select></label>
      </div>
      <div className="restaurant-categories" role="group" aria-label="Filter restaurants by cuisine">
        <button type="button" className={`category-chip${category ? '' : ' is-active'}`} aria-pressed={!category} onClick={() => setCategory('')}>All restaurants</button>
        {categories.map(item => <button type="button" className={`category-chip${category === item._id ? ' is-active' : ''}`} aria-pressed={category === item._id} onClick={() => setCategory(category === item._id ? '' : item._id)} key={item._id}>{item.name}</button>)}
      </div>
      {state.loading ? <Loading /> : state.error ? <ErrorState error={state.error} retry={state.refresh} /> : <>
        <div className="listing-results" aria-live="polite"><span>Showing <strong>{sortedRestaurants.length}</strong> {sortedRestaurants.length === 1 ? 'restaurant' : 'restaurants'}</span><span>Made for good meals and good moods</span></div>
        {sortedRestaurants.length ? <div className="restaurant-grid restaurant-grid-large">{sortedRestaurants.map((item, index) => <RestaurantCard restaurant={item} area={area} index={index % 3} key={item._id} />)}</div> : <EmptyState title="No spots found" text="Try another search or cuisine." />}
      </>}
    </section>
  </div>;
}

function RestaurantPage() {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const serviceArea = searchParams.get('area') || '';
  const restaurant = useRemote(() => api(`/restaurants/${id}`), [id]);
  const dishes = useRemote(() => api(`/restaurants/${id}/dishes`), [id]);
  const reviews = useRemote(() => api(`/restaurants/${id}/reviews`), [id]);
  const [menuSearch, setMenuSearch] = useState('');
  const filteredDishes = (dishes.data || []).filter(dish => `${dish.name} ${dish.description || ''}`.toLowerCase().includes(menuSearch.trim().toLowerCase()));
  if (restaurant.loading) return <Loading />;
  if (restaurant.error) return <div className="section-wrap"><ErrorState error={restaurant.error} retry={restaurant.refresh} /></div>;
  const current = restaurant.data;
  return <div className="page-shell menu-page">
    <section className="restaurant-cover" style={current.image ? { backgroundImage: `linear-gradient(90deg,rgba(33,39,30,.8),rgba(33,39,30,.08)),url("${imageUrl(current.image)}")` } : undefined}>
      <div className="restaurant-cover-inner"><Link className="back-link back-light" to={`/restaurants${serviceArea ? `?area=${encodeURIComponent(serviceArea)}` : ''}`}><ChevronLeft size={17} /> All restaurants</Link><span className="eyebrow eyebrow-light">{current.category?.name || 'LOCAL FAVORITE'}</span><h1>{current.name}</h1><p><MapPin size={15} /> {current.address}</p><div className="cover-facts"><span><Clock3 size={14} /> {current.openingHours || 'Open today'} – {current.closingHours || 'late'}</span><span><Star size={14} fill="currentColor" /> {reviews.data?.count ? `${reviews.data.average} · ${reviews.data.count} reviews` : 'New favorite waiting for a review'}</span></div></div>
    </section>
    <div className="menu-layout section-wrap">
      <div className="menu-main"><div className="section-heading menu-heading"><div><span className="eyebrow">SOMETHING GOOD IS COOKING</span><h2>On the menu</h2></div></div>
        <div className="menu-toolbar">
          <span className="menu-count">Showing {filteredDishes.length} of {dishes.data?.length || 0} dishes</span>
          <label className="menu-search"><Search size={16} aria-hidden="true" /><input value={menuSearch} onChange={event => setMenuSearch(event.target.value)} placeholder="Find a dish" aria-label="Search this menu" />{menuSearch && <button type="button" className="filter-clear" onClick={() => setMenuSearch('')} aria-label="Clear menu search"><X size={15} /></button>}</label>
        </div>
        {dishes.loading ? <Loading /> : dishes.error ? <ErrorState error={dishes.error} retry={dishes.refresh} /> : filteredDishes.length ? <div className="menu-dishes">{filteredDishes.map((dish, index) => <MenuDish dish={dish} restaurantId={id} serviceArea={serviceArea} index={index} key={dish._id} />)}</div> : dishes.data?.length ? <EmptyState title="No dishes match that search" text="Try a different dish name or ingredient." action={<button type="button" className="text-link" onClick={() => setMenuSearch('')}>Clear search</button>} /> : <EmptyState title="This menu is being refreshed" text="Please check again a little later." />}
        <RestaurantReviews state={reviews} />
      </div>
      <CartSummary compact />
    </div>
  </div>;
}

function RestaurantReviews({ state }) {
  return <section className="restaurant-reviews"><div className="section-heading"><div><span className="eyebrow">GOOD WORDS FROM OUR GUESTS</span><h2>Reviews</h2></div>{state.data?.count > 0 && <span className="review-summary"><Star size={15} fill="currentColor" /> {state.data.average} · {state.data.count}</span>}</div>
    {state.loading ? <Loading label="Loading reviews" /> : state.error ? <ErrorState error={state.error} retry={state.refresh} /> : state.data?.reviews?.length ? <div className="review-list">{state.data.reviews.map(review => <article className="public-review" key={review._id}><div><b>{review.user?.firstName || 'Guest'}</b><span>{'★'.repeat(review.rating)}{'☆'.repeat(5 - review.rating)}</span></div>{review.comment && <p>{review.comment}</p>}<small>{new Date(review.createdAt).toLocaleDateString()}</small></article>)}</div> : <p className="review-empty">No reviews yet. Your delivered order can be the first.</p>}
  </section>;
}

function MenuDish({ dish, restaurantId, serviceArea = '', index }) {
  const { add } = useCart();
  return <article className="menu-dish">
    <div className={`menu-dish-photo food-image-${(index % 6) + 1}`} style={dish.image ? { backgroundImage: `url("${imageUrl(dish.image)}")` } : undefined} />
    <div className="menu-dish-copy"><h3>{dish.name}</h3><p>{dish.description}</p><span className="dish-price">{money(dish.price)}</span></div>
    <button className="add-dish menu-add" onClick={() => add(dish, restaurantId, serviceArea)} aria-label={`Add ${dish.name} to cart`}><Plus size={19} /></button>
  </article>;
}

function CartSummary({ compact = false }) {
  const { items, setQuantity, remove, message, clearMessage } = useCart();
  const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  return <aside className={`cart-summary ${compact ? 'cart-summary-compact' : ''}`}>
    <div className="cart-summary-head"><span className="cart-icon"><ShoppingBag size={18} /></span><div><h3>Your bag</h3><p>{items.reduce((sum, item) => sum + item.quantity, 0)} lovely thing(s)</p></div></div>
    {message && <div className="inline-alert"><span>{message}</span><button onClick={clearMessage} aria-label="Dismiss"><X size={15} /></button></div>}
    {!items.length ? <div className="cart-empty"><span className="cart-empty-icon">♡</span><b>A little something?</b><p>Your next favorite is waiting to be added.</p></div> : <>
      <div className="cart-lines">{items.map(item => <div className="cart-line" key={item._id}><div className="cart-line-copy"><b>{item.name}</b><span>{money(item.price)} each</span></div><div className="quantity-stepper"><button onClick={() => setQuantity(item._id, item.quantity - 1)} aria-label={`Remove one ${item.name}`}><Minus size={13} /></button><span>{item.quantity}</span><button onClick={() => setQuantity(item._id, item.quantity + 1)} aria-label={`Add one ${item.name}`}><Plus size={13} /></button></div></div>)}</div>
      <div className="cart-totals"><span>Subtotal</span><b>{money(total)}</b><span>Delivery</span><b className="free-delivery">On us</b></div>
      <div className="cart-total"><span>Total</span><strong>{money(total)}</strong></div>
      <Link to="/checkout" className="button button-primary cart-checkout">Good choice, checkout <ArrowRight size={17} /></Link>
    </>}
    <div className="cart-assurance"><ShieldCheck size={14} /> Safe, secure, and made with care</div>
  </aside>;
}

function CartPage() {
  const { items, remove, setQuantity, clear } = useCart();
  return <div className="page-shell page-shell-soft">
    <section className="section-wrap cart-page"><div className="page-title"><Link className="back-link" to="/restaurants"><ChevronLeft size={16} /> Keep exploring</Link><span className="eyebrow">YOUR VERY GOOD CHOICES</span><h1>Your bag.</h1><p>Take one last look. You're almost at the good part.</p></div>
      {!items.length ? <EmptyState title="Your bag is looking a little light" text="Find something lovely to eat, then come back here." action={<Link className="button button-primary" to="/restaurants">Find a restaurant <ArrowRight size={16} /></Link>} /> : <div className="cart-page-grid"><div className="cart-table">
        <div className="cart-table-header"><span>YOUR FOOD</span><span>QUANTITY</span><span>SUBTOTAL</span></div>
        {items.map(item => <div className="cart-table-row" key={item._id}><div className="cart-product"><div className="cart-product-image" style={item.image ? { backgroundImage: `url("${imageUrl(item.image)}")` } : undefined} /><div><b>{item.name}</b><span>{money(item.price)} each</span></div></div><div className="quantity-stepper"><button onClick={() => setQuantity(item._id, item.quantity - 1)} aria-label="Decrease"><Minus size={13} /></button><span>{item.quantity}</span><button onClick={() => setQuantity(item._id, item.quantity + 1)} aria-label="Increase"><Plus size={13} /></button></div><div className="cart-row-total">{money(item.price * item.quantity)}<button onClick={() => remove(item._id)} aria-label={`Remove ${item.name}`}><Trash2 size={15} /></button></div></div>)}
        <button className="clear-cart" onClick={clear}><Trash2 size={14} /> Clear your bag</button>
      </div><CartSummary /></div>}
    </section>
  </div>;
}

function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const [values, setValues] = useState({ identity: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const user = await login(values.identity, values.password);
      navigate(user.role === 'admin' ? '/admin' : user.role === 'restaurant_owner' ? '/owner' : location.state?.from || searchParams.get('next') || '/orders', { replace: true });
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return <AuthPage eyebrow="WELCOME BACK" title={<>Come on in.<br /><em>We've missed you.</em></>} subtitle="Sign in and get back to the good stuff." footer={<>New around here? <Link to="/register">Create an account <ArrowRight size={14} /></Link></>}>
    <form className="auth-form" onSubmit={submit}><FormError error={error} /><label>Email or username<input autoComplete="username" value={values.identity} onChange={event => setValues({ ...values, identity: event.target.value })} required placeholder="you@example.com" /></label><label>Password<input type="password" autoComplete="current-password" value={values.password} onChange={event => setValues({ ...values, password: event.target.value })} required placeholder="Your password" /></label><button className="button button-primary button-full" disabled={busy}>{busy ? 'Signing you in…' : 'Sign in'} <ArrowRight size={17} /></button></form>
  </AuthPage>;
}

function RegisterPage({ role = 'student' }) {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [values, setValues] = useState({ username: '', firstName: '', lastName: '', email: '', phone: '', address: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = key => event => setValues(current => ({ ...current, [key]: event.target.value }));
  async function submit(event) {
    event.preventDefault(); setBusy(true); setError('');
    try { await register({ ...values, role }); navigate(role === 'restaurant_owner' ? '/owner' : '/orders', { replace: true }); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  const isOwner = role === 'restaurant_owner';
  return <AuthPage eyebrow={isOwner ? 'JOIN THE HOSTELMANIA KITCHEN' : 'A GOOD THING STARTS HERE'} title={isOwner ? <>Bring your kitchen<br /><em>to hungry students.</em></> : <>Let's get you<br /><em>something delicious.</em></>} subtitle={isOwner ? 'Create your restaurant-owner account, then add your restaurant and menu.' : 'Create a student account for easier ordering and all the good stuff.'} footer={<>Already have an account? <Link to="/login">Sign in <ArrowRight size={14} /></Link>{!isOwner && <> · Run a restaurant? <Link to="/owner/register">Join as an owner</Link></>}</>}>
    <form className="auth-form register-form" onSubmit={submit}><FormError error={error} />
      <label>{isOwner ? 'Owner username' : 'Username'}<input autoComplete="username" value={values.username} onChange={set('username')} required minLength="3" /></label>
      <div className="form-row"><label>First name<input value={values.firstName} onChange={set('firstName')} required /></label><label>Last name<input value={values.lastName} onChange={set('lastName')} required /></label></div>
      <label>Email address<input type="email" autoComplete="email" value={values.email} onChange={set('email')} required /></label>
      <div className="form-row"><label>Phone<input type="tel" value={values.phone} onChange={set('phone')} required /></label><label>Password<input type="password" autoComplete="new-password" value={values.password} onChange={set('password')} required minLength="8" /></label></div>
      {!isOwner && <label>Delivery address <span className="optional-label">Optional for now</span><input value={values.address} onChange={set('address')} /></label>}
      <button className="button button-primary button-full" disabled={busy}>{busy ? 'Creating your account…' : isOwner ? 'Create owner account' : 'Create my account'} <ArrowRight size={17} /></button>
    </form>
  </AuthPage>;
}

function AuthPage({ eyebrow, title, subtitle, footer, children }) {
  return <div className="auth-page"><div className="auth-art"><Link className="brand brand-light" to="/"><span className="brand-mark"><CookingPot size={21} /></span><span>hostel<span className="brand-accent">mania</span><small>GOOD FOOD, GOOD MOOD</small></span></Link><div className="auth-art-copy"><span className="eyebrow eyebrow-light">{eyebrow}</span><h1>{title}</h1><p>{subtitle}</p></div><div className="auth-art-stamp"><span>COME<br />HUNGRY</span><UtensilsCrossed size={21} /></div></div><div className="auth-side"><div className="auth-box">{children}<div className="auth-footer">{footer}</div></div></div></div>;
}

function FormError({ error }) { return error ? <div className="form-error" role="alert">{error}</div> : null; }

function CheckoutPage() {
  const { user } = useAuth();
  const { items, clear } = useCart();
  const navigate = useNavigate();
  const [address, setAddress] = useState(user.address || '');
  const [city, setCity] = useState('');
  const [restaurant, setRestaurant] = useState(null);
  const [deliveryArea, setDeliveryArea] = useState(items[0]?.serviceArea || '');
  const [paymentMethod, setPaymentMethod] = useState('cod');
  const [loyalty, setLoyalty] = useState(null);
  const [paymentAvailability, setPaymentAvailability] = useState(null);
  const [redeemPoints, setRedeemPoints] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const maxRedeemable = Math.floor((subtotal * 0.5) / 50) * 100;
  const pointsUsed = redeemPoints ? Math.min(loyalty?.points || 0, maxRedeemable) : 0;
  const discount = pointsUsed * 0.5;
  const total = subtotal - discount;
  const onlinePaymentEnabled = paymentAvailability?.onlineCheckoutEnabled === true;
  const restaurantId = items[0]?.restaurantId;
  useEffect(() => {
    Promise.all([api('/loyalty'), api('/payments/availability')])
      .then(([rewards, availability]) => { setLoyalty(rewards); setPaymentAvailability(availability); })
      .catch(err => setError(err.message));
  }, []);
  useEffect(() => {
    if (!restaurantId) return;
    api(`/restaurants/${restaurantId}`).then(data => {
      setRestaurant(data);
      setDeliveryArea(current => data.serviceAreas?.some(area => area.toLocaleLowerCase() === current.toLocaleLowerCase()) ? current : '');
    }).catch(err => setError(err.message));
  }, [restaurantId]);
  async function placeOrder(event) {
    event.preventDefault(); if (!items.length) return;
    setBusy(true); setError('');
    try {
      const payload = {
        items: items.map(item => ({ dishId: item._id, quantity: item.quantity })),
        deliveryAddress: address,
        deliveryCity: city,
        deliveryArea,
        redeemPoints,
        pointsToRedeem: pointsUsed
      };
      if (paymentMethod === 'sslcommerz') {
        const result = await api('/payments/sslcommerz', { method: 'POST', body: JSON.stringify(payload) });
        window.location.assign(result.gatewayUrl);
        return;
      }
      const order = await api('/orders', { method: 'POST', body: JSON.stringify(payload) });
      clear();
      navigate(`/orders?placed=${order._id}`, { replace: true });
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return (
    <div className="page-shell page-shell-soft">
      <section className="section-wrap checkout-page">
        <div className="page-title">
          <Link className="back-link" to="/cart"><ChevronLeft size={16} /> Back to your bag</Link>
          <span className="eyebrow">ONE LAST THING</span>
          <h1>Let's make it<br /><em>official.</em></h1>
          <p>We’ll get the good stuff to the right place.</p>
        </div>
        {!items.length ? (
          <EmptyState title="Nothing to check out yet" text="Add a few favorite things to your bag first." action={<Link className="button button-primary" to="/restaurants">Browse restaurants</Link>} />
        ) : (
          <div className="checkout-grid">
            <form className="checkout-form" onSubmit={placeOrder}>
              <FormError error={error} />
              <div className="checkout-step">
                <span>01</span>
                <div>
                  <h3>Where should we bring it?</h3>
                  <p>Good food deserves a good address.</p>
                  {restaurant?.serviceAreas?.length > 0 && <label>Hostel or neighborhood
                    <select required value={deliveryArea} onChange={event => setDeliveryArea(event.target.value)}>
                      <option value="">Choose your area</option>
                      {restaurant.serviceAreas.map(area => <option value={area} key={area}>{area}</option>)}
                    </select>
                  </label>}
                  <label>Delivery address
                    <textarea rows="3" required maxLength="500" value={address} onChange={event => setAddress(event.target.value)} placeholder="House, street, neighborhood…" />
                  </label>
                  {paymentMethod === 'sslcommerz' && <label>City / district
                    <input required maxLength="100" value={city} onChange={event => setCity(event.target.value)} placeholder="Your city or district" />
                  </label>}
                </div>
              </div>
              <div className="checkout-step">
                <span>02</span>
                <div>
                  <h3>How would you like to pay?</h3>
                  <p>Wallet and card options depend on your configured merchant account.</p>
                  <label className={`payment-choice ${paymentMethod === 'cod' ? 'payment-choice-selected' : ''}`}>
                    <input type="radio" name="payment" value="cod" checked={paymentMethod === 'cod'} onChange={() => setPaymentMethod('cod')} />
                    <span><Truck size={18} /></span>
                    <div><b>Cash on delivery</b><small>Pay when your order arrives</small></div>
                    {paymentMethod === 'cod' && <Check size={17} />}
                  </label>
                  <label className={`payment-choice ${paymentMethod === 'sslcommerz' ? 'payment-choice-selected' : ''} ${onlinePaymentEnabled ? '' : 'payment-choice-disabled'}`}>
                    <input type="radio" name="payment" value="sslcommerz" disabled={!onlinePaymentEnabled} checked={paymentMethod === 'sslcommerz'} onChange={() => setPaymentMethod('sslcommerz')} />
                    <span><CreditCard size={18} /></span>
                    <div>
                      <b>Online wallet or card</b>
                      <small>{onlinePaymentEnabled ? 'Secure hosted checkout via SSLCOMMERZ' : paymentAvailability?.reason || 'Checking payment setup…'}</small>
                    </div>
                    {paymentMethod === 'sslcommerz' && <Check size={17} />}
                  </label>
                  <p className="payment-note"><ShieldCheck size={14} /> bKash/Nagad availability depends on your merchant account and gateway channels.</p>
                </div>
              </div>
              {loyalty?.points > 0 && maxRedeemable >= 100 && (
                <div className="loyalty-checkout">
                  <label><input type="checkbox" checked={redeemPoints} onChange={event => setRedeemPoints(event.target.checked)} /><span><b>Use rewards</b><small>{loyalty.points} points · 100 points = ৳50 off (up to 50% of subtotal)</small></span></label>
                  {redeemPoints && <p>Using {pointsUsed} points saves {money(discount)}.</p>}
                </div>
              )}
              <button className="button button-primary button-full checkout-submit" disabled={busy}>
                {busy ? 'Starting secure checkout…' : paymentMethod === 'cod' ? 'Place my order' : 'Continue to payment'} <ArrowRight size={17} />
              </button>
            </form>
            <aside className="checkout-summary">
              <span className="eyebrow">THE GOOD STUFF</span>
              <h3>Your order</h3>
              {items.map(item => <div className="checkout-line" key={item._id}><span><b>{item.quantity} ×</b> {item.name}</span><strong>{money(item.price * item.quantity)}</strong></div>)}
              <div className="checkout-line"><span>Subtotal</span><strong>{money(subtotal)}</strong></div>
              {discount > 0 && <div className="checkout-line"><span>Rewards discount</span><strong>−{money(discount)}</strong></div>}
              <div className="checkout-line"><span>Delivery</span><b className="free-delivery">On us</b></div>
              <div className="checkout-total"><span>Total to pay</span><strong>{money(total)}</strong></div>
              <p><Truck size={15} /> Usually delivered with a smile.</p>
            </aside>
          </div>
        )}
      </section>
    </div>
  );
}

function OrdersPage() {
  const { user } = useAuth();
  const state = useRemote(() => api('/orders'));
  const [notice, setNotice] = useState('');
  const [searchParams] = useSearchParams();
  useEffect(() => { if (searchParams.get('placed')) setNotice('Your order is in! The restaurant will take it from here.'); }, [searchParams]);
  useEffect(() => {
    const apiBase = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
    const events = new EventSource(`${apiBase}/api/orders/events`, { withCredentials: true });
    events.addEventListener('order-updated', () => state.refresh());
    return () => events.close();
  }, [user.id]);
  async function cancelOrder(id) {
    if (!window.confirm('Cancel this order?')) return;
    try { await api(`/orders/${id}/cancel`, { method: 'PATCH' }); await state.refresh(); }
    catch (error) { setNotice(error.message); }
  }
  async function submitReview(id, values) {
    try {
      await api(`/orders/${id}/review`, { method: 'POST', body: JSON.stringify(values) });
      await state.refresh();
      setNotice('Thanks for sharing your review.');
    } catch (error) { setNotice(error.message); }
  }
  return <div className="page-shell page-shell-soft"><section className="section-wrap orders-page"><div className="page-title"><span className="eyebrow">GOOD THINGS ARE ON THEIR WAY</span><h1>Your orders.</h1><p>Keep an eye on all the good things you’ve ordered.</p></div>{notice && <div className="success-alert"><Check size={17} /> {notice}<button onClick={() => setNotice('')}><X size={16} /></button></div>}
    {state.loading ? <Loading /> : state.error ? <ErrorState error={state.error} retry={state.refresh} /> : state.data?.length ? <div className="orders-list">{state.data.map(order => <OrderCard order={order} key={order._id} onCancel={cancelOrder} onReview={submitReview} />)}</div> : <EmptyState title="No orders just yet" text="Your next great meal is just a few clicks away." action={<Link className="button button-primary" to="/restaurants">Find something good <ArrowRight size={16} /></Link>} />}
  </section></div>;
}

function OrderCard({ order, onCancel, onReview }) {
  const [expanded, setExpanded] = useState(false);
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState('');
  const statusText = { pending: 'Received', 'in process': 'Preparing', 'out for delivery': 'Out for delivery', closed: 'Delivered', rejected: 'Cancelled' }[order.status] || 'Received';
  return (
    <article className="order-card">
      <div className="order-card-head">
        <div className="order-id"><span className={`status-mark status-${order.status?.replace(' ', '-')}`}><span /></span><div><span>ORDER PLACED</span><b>{new Date(order.createdAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}</b></div></div>
        <div className="order-place"><span>FROM</span><b>{order.restaurant?.name || 'HostelMania kitchen'}</b></div>
        <div className="order-status"><span>STATUS</span><b>{statusText}</b></div>
        <div className="order-total"><span>TOTAL</span><b>{money(order.total)}</b></div>
        <button className="order-expand" onClick={() => setExpanded(open => !open)} aria-label="Toggle order details">{expanded ? <ChevronDown size={19} /> : <ChevronRight size={19} />}</button>
      </div>
      {expanded && (
        <div className="order-card-details">
          <div>{order.items.map((item, index) => <div className="order-item" key={`${item.name}-${index}`}><span><b>{item.quantity} ×</b> {item.name}</span><span>{money(item.unitPrice * item.quantity)}</span></div>)}</div>
          {order.discountAmount > 0 && <div className="order-item"><span>Loyalty discount</span><span>−{money(order.discountAmount)}</span></div>}
          <div className="order-address"><MapPin size={15} /><span>{order.deliveryArea ? `${order.deliveryArea} · ` : ''}{order.deliveryAddress}</span></div>
          {!['closed', 'rejected'].includes(order.status) && <div className="customer-live-tracking"><b>{statusText}</b><p>The restaurant will update your order as it is prepared and delivered.</p></div>}
          <div className="order-tracking"><b>Order updates</b>{order.statusHistory?.map((event, index) => <div key={`${event.changedAt}-${index}`}><span className="tracking-dot" /><span><strong>{{ pending: 'Received', 'in process': 'Preparing', 'out for delivery': 'Out for delivery', closed: 'Delivered', rejected: 'Cancelled' }[event.status] || event.status}</strong>{event.note && ` · ${event.note}`}</span><small>{new Date(event.changedAt).toLocaleString()}</small></div>)}</div>
          <p className="payment-status">Payment: {order.payment?.method === 'sslcommerz' ? `Online · ${order.payment.status}` : 'Cash on delivery'}{order.loyaltyPointsEarned > 0 && ` · ${order.loyaltyPointsEarned} reward points earned`}</p>
          {order.status === 'pending' && <button className="button button-outline button-small" onClick={() => onCancel(order._id)}>Cancel order</button>}
          {order.status === 'closed' && (order.review
            ? <p className="review-thanks"><Star size={15} fill="currentColor" /> Your review: {order.review.rating}/5{order.review.comment && ` · “${order.review.comment}”`}</p>
            : <form className="order-review-form" onSubmit={event => { event.preventDefault(); onReview(order._id, { rating, comment }); }}><b>How was your order?</b><div className="review-controls"><label>Rating<select value={rating} onChange={event => setRating(Number(event.target.value))}>{[5, 4, 3, 2, 1].map(value => <option key={value} value={value}>{value} stars</option>)}</select></label><label>Your note<input maxLength="1000" value={comment} onChange={event => setComment(event.target.value)} placeholder="Tell us what you loved (optional)" /></label><button className="button button-primary button-small">Send review</button></div></form>)}
        </div>
      )}
    </article>
  );
}

function OwnerPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [section, setSection] = useState('restaurants');
  const [restaurants, setRestaurants] = useState([]);
  const [categories, setCategories] = useState([]);
  const [orders, setOrders] = useState([]);
  const [dishes, setDishes] = useState([]);
  const [selectedRestaurant, setSelectedRestaurant] = useState('');
  const [editingRestaurant, setEditingRestaurant] = useState(null);
  const [editingDish, setEditingDish] = useState(null);
  const [restaurantForm, setRestaurantForm] = useState({});
  const [dishForm, setDishForm] = useState({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function loadWorkspace() {
    setError('');
    try {
      const [ownedRestaurants, categoryList, ownerOrders] = await Promise.all([
        api('/owner/restaurants'), api('/categories'), api('/owner/orders')
      ]);
      setRestaurants(ownedRestaurants);
      setCategories(categoryList);
      setOrders(ownerOrders);
      setSelectedRestaurant(current => current || ownedRestaurants[0]?._id || '');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { loadWorkspace(); }, [user.id]);
  useEffect(() => {
    if (!selectedRestaurant) { setDishes([]); return; }
    api(`/owner/restaurants/${selectedRestaurant}/dishes`).then(setDishes).catch(err => setError(err.message));
  }, [selectedRestaurant]);
  useEffect(() => {
    const apiBase = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
    const events = new EventSource(`${apiBase}/api/owner/events`, { withCredentials: true });
    events.addEventListener('order-updated', () => api('/owner/orders').then(setOrders).catch(err => setError(err.message)));
    return () => events.close();
  }, [user.id]);

  function startRestaurantEdit(restaurant) {
    setEditingRestaurant(restaurant?._id || 'new');
    setRestaurantForm(restaurant ? {
      name: restaurant.name || '',
      category: restaurant.category?._id || restaurant.category || '',
      address: restaurant.address || '',
      phone: restaurant.phone || '',
      email: restaurant.email || '',
      website: restaurant.website || '',
      openingHours: restaurant.openingHours || '',
      closingHours: restaurant.closingHours || '',
      openingDays: restaurant.openingDays || '',
      image: restaurant.image || '',
      serviceAreas: (restaurant.serviceAreas || []).join(', ')
    } : {
      name: '', category: '', address: '', phone: '', email: '', website: '',
      openingHours: '', closingHours: '', openingDays: '', image: '', serviceAreas: ''
    });
    setError('');
  }

  async function saveRestaurant(event) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      const result = await api(`/owner/restaurants${editingRestaurant === 'new' ? '' : `/${editingRestaurant}`}`, {
        method: editingRestaurant === 'new' ? 'POST' : 'PATCH',
        body: JSON.stringify({ ...restaurantForm, serviceAreas: restaurantForm.serviceAreas.split(',').map(area => area.trim()).filter(Boolean) })
      });
      setEditingRestaurant(null);
      setSelectedRestaurant(result._id);
      setNotice('Restaurant details saved. Publish when your menu and service areas are ready.');
      await loadWorkspace();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function togglePublish(restaurant) {
    setBusy(true); setError('');
    try {
      await api(`/owner/restaurants/${restaurant._id}/publish`, {
        method: 'PATCH',
        body: JSON.stringify({ isPublished: !restaurant.isPublished })
      });
      setNotice(restaurant.isPublished ? 'Your restaurant is now hidden from students.' : 'Your restaurant and menu are now live for students.');
      await loadWorkspace();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  function startDishEdit(dish) {
    setEditingDish(dish?._id || 'new');
    setDishForm(dish ? {
      name: dish.name || '', description: dish.description || '',
      price: String(dish.price ?? ''), image: dish.image || '', isAvailable: dish.isAvailable
    } : { name: '', description: '', price: '', image: '', isAvailable: true });
    setError('');
  }

  async function saveDish(event) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      await api(`/owner/dishes${editingDish === 'new' ? '' : `/${editingDish}`}`, {
        method: editingDish === 'new' ? 'POST' : 'PATCH',
        body: JSON.stringify({ ...dishForm, restaurantId: selectedRestaurant })
      });
      setEditingDish(null);
      setNotice('Menu item saved.');
      setDishes(await api(`/owner/restaurants/${selectedRestaurant}/dishes`));
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function toggleDishAvailability(dish) {
    setBusy(true); setError('');
    try {
      await api(`/owner/dishes/${dish._id}`, {
        method: 'PATCH',
        body: JSON.stringify({ ...dish, price: dish.price, isAvailable: !dish.isAvailable })
      });
      setDishes(await api(`/owner/restaurants/${selectedRestaurant}/dishes`));
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function updateOrderStatus(order, status) {
    setBusy(true); setError('');
    try {
      await api(`/owner/orders/${order._id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) });
      setNotice('Order progress updated; the student can see the new status.');
      setOrders(await api('/owner/orders'));
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function signOut() {
    await logout();
    navigate('/login', { replace: true });
  }

  const sectionTitle = { restaurants: 'Your restaurants', menu: 'Menu & pricing', orders: 'Orders & delivery' }[section];
  if (loading) return <Loading label="Opening your restaurant workspace" />;

  return <div className="admin-layout owner-layout">
    <aside className="admin-sidebar">
      <Link className="brand brand-light" to="/"><span className="brand-mark"><CookingPot size={20} /></span><span>hostel<span className="brand-accent">mania</span><small>RESTAURANT DESK</small></span></Link>
      <div className="admin-nav-label">YOUR WORKSPACE</div>
      <nav>{[
        ['restaurants', UtensilsCrossed, 'Restaurants'],
        ['menu', CookingPot, 'Menu & pricing'],
        ['orders', ShoppingBag, 'Orders & delivery']
      ].map(([id, Icon, label]) => <button key={id} className={section === id ? 'active' : ''} onClick={() => { setSection(id); setEditingRestaurant(null); setEditingDish(null); setNotice(''); }}><Icon size={17} /><span>{label}</span></button>)}</nav>
      <div className="sidebar-bottom"><div className="admin-profile"><span className="avatar">{user.firstName?.[0]}</span><span><b>{user.firstName} {user.lastName}</b><small>Restaurant owner</small></span></div><button className="admin-logout" onClick={signOut}><LogOut size={16} /> Sign out</button></div>
    </aside>
    <main className="admin-main">
      <header className="admin-topbar"><div><Link to="/">HostelMania</Link><span>/</span><b>{sectionTitle}</b></div><Link className="text-link" to="/restaurants">View student site <ArrowUpRight size={14} /></Link></header>
      <section className="admin-content">
        <div className="admin-page-heading"><div><span className="eyebrow">WELCOME, {user.firstName?.toUpperCase()}</span><h1>{sectionTitle}</h1><p>Manage your restaurant, menu, and student orders.</p></div>{section === 'restaurants' && !editingRestaurant && <button className="button button-primary" onClick={() => startRestaurantEdit(null)}><Plus size={17} /> Add restaurant</button>}{section === 'menu' && selectedRestaurant && !editingDish && <button className="button button-primary" onClick={() => startDishEdit(null)}><Plus size={17} /> Add menu item</button>}</div>
        {error && <div className="form-error admin-error"><span>{error}</span><button onClick={() => setError('')}><X size={15} /></button></div>}
        {notice && <div className="success-alert"><Check size={16} /> {notice}<button onClick={() => setNotice('')}><X size={15} /></button></div>}
        {section === 'restaurants' && <>
          {editingRestaurant && <form className="auth-form owner-form" onSubmit={saveRestaurant}>
            <div className="owner-form-grid">
              <label>Restaurant name<input value={restaurantForm.name || ''} onChange={event => setRestaurantForm({ ...restaurantForm, name: event.target.value })} required maxLength="120" /></label>
              <label>Cuisine/category<select value={restaurantForm.category || ''} onChange={event => setRestaurantForm({ ...restaurantForm, category: event.target.value })} required><option value="">Choose category</option>{categories.map(category => <option value={category._id} key={category._id}>{category.name}</option>)}</select></label>
              <label className="owner-form-wide">Street address<input value={restaurantForm.address || ''} onChange={event => setRestaurantForm({ ...restaurantForm, address: event.target.value })} required maxLength="300" /></label>
              <label>Phone<input value={restaurantForm.phone || ''} onChange={event => setRestaurantForm({ ...restaurantForm, phone: event.target.value })} /></label>
              <label>Email<input type="email" value={restaurantForm.email || ''} onChange={event => setRestaurantForm({ ...restaurantForm, email: event.target.value })} /></label>
              <label className="owner-form-wide">Hostels/neighborhoods served <small>Separate each area with a comma. Students choose from these areas.</small><input value={restaurantForm.serviceAreas || ''} onChange={event => setRestaurantForm({ ...restaurantForm, serviceAreas: event.target.value })} placeholder="e.g. North Hall, Green Road" /></label>
              <label>Opening time<input value={restaurantForm.openingHours || ''} onChange={event => setRestaurantForm({ ...restaurantForm, openingHours: event.target.value })} /></label>
              <label>Closing time<input value={restaurantForm.closingHours || ''} onChange={event => setRestaurantForm({ ...restaurantForm, closingHours: event.target.value })} /></label>
              <label>Opening days<input value={restaurantForm.openingDays || ''} onChange={event => setRestaurantForm({ ...restaurantForm, openingDays: event.target.value })} placeholder="e.g. Every day" /></label>
              <label>Image URL or path<input value={restaurantForm.image || ''} onChange={event => setRestaurantForm({ ...restaurantForm, image: event.target.value })} /></label>
            </div>
            <div className="modal-actions"><button type="button" className="button button-outline" onClick={() => setEditingRestaurant(null)}>Cancel</button><button className="button button-primary" disabled={busy}>{busy ? 'Saving…' : 'Save restaurant'} <Check size={16} /></button></div>
          </form>}
          {restaurants.length ? <div className="owner-restaurant-list">{restaurants.map(restaurant => <article className="owner-restaurant-card" key={restaurant._id}><div><span className={`availability ${restaurant.isPublished ? 'available' : ''}`}>{restaurant.isPublished ? 'Published' : 'Draft'}</span><h3>{restaurant.name}</h3><p>{restaurant.address}</p><small>{(restaurant.serviceAreas || []).join(' · ') || 'Add at least one service area'} · {restaurant.category?.name || 'Uncategorized'}</small></div><div className="owner-card-actions"><button className="button button-outline button-small" onClick={() => { startRestaurantEdit(restaurant); setSelectedRestaurant(restaurant._id); }}>Edit details</button><button className="button button-primary button-small" disabled={busy} onClick={() => togglePublish(restaurant)}>{restaurant.isPublished ? 'Unpublish' : 'Publish'}</button></div></article>)}</div> : !editingRestaurant && <EmptyState title="Your restaurant starts here" text="Add your kitchen details and the hostels or neighborhoods you serve. Your menu will be visible after you publish." action={<button className="button button-primary" onClick={() => startRestaurantEdit(null)}>Add your restaurant <ArrowRight size={16} /></button>} />}
        </>}
        {section === 'menu' && <>
          {!restaurants.length ? <EmptyState title="Add your restaurant first" text="Your menu will belong to a restaurant you manage." action={<button className="button button-primary" onClick={() => { setSection('restaurants'); startRestaurantEdit(null); }}>Add restaurant</button>} /> : <>
            <label className="owner-select-restaurant">Restaurant<select value={selectedRestaurant} onChange={event => { setSelectedRestaurant(event.target.value); setEditingDish(null); }} aria-label="Choose restaurant">{restaurants.map(restaurant => <option value={restaurant._id} key={restaurant._id}>{restaurant.name}</option>)}</select></label>
            {editingDish && <form className="auth-form owner-form" onSubmit={saveDish}>
              <div className="owner-form-grid"><label>Dish name<input value={dishForm.name || ''} onChange={event => setDishForm({ ...dishForm, name: event.target.value })} required maxLength="120" /></label><label>Price (৳)<input type="number" min="0" step="0.01" value={dishForm.price || ''} onChange={event => setDishForm({ ...dishForm, price: event.target.value })} required /></label><label className="owner-form-wide">Description<textarea rows="3" maxLength="1000" value={dishForm.description || ''} onChange={event => setDishForm({ ...dishForm, description: event.target.value })} /></label><label className="owner-form-wide">Image URL or path<input value={dishForm.image || ''} onChange={event => setDishForm({ ...dishForm, image: event.target.value })} /></label></div>
              <div className="modal-actions"><button type="button" className="button button-outline" onClick={() => setEditingDish(null)}>Cancel</button><button className="button button-primary" disabled={busy}>{busy ? 'Saving…' : 'Save menu item'} <Check size={16} /></button></div>
            </form>}
            {!editingDish && dishes.length ? <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>MENU ITEM</th><th>PRICE</th><th>STATUS</th><th>ACTIONS</th></tr></thead><tbody>{dishes.map(dish => <tr key={dish._id}><td><b>{dish.name}</b><small className="table-subline">{dish.description}</small></td><td>{money(dish.price)}</td><td><span className={`availability ${dish.isAvailable ? 'available' : ''}`}>{dish.isAvailable ? 'Available' : 'Paused'}</span></td><td><div className="table-actions"><button onClick={() => startDishEdit(dish)}>Edit</button><button disabled={busy} onClick={() => toggleDishAvailability(dish)}>{dish.isAvailable ? 'Pause' : 'Resume'}</button></div></td></tr>)}</tbody></table></div> : !editingDish && <EmptyState title="Nothing on the menu yet" text="Add dishes and prices before you publish your restaurant." action={<button className="button button-primary" onClick={() => startDishEdit(null)}>Add menu item</button>} />}
          </>}
        </>}
        {section === 'orders' && (orders.length ? <div className="owner-order-list">{orders.map(order => {
          const next = { pending: ['in process', 'Accept & prepare'], 'in process': ['out for delivery', 'Mark out for delivery'], 'out for delivery': ['closed', 'Mark delivered'] }[order.status];
          const labels = { pending: 'Received', 'in process': 'Preparing', 'out for delivery': 'Out for delivery', closed: 'Delivered', rejected: 'Cancelled' };
          return <article className="owner-order-card" key={order._id}>
            <div className="owner-order-heading"><div><span>ORDER · {new Date(order.createdAt).toLocaleString()}</span><h3>{order.user?.firstName} {order.user?.lastName}</h3></div><span className={`availability ${order.status === 'closed' ? 'available' : ''}`}>{labels[order.status] || order.status}</span></div>
            <p><MapPin size={15} /> {order.deliveryArea ? `${order.deliveryArea} · ` : ''}{order.deliveryAddress}{order.deliveryCity ? `, ${order.deliveryCity}` : ''} · {order.user?.phone}</p>
            <div className="owner-order-items">{order.items.map((item, index) => <span key={`${item.name}-${index}`}>{item.quantity} × {item.name}</span>)}</div>
            <div className="owner-order-footer"><b>{money(order.total)}</b><div>{next && <button className="button button-primary button-small" disabled={busy} onClick={() => updateOrderStatus(order, next[0])}>{next[1]} <ArrowRight size={14} /></button>}{['pending', 'in process'].includes(order.status) && <button className="button button-outline button-small" disabled={busy} onClick={() => updateOrderStatus(order, 'rejected')}>Decline</button>}</div></div>
          </article>;
        })}</div> : <EmptyState title="No orders yet" text="New student orders for your published restaurants will show up here." />)}
      </section>
    </main>
  </div>;
}

function PaymentResultPage() {
  const [searchParams] = useSearchParams();
  const { clear, items } = useCart();
  const status = searchParams.get('status');
  const orderId = searchParams.get('order');
  const [checking, setChecking] = useState(status === 'success');
  const [verified, setVerified] = useState(false);
  useEffect(() => {
    if (status !== 'success' || !orderId) {
      setChecking(false);
      setVerified(false);
      return;
    }
    let active = true;
    setChecking(true);
    api('/orders')
      .then(orders => {
        if (active) setVerified(orders.some(order => order._id === orderId && order.payment?.status === 'paid'));
      })
      .catch(() => { if (active) setVerified(false); })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [status, orderId]);
  useEffect(() => { if (verified && items.length) clear(); }, [verified, items.length, clear]);
  const successful = verified;
  const cancelled = status === 'cancelled';
  const heading = checking ? 'Checking your payment…' : successful ? 'Payment confirmed.' : cancelled ? 'Checkout cancelled.' : 'Payment not confirmed.';
  const message = checking
    ? 'We’re checking the verified order status before confirming your payment.'
    : successful
      ? 'Your payment was verified. You can follow the order updates in your account.'
      : cancelled
        ? 'Your bag is still here if you want to try again or choose cash on delivery.'
        : 'We could not confirm a completed payment. Check your orders or place the order again.';
  return (
    <div className="page-shell page-shell-soft">
      <section className="section-wrap payment-result">
        <span className={`payment-result-icon ${successful ? 'is-success' : ''}`}>{successful ? <Check size={30} /> : cancelled ? <X size={30} /> : <ShieldCheck size={30} />}</span>
        <span className="eyebrow">SECURE CHECKOUT</span>
        <h1>{heading}</h1>
        <p>{message}</p>
        <div className="payment-result-actions">
          <Link className="button button-primary" to="/orders">View my orders <ArrowRight size={16} /></Link>
          {!successful && !checking && <Link className="button button-outline" to="/cart">Return to bag</Link>}
        </div>
      </section>
    </div>
  );
}

function AdminLoginPage() {
  const { login, user, logout } = useAuth();
  const navigate = useNavigate();
  const [identity, setIdentity] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (user?.role === 'admin') navigate('/admin', { replace: true }); }, [user, navigate]);
  async function submit(event) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const loggedIn = await login(identity, password);
      if (loggedIn.role !== 'admin') { await logout(); setError('This account does not have administrator access.'); return; }
      navigate('/admin', { replace: true });
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return <div className="admin-login-page"><div className="admin-login-card"><Link className="brand" to="/"><span className="brand-mark"><CookingPot size={21} /></span><span>hostel<span className="brand-accent">mania</span><small>GOOD FOOD, GOOD MOOD</small></span></Link><span className="eyebrow">ADMINISTRATION</span><h1>Welcome back.</h1><p>Sign in to manage HostelMania.</p><form className="auth-form" onSubmit={submit}><FormError error={error} /><label>Username or email<input value={identity} onChange={event => setIdentity(event.target.value)} required /></label><label>Password<input type="password" value={password} onChange={event => setPassword(event.target.value)} required /></label><button className="button button-primary button-full" disabled={busy}>{busy ? 'Signing in…' : 'Open admin dashboard'} <ArrowRight size={16} /></button></form><Link className="admin-back-link" to="/">← Back to the site</Link></div><div className="admin-login-aside"><div className="admin-aside-stamp"><Sparkles size={24} /><span>THE GOOD<br />STUFF STARTS<br />HERE</span></div></div></div>;
}

const adminSections = [
  { id: 'overview', label: 'Overview', icon: Sparkles },
  { id: 'orders', label: 'Orders', icon: ShoppingBag },
  { id: 'restaurants', label: 'Restaurants', icon: UtensilsCrossed },
  { id: 'dishes', label: 'Menu items', icon: CookingPot },
  { id: 'categories', label: 'Categories', icon: Leaf },
  { id: 'users', label: 'Students & owners', icon: Heart }
];
const adminConfig = {
  users: { title: 'Accounts', path: '/admin/users', fields: [
    { key: 'firstName', label: 'First name' }, { key: 'lastName', label: 'Last name' },
    { key: 'email', label: 'Email', type: 'email' }, { key: 'phone', label: 'Phone' }, { key: 'address', label: 'Address' }
  ] },
  categories: { title: 'Categories', path: '/admin/categories', fields: [{ key: 'name', label: 'Category name' }] },
  restaurants: { title: 'Restaurants', path: '/admin/restaurants', fields: [
    { key: 'name', label: 'Name' }, { key: 'category', label: 'Category', type: 'category' }, { key: 'address', label: 'Address' },
    { key: 'serviceAreas', label: 'Hostels/neighborhoods served (comma separated)', type: 'textarea' },
    { key: 'phone', label: 'Phone' }, { key: 'email', label: 'Email' }, { key: 'website', label: 'Website' },
    { key: 'openingHours', label: 'Opens' }, { key: 'closingHours', label: 'Closes' }, { key: 'openingDays', label: 'Days' }, { key: 'image', label: 'Image URL or path' },
    { key: 'isActive', label: 'Available to students', type: 'boolean' }, { key: 'isPublished', label: 'Published', type: 'boolean' }
  ] },
  dishes: { title: 'Menu items', path: '/admin/dishes', fields: [
    { key: 'name', label: 'Dish name' }, { key: 'restaurant', label: 'Restaurant', type: 'restaurant' },
    { key: 'description', label: 'Description', type: 'textarea' }, { key: 'price', label: 'Price (৳)', type: 'number' }, { key: 'image', label: 'Image URL or path' }
  ] }
};

function AdminPage() {
  const { user, loading, logout } = useAuth();
  const navigate = useNavigate();
  const [active, setActive] = useState('overview');
  const [data, setData] = useState([]);
  const [stats, setStats] = useState(null);
  const [categories, setCategories] = useState([]);
  const [restaurants, setRestaurants] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({});
  const [notes, setNotes] = useState({});

  useEffect(() => { if (!loading && (!user || user.role !== 'admin')) navigate('/admin/login', { replace: true }); }, [loading, user, navigate]);
  useEffect(() => {
    if (user?.role !== 'admin') return;
    Promise.all([api('/admin/categories'), api('/admin/restaurants')])
      .then(([cats, res]) => { setCategories(cats); setRestaurants(res); })
      .catch(err => setError(err.message));
  }, [user]);

  async function loadSection(section = active) {
    setError('');
    try {
      if (section === 'overview') { setStats(await api('/admin/dashboard')); return; }
      if (section === 'orders') {
        setData(await api('/admin/orders'));
        return;
      }
      const endpoint = section === 'users' ? '/admin/users' : adminConfig[section].path;
      setData(await api(endpoint));
    } catch (err) { setError(err.message); }
  }
  useEffect(() => { if (user?.role === 'admin') loadSection(active); }, [active, user]);

  async function removeItem(item) {
    if (!window.confirm(`Delete "${item.name || item.username || 'this record'}"?`)) return;
    const path = active === 'users' ? `/admin/users/${item._id}` : active === 'orders' ? `/admin/orders/${item._id}` : `${adminConfig[active].path}/${item._id}`;
    setBusy(true); setError('');
    try { await api(path, { method: 'DELETE' }); setNotice('Deleted successfully.'); await loadSection(); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  function startEdit(item) {
    setEditing(item?._id || 'new');
    setForm(item ? Object.fromEntries((adminConfig[active]?.fields || []).map(field => {
      const value = item[field.key];
      if (field.type === 'boolean') return [field.key, value !== false];
      return [field.key, Array.isArray(value) ? value.join(', ') : value && typeof value === 'object' ? value._id : value || ''];
    })) : active === 'restaurants' ? { isActive: true, isPublished: true } : {});
    setError(''); setNotice('');
  }
  async function saveForm(event) {
    event.preventDefault();
    const config = adminConfig[active];
    setBusy(true); setError('');
    try {
      await api(`${config.path}${editing === 'new' ? '' : `/${editing}`}`, {
        method: editing === 'new' ? 'POST' : 'PATCH',
        body: JSON.stringify(form)
      });
      setEditing(null); setNotice(`${config.title.slice(0, -1) || config.title} saved.`);
      await loadSection();
      const [cats, res] = await Promise.all([api('/admin/categories'), api('/admin/restaurants')]);
      setCategories(cats); setRestaurants(res);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  async function updateOrder(order, status) {
    setBusy(true); setError('');
    try { await api(`/admin/orders/${order._id}`, { method: 'PATCH', body: JSON.stringify({ status, note: notes[order._id] || '' }) }); setNotice('Order status updated.'); await loadSection(); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  async function toggleUser(customer) {
    setBusy(true); setError('');
    try { await api(`/admin/users/${customer._id}`, { method: 'PATCH', body: JSON.stringify({ isActive: !customer.isActive }) }); await loadSection(); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  async function signOut() { await logout(); navigate('/admin/login', { replace: true }); }
  if (loading || !user || user.role !== 'admin') return <Loading label="Opening your dashboard" />;

  return <div className="admin-layout">
    <aside className="admin-sidebar"><Link className="brand brand-light" to="/"><span className="brand-mark"><CookingPot size={20} /></span><span>hostel<span className="brand-accent">mania</span><small>THE KITCHEN DESK</small></span></Link><div className="admin-nav-label">YOUR WORKSPACE</div><nav>{adminSections.map(section => { const Icon = section.icon; return <button key={section.id} className={active === section.id ? 'active' : ''} onClick={() => { setActive(section.id); setEditing(null); setNotice(''); }}><Icon size={17} /><span>{section.label}</span>{section.id === 'orders' && active === section.id && <span className="admin-active-mark" />}</button>; })}</nav><div className="sidebar-bottom"><div className="admin-profile"><span className="avatar avatar-admin">{user.firstName?.[0] || 'H'}</span><span><b>{user.firstName} {user.lastName}</b><small>Administrator</small></span></div><button className="admin-logout" onClick={signOut}><LogOut size={16} /> Sign out</button></div></aside>
    <main className="admin-main"><header className="admin-topbar"><div><Link to="/">HostelMania</Link><span>/</span><b>{adminSections.find(item => item.id === active)?.label}</b></div><span className="admin-live"><span /> ALL SYSTEMS LOOK GOOD</span></header>
      <section className="admin-content"><div className="admin-page-heading"><div><span className="eyebrow">{new Date().toLocaleDateString(undefined, { weekday: 'long' }).toUpperCase()}, LET'S MAKE IT A GOOD ONE</span><h1>{active === 'overview' ? <>Good morning, {user.firstName} <span>✳</span></> : adminSections.find(item => item.id === active)?.label}</h1><p>{active === 'overview' ? 'Here’s what’s cooking across your restaurants.' : adminDescriptions[active]}</p></div>{adminConfig[active] && active !== 'users' && <button className="button button-primary" onClick={() => startEdit(null)}><Plus size={17} /> Add {active === 'dishes' ? 'menu item' : active === 'categories' ? 'category' : 'restaurant'}</button>}</div>
        {error && <div className="form-error admin-error"><span>{error}</span><button onClick={() => setError('')}><X size={15} /></button></div>}
        {notice && <div className="success-alert"><Check size={16} /> {notice}<button onClick={() => setNotice('')}><X size={15} /></button></div>}
        {active === 'overview' ? <AdminOverview stats={stats} setActive={setActive} /> : active === 'orders' ? <AdminOrders data={data} busy={busy} notes={notes} setNotes={setNotes} updateOrder={updateOrder} removeItem={removeItem} /> : active === 'users' ? <AdminUsers data={data} toggleUser={toggleUser} removeItem={removeItem} startEdit={startEdit} /> : <AdminRecords active={active} data={data} busy={busy} startEdit={startEdit} removeItem={removeItem} />}
      </section>
    </main>
    {editing && <AdminModal active={active} editing={editing} form={form} setForm={setForm} categories={categories} restaurants={restaurants} busy={busy} error={error} close={() => { setEditing(null); setError(''); }} submit={saveForm} />}
  </div>;
}

const adminDescriptions = {
  orders: 'Keep an eye on every order, from the first click to the happy ending.',
  restaurants: 'The neighborhood kitchens bringing the good stuff.',
  dishes: 'Freshly made things worth telling your friends about.',
  categories: 'Make it easy for hungry folks to find their kind of good.',
  users: 'The people who make this whole thing delicious.'
};

function AdminOverview({ stats, setActive }) {
  if (!stats) return <Loading label="Gathering the good news" />;
  const cards = [
    { label: 'Restaurants', value: stats.restaurants, icon: UtensilsCrossed, color: 'peach' },
    { label: 'Menu items', value: stats.dishes, icon: CookingPot, color: 'sage' },
    { label: 'Students', value: stats.customers, icon: Heart, color: 'lavender' },
    { label: 'Restaurant owners', value: stats.owners || 0, icon: UtensilsCrossed, color: 'sage' },
    { label: 'Orders', value: stats.orders, icon: ShoppingBag, color: 'yellow' }
  ];
  return <><div className="admin-stats">{cards.map(card => { const Icon = card.icon; return <button className={`admin-stat-card ${card.color}`} key={card.label} onClick={() => setActive(({ Restaurants: 'restaurants', 'Menu items': 'dishes', Students: 'users', 'Restaurant owners': 'users', Orders: 'orders' })[card.label])}><span className="admin-stat-icon"><Icon size={19} /></span><span>{card.label}</span><b>{card.value}</b><span className="stat-foot">Across your HostelMania <ArrowUpRight size={14} /></span></button>; })}</div><div className="admin-overview-lower"><div className="revenue-card"><span className="eyebrow">DELIVERED AND DONE</span><h2>{money(stats.revenue)}</h2><p>Sales from completed orders</p><div className="revenue-spark"><span /><span /><span /><span /><span /><span /><span /><span /><span /><span /><span /><span /></div></div><div className="admin-tip"><span className="tip-icon"><Sparkles size={20} /></span><div><span className="eyebrow">A LITTLE REMINDER</span><h3>Great food does the talking.</h3><p>Keep your menus fresh and your restaurant details up to date to help hungry neighbors find you.</p><button className="text-link" onClick={() => setActive('restaurants')}>Take a look <ArrowRight size={15} /></button></div></div></div></>;
}

function AdminRecords({ active, data, busy, startEdit, removeItem }) {
  const label = adminConfig[active].title;
  if (!data) return <Loading />;
  if (!data.length) return <EmptyState title={`No ${label.toLowerCase()} yet`} text="Add your first one to get things going." />;
  return <div className="admin-table-wrap"><table className="admin-table"><thead><tr>{active === 'categories' ? <><th>NAME</th><th>ADDED</th><th>ACTIONS</th></> : active === 'restaurants' ? <><th>RESTAURANT</th><th>OWNER</th><th>CATEGORY</th><th>ADDRESS</th><th>STATUS</th><th>HOURS</th><th>ACTIONS</th></> : <><th>MENU ITEM</th><th>RESTAURANT</th><th>PRICE</th><th>AVAILABILITY</th><th>ACTIONS</th></>}</tr></thead><tbody>{data.map(item => <tr key={item._id}>{active === 'categories' ? <><td><b>{item.name}</b></td><td>{new Date(item.createdAt).toLocaleDateString()}</td></> : active === 'restaurants' ? <><td><div className="table-main-cell"><div className="table-thumb" style={item.image ? { backgroundImage: `url("${imageUrl(item.image)}")` } : undefined}><UtensilsCrossed size={16} /></div><b>{item.name}</b></div></td><td>{item.owner ? `${item.owner.firstName} ${item.owner.lastName}` : 'Platform'}</td><td>{item.category?.name || '—'}</td><td>{item.address}</td><td><span className={`availability ${item.isActive && item.isPublished !== false ? 'available' : ''}`}>{!item.isActive ? 'Paused' : item.isPublished === false ? 'Draft' : 'Published'}</span></td><td>{item.openingHours || '—'}{item.closingHours ? ` – ${item.closingHours}` : ''}</td></> : <><td><div className="table-main-cell"><div className="table-thumb" style={item.image ? { backgroundImage: `url("${imageUrl(item.image)}")` } : undefined}><CookingPot size={16} /></div><b>{item.name}</b></div></td><td>{item.restaurant?.name || '—'}</td><td>{money(item.price)}</td><td><span className={`availability ${item.isAvailable ? 'available' : ''}`}>{item.isAvailable ? 'Available' : 'Paused'}</span></td></>}<td><div className="table-actions"><button onClick={() => startEdit(item)} disabled={busy}>Edit</button><button className="action-delete" onClick={() => removeItem(item)} disabled={busy}>Delete</button></div></td></tr>)}</tbody></table></div>;
}

function AdminUsers({ data, toggleUser, removeItem, startEdit }) {
  if (!data) return <Loading />;
  if (!data.length) return <EmptyState title="No student or owner accounts yet" text="New accounts will appear here." />;
  return <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>ACCOUNT</th><th>ROLE</th><th>CONTACT</th><th>ADDRESS</th><th>STATUS</th><th>ACTIONS</th></tr></thead><tbody>{data.map(account => <tr key={account._id}><td><div className="table-main-cell"><span className="avatar">{account.firstName?.[0]}</span><span><b>{account.firstName} {account.lastName}</b><small>@{account.username}</small></span></div></td><td>{account.role === 'restaurant_owner' ? 'Restaurant owner' : 'Student'}</td><td>{account.email}<small className="table-subline">{account.phone}</small></td><td>{account.address || '—'}</td><td><span className={`availability ${account.isActive ? 'available' : ''}`}>{account.isActive ? 'Active' : 'Paused'}</span></td><td><div className="table-actions"><button onClick={() => startEdit(account)}>Edit</button><button onClick={() => toggleUser(account)}>{account.isActive ? 'Pause' : 'Activate'}</button>{account.role !== 'restaurant_owner' && <button className="action-delete" onClick={() => removeItem(account)}>Delete</button>}</div></td></tr>)}</tbody></table></div>;
}

function AdminOrders({ data, busy, notes, setNotes, updateOrder, removeItem }) {
  const [statuses, setStatuses] = useState({});
  if (!data) return <Loading />;
  if (!data.length) return <EmptyState title="No orders in the kitchen yet" text="When the first order comes in, you’ll find it here." />;
  return <div className="admin-table-wrap"><table className="admin-table admin-orders-table"><thead><tr><th>ORDER</th><th>STUDENT</th><th>RESTAURANT</th><th>WHAT THEY ORDERED</th><th>TOTAL</th><th>PAYMENT</th><th>STATUS & UPDATE</th><th>ACTIONS</th></tr></thead><tbody>{data.map(order => <tr key={order._id}><td><b>#{order._id.slice(-6).toUpperCase()}</b><small className="table-subline">{new Date(order.createdAt).toLocaleDateString()}</small></td><td><b>{order.user?.firstName} {order.user?.lastName}</b><small className="table-subline">{order.deliveryArea ? `${order.deliveryArea} · ` : ''}{order.deliveryAddress}</small></td><td>{order.restaurant?.name || '—'}</td><td>{order.items.map(item => `${item.quantity} × ${item.name}`).join(', ')}</td><td><b>{money(order.total)}</b>{order.discountAmount > 0 && <small className="table-subline">−{money(order.discountAmount)} rewards</small>}</td><td><b>{order.payment?.method === 'sslcommerz' ? 'Online' : 'Cash'}</b><small className="table-subline">{order.payment?.status || 'not_required'}</small></td><td><div className="order-status-edit"><select value={statuses[order._id] || order.status} onChange={event => setStatuses(current => ({ ...current, [order._id]: event.target.value }))}><option value="pending">Received</option><option value="in process">Preparing</option><option value="out for delivery">Out for delivery</option><option value="closed">Delivered</option><option value="rejected">Cancelled</option></select><input placeholder="Add a note (optional)" value={notes[order._id] || ''} onChange={event => setNotes(current => ({ ...current, [order._id]: event.target.value }))} /><button className="button button-small button-primary" disabled={busy} onClick={() => updateOrder(order, statuses[order._id] || order.status)}>Update</button></div></td><td><button className="table-action-icon action-delete" onClick={() => removeItem(order)} aria-label="Delete order"><Trash2 size={15} /></button></td></tr>)}</tbody></table></div>;
}

function AdminModal({ active, editing, form, setForm, categories, restaurants, busy, error, close, submit }) {
  const config = adminConfig[active];
  if (!config) return null;
  const singular = { users: 'customer', categories: 'category', restaurants: 'restaurant', dishes: 'menu item' }[active];
  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}><div className="admin-modal"><div className="modal-head"><div><span className="eyebrow">THE DETAILS</span><h2>{editing === 'new' ? 'Add' : 'Edit'} {singular}</h2></div><button onClick={close} aria-label="Close"><X size={19} /></button></div><form className="auth-form admin-form" onSubmit={submit}>{error && <FormError error={error} />}{config.fields.map(field => <label key={field.key}>{field.label}{field.type === 'textarea' ? <textarea value={form[field.key] || ''} onChange={event => setForm(current => ({ ...current, [field.key]: event.target.value }))} required={field.key === 'name'} rows="3" /> : field.type === 'category' || field.type === 'restaurant' ? <select required value={form[field.key] || ''} onChange={event => setForm(current => ({ ...current, [field.key]: event.target.value }))}><option value="">Choose one</option>{(field.type === 'category' ? categories : restaurants).map(item => <option key={item._id} value={item._id}>{item.name}</option>)}</select> : field.type === 'boolean' ? <select value={String(form[field.key] ?? true)} onChange={event => setForm(current => ({ ...current, [field.key]: event.target.value === 'true' }))}><option value="true">Yes</option><option value="false">No</option></select> : <input type={field.type || 'text'} min={field.type === 'number' ? '0' : undefined} step={field.type === 'number' ? '0.01' : undefined} value={form[field.key] || ''} onChange={event => setForm(current => ({ ...current, [field.key]: event.target.value }))} required={['name', 'address', 'price', 'firstName', 'lastName', 'email', 'phone'].includes(field.key)} />}</label>)}<div className="modal-actions"><button type="button" className="button button-outline" onClick={close}>Not now</button><button className="button button-primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'} <Check size={16} /></button></div></form></div></div>;
}

function EmptyState({ title, text, action }) {
  return <div className="empty-state"><span className="empty-illustration"><CookingPot size={27} /></span><h3>{title}</h3><p>{text}</p>{action}</div>;
}

function NotFound() {
  return <div className="not-found"><span className="eyebrow">A WRONG TURN, MAYBE?</span><h1>That page<br /><em>isn't on the menu.</em></h1><p>Let’s get you back to something good.</p><Link to="/" className="button button-primary">Back to home <ArrowRight size={16} /></Link></div>;
}

export default App;
