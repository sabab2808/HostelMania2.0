# HostelMania

HostelMania is a food-ordering marketplace for hostel students. Students discover published restaurants by hostel or neighborhood, restaurant owners manage their own menus and orders, and administrators manage the whole platform. The application uses a React frontend backed by a Node.js/Express API and Supabase. The running application lives in `client/` and `server/`.

## Architecture and data

- **Frontend:** React 18, Vite, and React Router in `client/`.
- **Backend:** Node.js 20+ and Express in `server/`. It uses the Supabase service key for trusted server-side database/Auth operations and the publishable key for user authentication; both are backend-only in this application.
- **Database and authentication:** Supabase Postgres and Supabase Auth. `supabase/migrations/20261201173000_hostelmania_schema.sql` defines the application tables, indexes, constraints, RPC functions, and auth profile trigger. Passwords are stored and verified only by Supabase Auth; the application does not store password hashes.
- **Persistent tables:** `users`, `categories`, `restaurants`, `dishes`, `orders`, `reviews`, `promotions`, `review_reports`, `meal_bundles`, `group_orders`, `platform_settings`, `restaurant_favorites`, and `shopping_carts`. User profiles store referral codes and loyalty balances; restaurants store ownership, service areas, publication and verification state, and operating settings. Orders store item snapshots, payment, loyalty, and status history.
- **Starter catalog:** `shared/catalog.js` contains the starter restaurant/menu data used by the seed command. If public catalog requests fail because the database is unavailable, the client displays it as a clearly labeled, browse-only preview; ordering remains disabled until database-backed records are available. The starter data has no service-area assignments, so none are invented; owners/admins can add those later. The seed script upserts the starter catalog and configured admin; it does not delete existing records.
- **Browser storage:** Guest carts remain in `localStorage` until sign-in; signed-in student carts are stored in Supabase. The language preference remains in browser storage.

The backend exposes `/api/health`, `/api/auth/*`, catalog and service-area routes (`/api/categories`, `/api/areas`, `/api/restaurants/*`, `/api/dishes/popular`), student order/payment/review/referral/favorites routes, owner routes under `/api/owner/*`, and administrator routes under `/api/admin/*`. Available marketplace workflows include group ordering, scheduled orders, pickup points, dietary/allergen labels, student favorites, owner-created promotions, loyalty and configurable referral rewards, owner sales summaries, restaurant verification, and review reports. Restaurant owners can manage profiles, menus, orders, and promotions; owner-created restaurants require administrator approval before publication. Students choose a hostel/neighborhood manually; no GPS or external geocoding is used. `GET /api/health` returns HTTP 200 with `{ "status": "ok", "backend": "ok", "database": "connected" }` when the required Supabase tables respond, or HTTP 503 with `{ "status": "degraded", "backend": "ok", "database": "disconnected" }` otherwise. The API remains available in degraded mode if the initial database connection fails. Password recovery uses Supabase Auth email links; add `<CLIENT_URL>/reset-password` to the Supabase Auth redirect allowlist. The language switch currently translates selected shared labels rather than every page, and the PWA service worker does not yet provide server-driven push notifications. Meal bundles can be listed and managed by owners but do not yet have a purchase/redemption flow.

## Run locally

Requirements: Node.js 20 or newer and a Supabase project.

1. Copy `.env.example` to `.env` in the repository root (PowerShell: `Copy-Item .env.example .env`).
2. Set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SECRET_KEY` using the Supabase project API settings. Keep the secret key backend-only.
3. Apply all SQL files in `supabase/migrations` in filename order. For an automated apply, add a scoped Supabase personal access token as `SUPABASE_ACCESS_TOKEN` in `server/.env` with `database_migrations_read` and `database_migrations_write` permissions, then run `npm run db:migrate`. The command checks migration history and applies only missing files. Keep the token out of client variables and source control. Alternatively, apply every migration in order in the Supabase SQL Editor.
4. The latest migration enables the new-account 15% offer on its first three orders and owner-controlled admin roles. Set `ADMIN_USERNAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` in the backend environment; use the owner email configured by the migration for the master account. The seed command configures that account in Supabase Auth.
5. Install packages with `npm install`.
6. Load the sample restaurant/menu catalog with `npm run seed:catalog`. To also create or update the administrator in Supabase Auth, set `ADMIN_USERNAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` in the backend environment and run `npm run seed`.
7. Start the frontend and API with `npm run dev`.
8. Open `http://localhost:5173`. Students register at `/register`; restaurant owners register at `/owner/register`; the administrator sign-in is at `/admin/login`.

The server loads the root `.env` file and `server/.env`. Both are Git-ignored; prefer the root `.env` for local configuration. In deployment, set variables in the backend service's secret/environment settings instead. Never put `SUPABASE_SECRET_KEY`, the admin password, or other server secrets in a `VITE_*` variable or expose them to the client.

The seed command is safe to rerun: it upserts the sample categories, restaurants, and dishes and configures the administrator in Supabase Auth. It does not import old customer/admin accounts. Until the migration is applied and the catalog is seeded, API-backed workflows remain unavailable; the client may show a clearly labeled browse-only catalog preview.

## Vercel deployment

The repository is configured as a Vercel multi-service project with two services: `client` (the React/Vite app in `client/`) and `server` (the Express API in `server/`). Import the repository root (`./`) and choose **Import multi-service project**. The root `vercel.json` routes `/api/*` publicly to the server service and all other paths to the client service; the client service rewrites browser routes to `index.html`. No service bindings are needed because browser API requests use the public `/api` route and the backend connects directly to Supabase and SSLCOMMERZ.

