# RxDesk — WhatsApp-first pharmacy operations

RxDesk is a multi-pharmacy SaaS prototype with two separate experiences:

- **Pharmacy owners and staff** use the RxDesk web workspace to manage their pharmacy account, medicines, stock and prices.
- **Customers** interact with their pharmacy through WhatsApp. There is no customer-facing RxDesk website, app or login portal in the product direction.
- AI prescription extraction is a draft aid only. A pharmacist must verify every line before any stock check, customer selection, quote, order or payment.

This repository is an early development build, not a production pharmacy system. It now uses MongoDB for pharmacy accounts, owner accounts, sessions and inventory. The WhatsApp test webhook remains a separate service and is not yet connected to registered pharmacy accounts or inventory. The admin now includes a synthetic-data pharmacist review queue; WhatsApp-to-queue delivery is a later integration.

## Local setup

Requirements: Node.js 22.16+ and a MongoDB deployment that supports transactions. MongoDB Atlas is the recommended option for this stage because Atlas clusters run as replica sets.

### 1. Create a MongoDB Atlas database

1. Create a MongoDB Atlas project and a cluster.
2. Create a database user with read/write access to the database you will use for RxDesk.
3. In Network Access, allow your current development IP address. Avoid allowing access from every IP address for a real deployment.
4. Copy the cluster connection string. Replace the username, password and database name as required. If the password contains special characters, URL-encode them.
5. Keep the connection string private. Never paste it into chat, commit it, or expose it in frontend code.

### 2. Configure the project

In PowerShell, from the project folder:

~~~powershell
Copy-Item .env.example .env
notepad .env
~~~

Set these values in .env:

~~~env
MONGO_URI=mongodb+srv://YOUR_DB_USER:YOUR_URL_ENCODED_PASSWORD@YOUR_CLUSTER.mongodb.net/?retryWrites=true&w=majority
MONGO_DB_NAME=rxdesk
HOST=127.0.0.1
PORT=3000
~~~

Keep the other optional integration settings blank until you are ready to configure them. The .env file is ignored by Git.

### 3. Install, test and start

~~~powershell
npm install
npm test
npm start
~~~

Open http://127.0.0.1:3000.

If the database connection is valid, RxDesk will create the required indexes automatically and show the pharmacy sign-in and registration screen. The first registration creates a pharmacy and its owner account. There are no preloaded demo pharmacies or terminal admin tokens in this version.

## Pharmacy registration and login

The registration form collects:

- Pharmacy name and owner/authorised contact name
- Business email and mobile number
- Pharmacy street address, city, state and Indian PIN code
- Optional drug licence number
- A password of 12–128 characters

A 10-digit Indian mobile number is normalized to the +91 country format. Other mobile numbers must be entered in international format.

On successful registration, RxDesk creates a pharmacy tenant and an owner account in one MongoDB transaction, then signs the owner in. Business email addresses are unique across the platform. The password is hashed with Node.js scrypt; plaintext passwords are never stored. Login uses an opaque, seven-day HTTP-only, SameSite cookie. Only a SHA-256 hash of the session token is stored in MongoDB, and expired sessions are removed by a TTL index.

The drug licence number is stored with status **unverified**. RxDesk does not currently verify licences or business identity. Email verification, password reset, two-factor authentication, staff invitations and role management are not implemented yet.

## MongoDB data model

The admin service creates these collections and indexes:

| Collection | Purpose |
|---|---|
| pharmacies | Pharmacy profile, address, licence details and account status |
| users | Owner login, password hash, role and pharmacy relationship |
| inventory | Medicine records, each scoped to one pharmacy |
| sessions | Hashed login tokens and expiry timestamps |
| prescriptions | Tenant-scoped prescription drafts, line decisions and pharmacist review audit trail |

The inventory collection has a unique compound index on pharmacyId + sku. The server derives the pharmacy ID from the authenticated session; the browser cannot choose another pharmacy by sending a different tenant ID. Inventory reads and writes are always scoped to that authenticated pharmacy.

Registration and full-catalogue inventory saves use MongoDB transactions. Use Atlas or another MongoDB replica-set deployment; a standalone local MongoDB server does not support these multi-document transactions.

## Pharmacist prescription review (synthetic test only)

The admin workspace has a Prescriptions section for testing pharmacist review with generated synthetic records. Select **Create test prescription** to create a sample containing two unverified draft medicine lines. For each line, review and correct the medicine name, strength, dosage form and optional quantity, then choose **Verify this line** or **Reject line**.

A prescription remains pending while any line is undecided. It becomes verified only when every line has been individually verified; it becomes rejected when all lines have been decided and at least one line was rejected. Each decision records the signed-in user and timestamp in an internal audit trail. Prescription reads and writes are scoped to the pharmacy ID from the authenticated session.

This queue is not connected to WhatsApp yet. The demo creation endpoint accepts only the explicit synthetic_test source and does not accept prescription images, patient details or free-form customer records. No inventory matching, customer selection, quoting, order or payment action is available from this queue. Do not enter real patient information or prescriptions in this development build.

## Inventory

After signing in, the owner can:

