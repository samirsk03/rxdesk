# RxDesk — Vercel / Next.js migration

This branch moves the pharmacy dashboard and application API into one Next.js App Router project. Vercel serves both the UI and API from the repository root; MongoDB Atlas remains the database.

## Runtime layout

- `app/`: Next.js dashboard and API Route Handlers.
- `src/api-handler.js`: tenant-scoped authentication, pharmacy registration, inventory, prescription review, exact inventory matching, and test-only approval API.
- `src/vercel-db.js`: cached MongoDB connection and indexes for serverless functions.
- `app/api/webhooks/whatsapp/route.js`: Meta webhook endpoint. Incoming allowlisted test events are persisted to MongoDB before background processing.
- `src/whatsapp-vercel.js`: test-only webhook validation, durable event processing and pharmacist queue draft creation.
- `src/server.js`: retained as a local legacy server during migration; it is not used by the Vercel deployment.

## Vercel project setup

Import `samirsk03/rxdesk` into Vercel and use the repository root as the Root Directory. Framework Preset should be Next.js. Build Command: `npm run build`. Install Command: `npm install`. Output Directory: leave the Next.js default.

Set these server-side environment variables:

- `MONGO_URI` — MongoDB Atlas connection string.
- `MONGO_DB_NAME` — usually `rxdesk`.
- `OPENAI_API_KEY` and `OPENAI_MODEL` — optional until prescription image transcription is tested.
- `WHATSAPP_VERIFY_TOKEN`, `META_APP_SECRET`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_GRAPH_VERSION`, and `WHATSAPP_TENANTS_JSON` — Preview testing only.
- `WHATSAPP_TEST_MODE=true` — Preview environment only; keep false or unset in Production.

Never expose secrets through `NEXT_PUBLIC_*` variables or commit them to Git.

## Current WhatsApp boundary

The current migration only supports configured synthetic test recipients. The webhook persists message metadata and image IDs, not prescription image bytes. Image bytes are downloaded and processed in memory. A pharmacist must verify every extracted line before exact inventory matching and before the allowlisted test list can be sent.

The test webhook and outbound test-list endpoint are disabled when `VERCEL_ENV=production`. No customer order, stock reservation, deduction, payment, substitution, or clinical recommendation is created.

## Local development

1. Copy local secrets into `.env` (never commit it).
2. Run `npm install`.
3. Run `npm run dev`.
4. Open `http://localhost:3000`.

The legacy local server remains available as `npm run start:legacy` while comparing old and new behavior.

## Not production-ready yet

Before any live pharmacy onboarding, finish and verify: staff/RBAC screens, per-pharmacy delegated Meta asset and credential onboarding, production webhook routing, reliable scheduled retries/monitoring, full prescription workflow UI, privacy/retention controls, and end-to-end tests. Do not use real patient data in this migration build.
