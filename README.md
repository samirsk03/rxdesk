# RxDesk — multi-pharmacy SaaS prototype (v0.2)

Development prototype. Two synthetic pharmacy tenants with separate stock, prices and admin tokens. Node.js 22.16+; no external dependencies. The intended production stack is React/Vite, Express and MongoDB.

## Local demo (Windows PowerShell)

\`\`\`powershell
git clone https://github.com/samirsk03/rxdesk.git
cd rxdesk
npm test
npm start
\`\`\`

Open http://127.0.0.1:3000. Choose Green Cross, click **Try sample**, then **Check availability & price**. Expected subtotal: ₹140.00, one out-of-stock item. Switch to City Care to see different inventory. In Inventory admin, use the token printed in the terminal for the selected pharmacy. Changes and tokens reset on restart. Prices are integer paise per selling unit. No automatic substitution or quantity inference.

## Optional AI vision

\`\`\`powershell
Copy-Item .env.example .env
notepad .env
\`\`\`

Set OPENAI_API_KEY and OPENAI_MODEL to a vision-capable model supporting Responses API structured outputs. Restart the local server. Upload only synthetic or properly anonymised test images and confirm the checkbox. The server requests store:false, which does not guarantee zero provider retention. Live AI connectivity has not been verified. Never commit .env or upload real patient data.

## WhatsApp Cloud API test service

This separate service supports approved test recipients. It can read synthetic test images when Vision is configured; it is not a production pharmacy workflow. Review https://whatsappbusiness.com/policy/ before expansion.

1. Create a Meta app at https://developers.facebook.com/apps/ with WhatsApp business messaging. Use Meta's test phone number and verify your recipient number.
2. Copy the test access token, Phone Number ID, supported Graph API version and app secret. Generate a verification token locally using Node crypto randomBytes(32). Never share credentials in chat or commit them.
3. Set WHATSAPP_ACCESS_TOKEN, META_APP_SECRET, WHATSAPP_VERIFY_TOKEN, WHATSAPP_GRAPH_VERSION and WHATSAPP_TENANTS_JSON in the hosting environment. For AI image reading, also set OPENAI_API_KEY and OPENAI_MODEL. Keep both API keys server-side. The JSON keys are actual phone number IDs; each tenant includes slug, name and testRecipients (international digits, without +). The WhatsApp API token must be authorized for each configured number.
4. Run npm test and npm run start:whatsapp. Use a dedicated HTTPS test service on Render with build command npm test and start command npm run start:whatsapp. Do not expose npm start publicly. PORT is set by the host; locally use different ports for the two processes.
5. In Meta's WhatsApp webhook configuration, set the callback to https://YOUR-TEST-SERVICE/webhooks/whatsapp, enter your verification token, verify, subscribe to messages, and ensure the app is subscribed to the test WABA. GET /health checks the service.
6. Send Hi from your approved recipient. Expect a tenant-specific greeting. To test image reading, send only a synthetic image from an approved recipient after Vision is configured. RxDesk returns a draft list of visible medicine names, strengths, forms and quantities. A pharmacist must verify every line. This is not a quote, stock check, order or payment.

### WhatsApp image handling and privacy

- Meta sends a media ID in the webhook. RxDesk retrieves the image over HTTPS into temporary memory, checks the MIME type, size and SHA-256 checksum, then passes it to the Vision extractor.
- RxDesk does not write the image to Render disk, a local uploads folder or MongoDB. The temporary image data is eligible for release after processing; application code cannot guarantee immediate physical erasure from process memory.
- The Vision extractor sends the image to the OpenAI Responses API with store:false. This setting does not guarantee zero provider retention. Review the provider's current data controls and terms before any real-data pilot.
- Use synthetic test images only. Do not send real prescriptions or patient information to this test service.

## Next milestones

- Durable message processing, MongoDB persistence, tenant-scoped indexes, authentication and roles.
- Privacy/consent, retention controls, audit logs, security review and a pharmacist verification workflow.
- AI evaluation against pharmacist-verified synthetic or properly anonymised samples.
- Secure customer portal, pharmacist approval, batch/expiry, reservations and payments only after approval and compliance review.
- SaaS onboarding, subscriptions, reporting and production deployment.

## Limitations

This is not a production pharmacy system or medical advice tool. The local demo uses fictional inventory, no persistent DB, no real customer records and no checkout. Exact matching is not clinical validation; AI can misread medicine details. Pharmacist verification is required before any stock decision, quote, payment or dispensing. The local demo binds to loopback only. The WhatsApp service verifies signatures, routes tenants and deduplicates messages in memory; restart or provider timeout can cause duplicates. Add durable queues, per-tenant secret management, idempotency, monitoring and appropriate privacy/security controls before production. No production Meta or Vision credentials are included in the repository.
