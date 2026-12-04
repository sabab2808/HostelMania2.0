<div align="center">
  <img src="client/public/icons/hostelmania.svg" alt="HostelMania mark" width="82" />
  <h1>HostelMania</h1>
  <p><strong>Good food, good mood.</strong><br />A neighborhood food marketplace made for hostel life.</p>
  <p>
    <img src="https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=20232A" alt="React 18" />
    <img src="https://img.shields.io/badge/Node.js-20%2B-339933?logo=nodedotjs&logoColor=white" alt="Node.js 20 or newer" />
    <img src="https://img.shields.io/badge/Database-Supabase-3FCF8E?logo=supabase&logoColor=white" alt="Supabase" />
    <img src="https://img.shields.io/badge/Payments-SSLCOMMERZ-7137C8" alt="Optional SSLCOMMERZ payments" />
    <img src="https://img.shields.io/badge/PWA-Installable-5A45FF?logo=pwa&logoColor=white" alt="Installable progressive web app" />
  </p>
</div>

<br />

> **The short version:** Students find food that serves their hostel, order for delivery or pickup, and follow progress. Restaurant owners run their kitchen from a dedicated workspace. Administrators keep the marketplace organized.

## 🍽️ The product at a glance

HostelMania brings students and local kitchens together in one simple ordering flow. People can browse restaurants by hostel or neighborhood, compare menus and delivery details, then place an individual or group order. Owners manage their restaurant, menu, availability, promotions, and incoming orders. Admins oversee the wider marketplace.

```mermaid
flowchart LR
    S[🎓 Student] -->|Find food · order · review| M((HostelMania))
    O[🍳 Restaurant owner] -->|Manage kitchen · menu · orders| M
    A[🛠️ Administrator] -->|Review · organize · support| M
    M --> W[⚛️ React web app]
    W --> API[🟩 Express API]
    API --> DB[(🟢 Supabase Auth + Postgres)]
    API -. optional .-> PAY[💳 SSLCOMMERZ hosted checkout]
    API -. optional .-> MAIL[✉️ SMTP email]
    classDef people fill:#f8ece5,stroke:#e2744e,color:#252a22
    classDef core fill:#eaf0e5,stroke:#536f4e,color:#252a22
    class S,O,A people
    class M,W,API,DB core
```

### Three workspaces, one marketplace

| 🎓 Students | 🍳 Restaurant owners | 🛠️ Administrators |
| --- | --- | --- |
| Discover restaurants by service area, cuisine, and search | Create a restaurant and submit it for review | Manage restaurants, categories, menu items, and accounts |
| Browse menus with dietary and allergen details | Set menus, prices, service areas, pickup points, and hours | Approve or reject owner restaurant submissions |
| Save favorites, use promotions, and manage a persistent cart | Receive orders and move them through preparation and handoff | Review order activity, reports, and referral reward settings |
| Choose delivery or pickup; schedule or join a group order | Create promotions and review sales insights | See a platform overview and resolve review reports |
| Track orders, earn loyalty points, and review completed meals | Manage more than one restaurant from the owner workspace | Keep the marketplace catalog and community in good shape |

### A typical order

```mermaid
sequenceDiagram
    actor Student
    participant App as HostelMania
    participant Kitchen as Restaurant
    participant Pay as Payment provider
    Student->>App: Choose a service area and add menu items
    Student->>App: Select delivery or pickup, then place order
    opt Online payment is configured
        App->>Pay: Start hosted checkout
        Pay-->>App: Confirm payment server to server
    end
    App->>Kitchen: Send the order to the owner workspace
    Kitchen-->>App: Update preparation and handoff status
    App-->>Student: Show order progress and notifications
    Student->>App: Review after completion
```

## 🎨 Visual design

The interface aims for a warm, calm feel that stays readable while someone is hungry and ordering from a phone.

| Color | Use | Hex |
| --- | --- | --- |
| 🟩 Sage green | Navigation, primary actions, kitchen identity | `#304a35` |
| 🟧 Warm orange | Highlights, active details, small moments of energy | `#e2744e` |
| 🟨 Soft yellow | Rewards and supporting accents | `#f0c77a` |
| ⬜ Warm paper | Main page background and breathing room | `#f8f6f1` |

**Type:** DM Sans for practical interface text, paired with Playfair Display for expressive headings. **Layout:** editorial restaurant cards, clear food photography, rounded controls, compact admin tables, and responsive grids. On narrow screens, the content reflows for touch and admin tables remain contained in their own scroll area.

## ✨ What you can do

- **Find the right kitchen:** browse published restaurants, search and filter the catalog, choose a hostel/neighborhood, and view delivery or pickup details.
- **Order your way:** add menu items to a guest or saved cart, schedule an order, organize a group order, and choose delivery or restaurant pickup.
- **Save and earn:** favorite restaurants, apply restaurant promotions, collect loyalty points, and use the new-customer offer when eligible.
- **Run a kitchen:** manage restaurant details, service areas, pickup points, menu availability, orders, promotions, and sales insights.
- **Keep the marketplace healthy:** review restaurant submissions, manage catalog records and accounts, moderate review reports, and configure referral rewards.
- **Use it on the go:** the client is an installable PWA and caches selected static assets. Order updates refresh periodically; server-driven push notifications are not implemented.

> **Current scope:** Meal bundles can be managed by owners but do not yet have a purchase/redemption flow. Bengali translation currently covers selected shared labels rather than every screen. These are known opportunities for future work.

## 🧭 Routes and workflows

