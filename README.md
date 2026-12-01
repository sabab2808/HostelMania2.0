# HostelMania

HostelMania is a food-ordering marketplace for hostel students. Students discover published restaurants by hostel or neighborhood, restaurant owners manage their own menus and orders, and administrators manage the whole platform. The application uses a React frontend backed by a Node.js/Express API and MongoDB. The original PHP project remains in `HostelMania-PHP/` as a reference; the running application lives in `client/` and `server/`.

## Architecture and data

- **Frontend:** React 18, Vite, and React Router in `client/`.
- **Backend:** Node.js 20+, Express, and Mongoose in `server/`. The React app calls this API; MongoDB credentials are backend-only.
- **Database:** MongoDB Atlas (or a local MongoDB server), using the database named by `MONGODB_DB_NAME` (defaults to `hostelmania`).
- **Persistent collections:** `users`, `categories`, `restaurants`, `dishes`, `orders`, `reviews`, `promotions`, `reviewReports`, `mealBundles`, `groupOrders`, and `platformSettings`. User documents store favorite restaurant references, student referral codes, and loyalty balances; restaurants reference owners and store service areas, publication and verification state, and operating settings. Mongoose schemas define validation, timestamps, references, unique constraints, and query indexes. Orders embed item snapshots, payment, loyalty, and status history.
- **Static data:** The shared legacy catalog preserves the four restaurants, four categories, sixteen dishes, original descriptions/contact details/prices, and image filenames from the legacy PHP SQL dump. Restaurant and dish images are served by the client and match the original PHP assets. If public catalog requests fail because MongoDB is unavailable, the client displays this catalog as a clearly labeled, browse-only preview; ordering remains disabled until database-backed records are available. The legacy data has no service-area assignments, so none are invented; owners/admins can add those later. The seed script upserts the shared catalog and configured admin; it does not delete existing records.
- **Browser storage:** The cart is retained in `localStorage`; account, catalog, orders, reviews, and admin data are served by the API.

The backend exposes `/api/health`, `/api/auth/*`, catalog and service-area routes (`/api/categories`, `/api/areas`, `/api/restaurants/*`, `/api/dishes/popular`), student order/payment/review/referral/favorites routes, owner routes under `/api/owner/*`, and administrator routes under `/api/admin/*`. Available marketplace workflows include group ordering, scheduled orders, pickup points, dietary/allergen labels, student favorites, owner-created promotions, loyalty and configurable referral rewards, owner sales summaries, restaurant verification, and review reports. Restaurant owners can manage profiles, menus, orders, and promotions; owner-created restaurants require administrator approval before publication. Students choose a hostel/neighborhood manually; no GPS or external geocoding is used. `GET /api/health` returns HTTP 200 with `{ "status": "ok", "backend": "ok", "database": "connected" }` when MongoDB responds to a ping, or HTTP 503 with `{ "status": "degraded", "backend": "ok", "database": "disconnected" }` otherwise. The API remains available in degraded mode if the initial database connection fails. The language switch currently translates selected shared labels rather than every page, and the PWA service worker does not yet provide server-driven push notifications. Meal bundles can be listed and managed by owners but do not yet have a purchase/redemption flow.

## Run locally

Requirements: Node.js 20 or newer and a MongoDB Atlas cluster (or local MongoDB).

1. Copy `.env.example` to `.env` in the repository root (PowerShell: `Copy-Item .env.example .env`).
2. Set `MONGODB_URI` to the Atlas driver connection string, replacing its username/password placeholders with the actual credentials (URL-encode special characters in the password). Set `MONGODB_DB_NAME=hostelmania`, a random `JWT_SECRET` of at least 32 characters, and a strong `ADMIN_PASSWORD` of at least 12 characters. Configure `ADMIN_USERNAME` and `ADMIN_EMAIL` too. For Atlas, add the development machine or hosting service IP to the cluster's Network Access allowlist.
3. Install packages with `npm install`.
4. Load the sample restaurant/menu catalog and create/update the configured admin account with `npm run seed`.
5. Start the frontend and API with `npm run dev`.
6. Open `http://localhost:5173`. Students register at `/register`; restaurant owners register at `/owner/register`; the administrator sign-in is at `/admin/login`.

