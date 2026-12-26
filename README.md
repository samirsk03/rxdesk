# RxDesk — multi-pharmacy SaaS prototype (v0.3)

RxDesk is being built as a WhatsApp-first pharmacy workflow:

- **Pharmacy owners and staff** use the RxDesk web admin workspace to manage medicines, stock, prices and (in later milestones) prescription verification and orders.
- **Customers** interact with the pharmacy through WhatsApp only. There is no customer-facing RxDesk website, app or login portal in the product direction.
- AI extraction is a draft aid only. A pharmacist must verify every prescription line before any stock check, customer selection, quote, order or payment.

This repository is an early development prototype, not a production pharmacy system. The current demo uses two synthetic pharmacy tenants, in-memory inventory and local demo tokens. Node.js 22.16+; no external dependencies. The intended production stack is React/Vite, Express and MongoDB.

## Local pharmacy admin demo (Windows PowerShell)

```powershell
git clone https://github.com/samirsk03/rxdesk.git
cd rxdesk
npm test
npm start
```

Open http://127.0.0.1:3000. The page is the **pharmacy admin workspace** (not a customer portal).

1. Choose Green Cross or City Care from the pharmacy selector.
2. Copy that pharmacy's demo admin token from the server terminal and paste it into the sign-in screen.
3. Use Overview to see catalogue size, stock units, low-stock items, out-of-stock items and an estimated stock value.
4. Use Inventory to search/filter medicines, add/edit/remove rows, download the CSV template, import stock or export the current catalogue.
5. Select **Save changes** to write your draft inventory to the local demo API.

### Inventory CSV format

The template contains these required columns:

| Column | Meaning |
|---|---|
| SKU | Unique pharmacy stock code or barcode |
| Name | Medicine/brand name |
| Strength | Exact strength, e.g. 500 mg |
| Form | Dosage form, e.g. tablet, capsule, syrup |
| Unit | Selling unit, e.g. strip, tablet, bottle |
| Stock | Number of selling units currently in stock |
| Price (INR) | Selling price per selling unit, in rupees |

CSV import previews rows before applying them. Valid rows are imported; rows with errors are skipped and shown in the preview. A matching SKU updates the existing item; a new SKU adds an item. The pharmacy user must still select **Save changes** to update the demo inventory. Prices are converted to integer paise by the application. Keep stock quantities and selling units consistent—for example, if the price is per strip, stock must also be counted in strips.

The local demo token is printed in the terminal. Tokens and inventory reset on restart. This is not production authentication or durable storage. The local demo server binds to loopback only and must not be exposed publicly.

## WhatsApp Cloud API test service

This separate service supports approved test recipients. It can read synthetic test images when Vision is configured; it is not yet connected to the admin inventory, pharmacist queue, customer selection or order workflow. Review https://whatsappbusiness.com/policy/ before expansion.

1. Create a Meta app at https://developers.facebook.com/apps/ with WhatsApp business messaging. Use Meta's test phone number and verify your recipient number.
2. Copy the test access token, Phone Number ID, supported Graph API version and app secret. Generate a verification token locally using Node crypto randomBytes(32). Never share credentials in chat or commit them.
3. Set WHATSAPP_ACCESS_TOKEN, META_APP_SECRET, WHATSAPP_VERIFY_TOKEN, WHATSAPP_GRAPH_VERSION and WHATSAPP_TENANTS_JSON in the hosting environment. For AI image reading, also set OPENAI_API_KEY and OPENAI_MODEL. Keep both API keys server-side. The JSON keys are actual phone number IDs; each tenant includes slug, name and testRecipients (international digits, without +). The WhatsApp API token must be authorized for each configured number.
4. Run npm test and npm run start:whatsapp. Use a dedicated HTTPS test service on Render with build command npm test and start command npm run start:whatsapp. Do not expose npm start publicly. PORT is set by the host; locally use different ports for the two processes.
5. In Meta's WhatsApp webhook configuration, set the callback to https://YOUR-TEST-SERVICE/webhooks/whatsapp, enter your verification token, verify, subscribe to messages, and ensure the app is subscribed to the test WABA. GET /health checks the service.
6. Send Hi from your approved recipient. To test image reading, send only a synthetic image from an approved recipient after Vision is configured. RxDesk returns a draft list of visible medicine names, strengths, forms and quantities. A pharmacist must verify every line. This is not a quote, stock check, order or payment.

### WhatsApp image handling and privacy

- Meta sends a media ID in the webhook. RxDesk retrieves the image over HTTPS into temporary memory, checks the MIME type, size and SHA-256 checksum, then passes it to the Vision extractor.
- RxDesk does not write the image to Render disk, a local uploads folder or MongoDB. The temporary image data is eligible for release after processing; application code cannot guarantee immediate physical erasure from process memory.
- The Vision extractor sends the image to the OpenAI Responses API with store:false. This setting does not guarantee zero provider retention. Review the provider's current data controls and terms before any real-data pilot.
- Use synthetic test images only. Do not send real prescriptions or patient information to this test service.

## Next milestones

- Replace demo tokens and in-memory inventory with secure pharmacy accounts, role-based access, MongoDB persistence and tenant-scoped indexes.
- Add a pharmacist prescription-review queue to the admin workspace, connected to the WhatsApp image-reading service.
- Connect verified prescription lines to that pharmacy's inventory and prices.
- Build the customer selection and quantity experience using WhatsApp interactive messages/Flows only; no customer portal.
- Add pharmacist-approved quote, order confirmation, payment and fulfilment updates through the supported WhatsApp/payment integrations.
- Add pharmacy onboarding, per-pharmacy WhatsApp connection, consent/retention controls, audit logs, security review and production deployment.
- Evaluate AI extraction against pharmacist-verified synthetic or properly anonymised samples.

## Limitations

This is not a production pharmacy system or medical advice tool. The admin demo uses fictional inventory, no persistent database and no real customer records. The WhatsApp service is a test-only image-reading flow and does not yet create an admin prescription record or connect to inventory. Exact inventory matching is not clinical validation; AI can misread medicine details. Pharmacist verification is required before any stock decision, quote, customer selection, payment or dispensing. No stock is reserved by the current demo. Add durable queues, per-tenant secret management, idempotency, monitoring and appropriate privacy/security controls before any real-data pilot. No production Meta or Vision credentials are included in the repository.