In the Vercel project settings, add these environment variables:

- `NODE_ENV=production`
- `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SECRET_KEY`
- `CLIENT_URL=https://your-domain.example` (optional override; set it when using a custom domain)
- `ADMIN_USERNAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` if you use the seed/admin workflow
- `PUBLIC_API_URL=https://your-domain.example` if enabling SSLCOMMERZ callbacks
- SSLCOMMERZ and SMTP settings only when those integrations are configured

The backend derives the site origin from Vercel's production or deployment URL when `CLIENT_URL` is unset; same-origin mutations are checked against the incoming Vercel host. If you use a custom domain, set `CLIENT_URL` to that exact origin and add `<CLIENT_URL>/reset-password` to the Supabase Auth redirect allowlist. The client calls `/api` on the same domain by default; leave `VITE_API_URL` unset for this deployment. Never put server secrets in `VITE_*` variables. Apply migrations and seed the catalog separately from the Vercel build.

Vercel functions are stateless and may run on different instances. Order screens therefore refresh every 15 seconds instead of relying on the API's in-memory event stream. Configure a custom domain before enabling payment callbacks, and set `PUBLIC_API_URL` to that exact origin.

## Build and production configuration

- `npm run build` creates the static React build in `client/dist/`.
- `npm test` runs the server API tests; `npm run build` verifies the client production build.
- `npm run dev` starts the Vite frontend and API; `npm start --workspace server` starts only the API in production.
- For hosting outside Vercel, deploy the client as a static site and the API as a Node service. Set `VITE_API_URL` at client build time to the API origin.
- Set `CLIENT_URL` on the API to the exact client origin. For cookie-based sign-in, serve the client and API on the same site (for example, `www.example.com` and `api.example.com`) and use HTTPS in production.
- Set `PUBLIC_API_URL` to the public API origin used for payment callbacks. Add `<CLIENT_URL>/reset-password` to Supabase Auth's allowed redirect URLs for password recovery.
- Set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `ADMIN_USERNAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` as backend service secrets; never publish them in frontend environment variables.
- The starter catalog image files are served as part of the client at `/restaurant-images/` and `/dish-images/`.

## Online payments and premium ordering

Cash on delivery is always available. COD orders stay pending payment until the restaurant records cash received at handoff; an order cannot be marked delivered before collection is recorded. Optional online checkout uses SSLCOMMERZ's hosted payment page, so payment credentials stay on the API and card details are handled by the provider. Configure these backend-only environment variables:

- `SSLCOMMERZ_MODE=sandbox` or `live`
- `SSLCOMMERZ_STORE_ID` and `SSLCOMMERZ_STORE_PASSWORD` from your merchant account
- `PUBLIC_API_URL`, the public API origin that receives the provider's success/failure/cancel and IPN callbacks

The callback URL must be publicly reachable; use a secure HTTPS tunnel for sandbox testing and HTTPS in production. Keep `CLIENT_URL` set to the frontend origin. The integration checks the provider's server-side validation result, transaction ID, amount, and BDT currency before marking an order paid. Hosted checkout currently enforces the provider's documented ৳10–৳500,000 transaction range. Do not put merchant credentials in Vite/client variables or commit them.

The actual wallet/card options are controlled by SSLCOMMERZ and the channels enabled for your merchant account. bKash/Nagad availability must be confirmed with your provider before launch; this application does not implement a separate direct bKash or Nagad merchant API. Keep sandbox mode until the merchant account and callback flow have been tested end-to-end. Checkout keeps online payment disabled until these backend settings are valid.

Delivered orders can be reviewed once per order. Customers earn 1 point per ৳100 on delivery; every 100 points are worth ৳50, capped at 50% of the food subtotal. Points are reserved when an order is placed and restored on cancellation or payment failure.

## Restaurant owner workflow and courier data

Restaurant owners manage their restaurant profiles, service areas, menu items, and prices in `/owner`. Publishing makes an active restaurant visible to students in its listed hostel/neighborhood areas. Owners receive student orders in the dashboard and update their progress through preparation, delivery, and completion; students see the status history and live order updates.

The previous courier workflow has been retired: courier login and `/api/courier/*` endpoints are disabled, and courier links/GPS UI are removed. Courier/order-location fields remain in the Supabase schema for compatibility, but courier login and the courier workflow are retired.

Order placement and status emails are optional. The example environment uses Brevo SMTP (`smtp-relay.brevo.com`, port `587`, `SMTP_SECURE=false`). Set `SMTP_USER` to the SMTP username shown in Brevo and `SMTP_PASSWORD` to a Brevo SMTP key (not an API key); set `SMTP_FROM` to a sender on a domain verified with Brevo. Password recovery also uses these SMTP settings: the API creates a Supabase recovery link and sends it through this mail transport. Add the deployed client URL (including `/reset-password`) to the Supabase Auth redirect URL allowlist. Email delivery failures are logged and do not roll back an order. SMS is not enabled yet because its provider/API is still to be identified; do not configure a guessed endpoint. Email/SMS secrets must remain backend-only.

Live payment settlement and public deployment require your own Supabase project, merchant account, provider channel approval, HTTPS domains, and hosting configuration; those cannot be completed without those external accounts.