The server loads the root `.env` file and also reads `atlas-credentials.env` as a local fallback for the existing workspace setup. Both files are Git-ignored; prefer `.env` for new local configuration. In deployment, set the variables in the backend service's secret/environment settings instead. Never set `MONGODB_URI` as a `VITE_*` variable or expose it to the client.

The seed command is safe to rerun: it upserts the sample categories, restaurants, and dishes and applies the configured administrator credentials. It intentionally does not import the old SQL dump's customer/admin records because their password hashes use obsolete MD5 and include demo accounts. The legacy SQL file is retained as a data-migration reference.

## Build and production configuration

- `npm run build` creates the static React build in `client/dist/`.
- `npm test` runs the server API tests; `npm run build` verifies the client production build.
- `npm run dev` starts the Vite frontend and API; `npm start --workspace server` starts only the API in production.
- Deploy the client as a static site and the API as a Node service. Set `VITE_API_URL` at client build time to the API origin.
- Set `CLIENT_URL` on the API to the exact client origin. For cookie-based sign-in, serve the client and API on the same site (for example, `www.example.com` and `api.example.com`) and use HTTPS in production.
- Set `MONGODB_URI`, `MONGODB_DB_NAME`, `JWT_SECRET`, `ADMIN_USERNAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` as backend service secrets; never publish them in frontend environment variables.
- The starter catalog image files are served as part of the client at `/restaurant-images/` and `/dish-images/`.

## Online payments and premium ordering

Cash on delivery is always available. Optional online checkout uses SSLCOMMERZ's hosted payment page, so payment credentials stay on the API and card details are handled by the provider. Configure these backend-only environment variables:

- `SSLCOMMERZ_MODE=sandbox` or `live`
- `SSLCOMMERZ_STORE_ID` and `SSLCOMMERZ_STORE_PASSWORD` from your merchant account
- `PUBLIC_API_URL`, the public API origin that receives the provider's success/failure/cancel and IPN callbacks

The callback URL must be publicly reachable; use a secure HTTPS tunnel for sandbox testing and HTTPS in production. Keep `CLIENT_URL` set to the frontend origin. The integration checks the provider's server-side validation result, transaction ID, amount, and BDT currency before marking an order paid. Hosted checkout currently enforces the provider's documented ৳10–৳500,000 transaction range. Do not put merchant credentials in Vite/client variables or commit them.

The actual wallet/card options are controlled by SSLCOMMERZ and the channels enabled for your merchant account. bKash/Nagad availability must be confirmed with your provider before launch; this application does not implement a separate direct bKash or Nagad merchant API. Keep sandbox mode until the merchant account and callback flow have been tested end-to-end. Checkout keeps online payment disabled until these backend settings are valid.

Delivered orders can be reviewed once per order. Customers earn 1 point per ৳100 on delivery; every 100 points are worth ৳50, capped at 50% of the food subtotal. Points are reserved when an order is placed and restored on cancellation or payment failure.

## Restaurant owner workflow and legacy courier data

Restaurant owners manage their restaurant profiles, service areas, menu items, and prices in `/owner`. Publishing makes an active restaurant visible to students in its listed hostel/neighborhood areas. Owners receive student orders in the dashboard and update their progress through preparation, delivery, and completion; students see the status history and live order updates.

The previous courier workflow has been retired: courier login and `/api/courier/*` endpoints are disabled, and courier links/GPS UI are removed. Existing courier users and courier/order-location fields are retained in MongoDB rather than deleted, but old courier accounts cannot sign in to the retired workflow.

Order placement and status emails are optional. Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM` as backend environment variables. Email delivery failures are logged and do not roll back an order. SMS is not enabled yet because its provider/API is still to be identified; do not configure a guessed endpoint. Email/SMS secrets must remain backend-only.

Live payment settlement and public deployment require your own MongoDB, merchant account, provider channel approval, HTTPS domains, and hosting configuration; those cannot be completed without those external accounts.