- View SKU count, total stock units, low-stock and out-of-stock counts, and estimated inventory value
- Search and filter the pharmacy's inventory
- Add, edit and remove medicine rows
- Download the CSV template, preview/import CSV rows and export the catalogue
- Save changes to MongoDB; data remains after the Node server restarts

CSV columns: SKU, Name, Strength, Form, Unit, Stock, Price (INR).

Use a consistent selling unit. If price is per strip, stock must also be counted in strips. SKU uniqueness is case-insensitive within each pharmacy. Prices are stored as integer paise.

## Admin API

- POST /api/auth/register — create pharmacy and owner account
- POST /api/auth/login — sign in
- GET /api/auth/me — restore the current session
- POST /api/auth/logout — revoke the current session
- GET /api/prescriptions — list the signed-in pharmacy's review queue
- POST /api/prescriptions/demo — create a synthetic test prescription (source must be synthetic_test)
- PATCH /api/prescriptions/:id/lines/:lineId — verify or reject one medicine line
- GET /api/inventory — read the signed-in pharmacy's inventory
- PUT /api/inventory — replace the signed-in pharmacy's inventory snapshot
- GET /health — service and database health check

The admin server binds to loopback by default. For a hosted deployment, configure HTTPS, set HOST=0.0.0.0, set PUBLIC_APP_URL to the exact HTTPS origin, and use production secure cookies. Do not expose a local development server publicly.

## WhatsApp Cloud API test service

The WhatsApp test webhook is intentionally separate from the admin application. It currently supports approved synthetic test recipients and AI draft reading only; it does not create a pharmacy admin prescription record, look up inventory, create orders or collect payments.

1. Create a Meta app with WhatsApp business messaging.
2. Configure a Meta test number and an approved test recipient.
3. Set WHATSAPP_ACCESS_TOKEN, META_APP_SECRET, WHATSAPP_VERIFY_TOKEN, WHATSAPP_GRAPH_VERSION and WHATSAPP_TENANTS_JSON in the hosting environment.
4. For image reading, also set OPENAI_API_KEY and OPENAI_MODEL.
5. Run npm run start:whatsapp as a separate HTTPS service. Do not use the admin service as the public webhook endpoint.
6. Use only synthetic images. The webhook returns a draft transcription; a pharmacist must verify every line.

Image bytes are retrieved into memory, checked and passed to the Vision extractor. They are not written to MongoDB or disk by the WhatsApp service. Provider retention and processing terms must be reviewed before any real-data use.

## Before a real-world pilot or production launch

This increment establishes persistent pharmacy accounts and tenant-scoped inventory, but it is not a production-ready pharmacy SaaS. Before entering real patient information or processing real prescriptions, add and review:

- Email verification, password reset, MFA, login throttling and account recovery
- Pharmacy and drug-licence verification, owner/staff onboarding and role permissions
- Audit logs, backups, retention/deletion policies, encryption and incident response
- Production security review, privacy/consent flows and applicable legal/regulatory requirements
- A pharmacist prescription-review queue connected to WhatsApp
- Verified prescription lines linked to the correct pharmacy inventory
- WhatsApp interactive item selection, pharmacist-approved quotes, order confirmation and payment workflow
- Per-pharmacy WhatsApp onboarding and encrypted Meta credentials

Do not enter real prescriptions, patient details or other sensitive health information into this development build. Do not use AI output as a dispensing instruction, substitute recommendation or clinical decision.


## Pharmacy WhatsApp onboarding (Preview)

The pharmacy workspace now includes a Meta Embedded Signup entry point at `/connect-whatsapp`. Each authenticated pharmacy starts a one-time signup session; the server exchanges Meta's authorization code, validates the business token and permissions, confirms the selected phone number belongs to the shared Messaging account, subscribes the app to that account's webhooks, and encrypts the token before saving the tenant connection.

Configure these environment variables on the **Preview** deployment only while testing:

- `META_APP_ID` — Meta app ID (not the Embedded Signup configuration ID).
- `META_EMBEDDED_SIGNUP_CONFIG_ID` — Facebook Login for Business configuration ID created for WhatsApp Embedded Signup v4/v5.
- `META_APP_SECRET` — existing server-only Meta app secret.
- `WHATSAPP_GRAPH_VERSION` — supported Graph API version, for example the version used by the Meta app.
- `WHATSAPP_TOKEN_ENCRYPTION_KEY` — existing base64-encoded 32-byte AES-256-GCM key.

The launch page opts into Embedded Signup v5 and accepts both v5 `messaging_account_ids` and v4 `waba_id` session payloads. Standard Cloud API onboarding requires a six-digit registration PIN entered by the pharmacy owner; it is sent to Meta for registration and is not stored. WhatsApp Business App coexistence skips number registration.

**Meta prerequisites:** accept the Tech Provider terms, configure Facebook Login for Business with WhatsApp Embedded Signup, allow the Preview domain in the Meta app's OAuth settings, subscribe the app to the required WhatsApp webhook fields (including `messages` and `account_update`), and obtain Advanced Access/App Review approval before onboarding external pharmacies. Tech Providers must also ensure the pharmacy adds a payment method to its Messaging account before it can send messages.

This code does not enable Production sending. Preview testing still requires Meta app roles/test assets, valid callback/webhook configuration, and an end-to-end test. Never put the app secret or access tokens in browser code or repository files.