| Route | Purpose |
| --- | --- |
| `/` | Marketplace home and featured kitchens |
| `/restaurants` | Search and browse restaurants |
| `/restaurants/:id` | Restaurant information and menu |
| `/cart` → `/checkout` | Review the cart and place an order |
| `/orders` | Student order history and progress |
| `/profile` | Account details, welcome offer, and order history |
| `/group/:code` | Join a group order |
| `/owner/register` → `/owner` | Register as an owner and manage restaurant operations |
| `/admin/login` → `/admin` | Sign in to the administration workspace |

Students choose their service area manually; the app does not use GPS or external geocoding. Owner-created restaurants require administrator approval before they appear to students.

## 🧱 How it is built

| Layer | Tools | Location |
| --- | --- | --- |
| Web client | React 18, Vite, React Router, Lucide icons | `client/` |
| API | Node.js 20+, Express | `server/` |
| Data and identity | Supabase Postgres and Supabase Auth | `supabase/migrations/` |
| Shared starter catalog | JavaScript catalog used by the seed script | `shared/catalog.js` |
| Hosting setup | Vercel multi-service routing | `vercel.json` |

```text
HostelMania/
├── client/                 React application and public assets
├── server/                 Express API, auth, payments, and email
├── shared/                 Starter restaurant and menu catalog
├── supabase/migrations/    Database schema and functions
├── package.json            Workspace commands
└── vercel.json             Client/API routing configuration
```

The server uses Supabase's privileged key for trusted database operations; it stays in the backend environment. Passwords are handled by Supabase Auth. Guest carts are stored in browser local storage; signed-in student carts are stored in Supabase.

## 🚀 Run locally

### Requirements

- Node.js 20 or newer
- A Supabase project

### Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env` at the repository root. Set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SECRET_KEY`. Keep the secret key backend-only.

3. Apply the SQL files in `supabase/migrations/` in filename order. You can use the Supabase SQL Editor, or configure a scoped `SUPABASE_ACCESS_TOKEN` in `server/.env` and run:

   ```bash
   npm run db:migrate
   ```

4. Load the sample catalog:

   ```bash
   npm run seed:catalog
   ```

   To also configure the administrator, set `ADMIN_USERNAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` in the backend environment and run `npm run seed`.

5. Start the client and API:

   ```bash
   npm run dev
   ```

6. Open [http://localhost:5173](http://localhost:5173).

The server loads the root `.env` and `server/.env`. Environment files are ignored by Git. Never put `SUPABASE_SECRET_KEY`, payment credentials, SMTP credentials, or admin passwords in `VITE_*` variables.

### Useful commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the client and API for local development |
| `npm test` | Run the API test suite |
| `npm run build` | Build the client for production |
| `npm run seed:catalog` | Upsert the starter catalog |
| `npm run db:migrate` | Apply missing Supabase migrations using the Management API |

## ☁️ Deployment

The repository is configured for a Vercel multi-service project: the client serves the React app and the server handles `/api/*`. Import the repository root as a multi-service project. Apply migrations and seed the catalog separately from the Vercel build.

Configure these variables in the backend service:

| Variable | Purpose |
| --- | --- |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` | Supabase connection and authentication |
| `CLIENT_URL` | Exact client origin; set this when using a custom domain |
| `ADMIN_USERNAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Optional administrator seed workflow |
| `SSLCOMMERZ_MODE`, `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD` | Optional hosted online checkout |
| `PUBLIC_API_URL` | Public API origin for payment callbacks |
| `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | Optional transactional and password recovery email |

For password recovery, add `<CLIENT_URL>/reset-password` to Supabase Auth's redirect URL allowlist. For non-Vercel hosting, deploy the client as a static site and the API as a Node service; set `VITE_API_URL` at client build time if the API is on a separate origin. Use HTTPS in production.

## 💳 Payments and rewards

Cash on delivery is always available. Optional online checkout uses SSLCOMMERZ's hosted payment page; card details are handled by the provider. The API validates the provider response, transaction ID, amount, and BDT currency before marking an order paid. Keep sandbox mode enabled until merchant credentials and callback URLs are configured and tested. Wallet/card channels depend on the merchant account; this project does not implement separate direct bKash or Nagad APIs.

Delivered orders can be reviewed once. Customers earn 1 point per ৳100 spent; 100 points are worth ৳50, up to 50% of food subtotal. Points are reserved when an order is placed and restored on cancellation or payment failure. Eligible new accounts can receive 15% off their first three orders.

## 🛡️ Reliability and operations

- `GET /api/health` reports whether the API and required database tables are available. If the database is disconnected, the API reports a degraded state and public catalog pages can show a clearly labeled, browse-only starter preview; ordering still requires database-backed data.
- The seed command upserts catalog entries and does not delete existing records.
- Vercel functions are stateless, so order screens refresh periodically rather than relying on an in-memory event stream.
- Email is optional. Delivery failures do not roll back an order. SMS is not enabled.
- The retired courier workflow is not exposed; legacy courier fields remain in the database schema for compatibility.

## 🗺️ Next opportunities

- Add purchase and redemption for owner-managed meal bundles.
- Extend Bengali translations across the complete student, owner, and admin experience.
- Add server-driven push notifications for order status changes.
- Add end-to-end browser coverage for student ordering and owner order handling.

---

<div align="center">
  <sub>Built for hungry students, neighborhood kitchens, and the people who keep them connected. 🍲</sub>
  <br />
  <sub>© 2026 Md. Sadman Al Islam Shabab · Sole owner of HostelMania. All rights reserved.</sub>
</div>
