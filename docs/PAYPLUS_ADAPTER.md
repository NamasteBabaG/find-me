# PayPlus adapter (`src/infra/payment/payplus.ts`)

Written 2026-11-30 (Guy: PayPlus as the gateway). The acquirer is **Isracard** (Guy, 2026-12-02: terms closed, supplier
number issued, PayPlus account approved and opened). It is a setting of the PayPlus terminal; nothing in the code
depends on it. Guy is an **עוסק פטור**: every item is sent VAT-exempt (see Configuration). The adapter is built from
PayPlus's public REST documentation and, where the docs are silent, from PayPlus's official WooCommerce plugin.
The named-buyer run exercised the live PayPlus terminal on 8–9 December 2026. The evidence below qualifies the payment adapter for production purchase activation.

Built on Codex's `codex/findme-engine-handoff-20261126` (PayMe retired, durable manual refund in
`src/services/payment-refund.service.ts`): an admin refund is claimed in the database before PayPlus is called, and a
lost answer never sends a second refund.

## What it does

| Need | PayPlus call | Notes |
|---|---|---|
| Checkout | `POST PaymentPages/generateLink` | `amount` is in **major units** (29.9 = ₪29.90); the app keeps agorot/cents and converts at the edge. `more_info` carries our order id. `charge_method: 1` is an immediate charge (J4). The buyer is sent to `data.payment_page_link` exactly as returned; `data.page_request_uid` is stored as the provisional payment id. |
| Payment / refund callback | JSON POST to `/api/webhooks/payment` | Signed: the `hash` header is base64(HMAC-SHA256(body, secret key)), compared in constant time. The docs hash the re-serialised JSON and the official plugin the raw body; both forms are accepted, nothing else. `transaction_type` `Charge` → PAID, `Refund` → REFUNDED; `status_code` must be `000`. |
| Refund (admin) | `POST Transactions/RefundByTransactionUID` | `{transaction_uid, amount}` in major units. Success needs `results.status = success` **and** an approved (`000`) refund transaction. A definite error answer below HTTP 500 is a refusal (`ok:false`); anything else throws `PayPlusUnknownOutcome`. |
| Refund status | — | PayPlus has no call this adapter trusts to prove a refund did *not* happen, so the adapter has no `refundStatus`. After a lost refund answer the manual refund stays "in review" and a person checks the PayPlus dashboard; nothing is sent twice. |
| Missing charge callback | `POST Transactions/View` | The admin order page searches by exact `more_info` and compares the charge with the order. The lookup is read-only. The page can hold the checkout while the merchant resolves a refund in PayPlus. |

Base URLs: sandbox `https://restapidev.payplus.co.il/api/v1.0/`, live `https://restapi.payplus.co.il/api/v1.0/`.
Authentication: the `api-key` and `secret-key` headers on every call.

## FM-17a: checkout return observations

The preparation screen reads game status while the signed callback settles payment. The PayPlus release profiles
set `PAYMENT_RETURN_CONFIRM=observe`. The default and any unrecognized value select `off`.
In `observe`, after answering the authenticated return check, the server can make one read for a recent checkout:
`PaymentPages/ipn` with the saved page reference and related transactions requested, or `Transactions/View` with
the order reference when the callback has already replaced the page reference. The screen requests this once per
visit. An instance-local filter skips repeated attempts before the database write. A single unique AuditLog insert
admits at most one observation per order across all instances. It uses an observer-specific key and action, so the
base View reader can still check a pending order after rollback. A failed insert skips the call. A committed marker
remains after a timeout or restart. Checkout already calls PayPlus to open the payment page, so observation adds at
most one call per order above the traffic bounded by checkout.

The read has a four-second timeout and no retry or fallback. The `[payment:return-observe]` log contains the order
and game IDs, endpoint, counts and presence flags, and a simulated decision. Payment, refunds, holds, alerts and
generation use the existing paths. Diagnostic results and failures have no effect on the screen or the callback.

Known checkout behavior from the base release: when the Detectives path is no longer offered, resuming an existing
payment checks for an open order. A database outage recognized during that lookup yields the generic
`SERVICE_UNAVAILABLE` response.

## FM-17b: evidence needed before settlement changes

The parked branch is `148b043e`. Mocks cover a matching charge, a refund and a cancellation. The live terminal's
IPN and View shapes and reversal coverage still need evidence. Use separate recent test orders for a single charge,
a refund and a cancellation, and capture the first preparation-page observation after each action is visible in the
terminal. Check whether related rows are present and whether they expose the original charge reference.
The independent review left six P1 findings open:

1. Callback-session corroboration and stuck-order View checks discard reversal evidence. Signed Cancel and Void callback shapes are unverified.
2. A hold created after the worker's first check can still let it claim work and start painting.
3. Order-level alert deduplication can suppress a later hold. A failure after recording a hold but before sending its alert leaves no durable notification to retry.
4. Releasing a hold does not replay a signed charge acknowledged while held. The order can stay pending without another PayPlus delivery.
5. A refund event saved by the base release can be deduplicated before a hold is created. A replay needs to distinguish legacy evidence from a hold an operator already cleared.
6. An explicit empty related list may omit a real refund. Validate coverage on the terminal and define how settlement handles missing reversal evidence.

## Money rules that follow from the docs

- **No idempotency key.** Neither `generateLink` nor `RefundByTransactionUID` takes one.
- **Checkout retry contract** (`checkoutRetryLeavesUnreachableSale`, not idempotency). The link is the only way to pay and
  no saved-card token is ever sent, so a create retried after a lost answer leaves at most a page nobody was given. Once a
  link is stored it is returned again; no second page is made.
- **A signed callback is PayPlus's statement.** Its order reference (`more_info`), amount and currency are what the order
  service checks against the order in `order.service.ts`. A first charge must carry the stored `payment_request_uid`.
  **The first real charge (2026-12-07) did not**: it was signed, for the right order and amount, but its
  checkout reference did not match the `page_request_uid` returned by generateLink, and the charged order stayed PENDING.
  When a signed first charge has a missing or different session reference, the order service asks `Transactions/View` before its
  transaction whether the order has exactly one approved, uncancelled charge of that amount and currency, and whether
  it is this callback's `uid`. Only that yes stands in for the session reference (`payment:checkout-session-confirmed-by-provider`).
  A lookup that is unavailable or has yet to confirm the charge returns 503 and leaves the event unsettled for redelivery.
  Conflicting evidence returns 400. The audit keeps fingerprints of the checkout references and allowlisted
  `transaction` field names. The payment event retains the transaction and order references.
  Amounts with fractional minor units fail the callback parser. Replays of the same charge are idempotent.
- **The order's refund is recorded from the refund answer, not the callback.** A refund callback's `transaction.uid` is
  the refund's own transaction, and no documented field names the original charge. The order service therefore records
  such a callback as `payment:other-sale-refund` (answered 200) and does not close the world from it. The admin refund
  (`payment-refund.service.ts`) moves the order to REFUNDED when `RefundByTransactionUID` answers approved.
- **Partial refunds are a person's, not an order event.** A refund callback for less than the order's amount, in its
  currency, is recorded as `payment:partial-refund` (answered 200) and the order stays PAID.
- **Verified but irrelevant callbacks are acknowledged.** A signed callback that is not an approved charge or refund of
  one of our orders (a refund made in the PayPlus dashboard without `more_info`, a non-approved status, another
  transaction type) is answered 200 and changes nothing, so PayPlus does not resend it. An unsigned or unreadable body is
  rejected with 400.
- **Declined cards** return to the same checkout page with `declined=1` (`refURL_failure`); `send_failure_callback` is off,
  so failed attempts never reach the order.
- **Browser returns drop the buyer's details (payment-return-url/v1, 2026-12-08).**
  - PayPlus attaches transaction data to `refURL_success` and `refURL_failure`. In production this included a national
    ID, contact details and partial card details.
  - It arrives as GET (query) or POST (body), per the payment page's dashboard setting (docs: Website or App,
    "4. Callbacks and redirects").
  - All three refURLs point to `/api/payments/return/<base64url of the clean page>`. That route reads neither the query
    nor the body. It returns 303 to an allowed checkout destination with no-store and no-referrer headers.
  - In QA the browser POST reaches the redirect handler without a QA cookie. The destination and the signed
    payment webhook still require the usual QA access.
  - Set the page to **POST** in PayPlus's dashboard. With POST the details stay out of the URL on the way to us as well,
    including request logs.
  - `create_hash` only base64-encodes the customer object, so it is not a privacy measure.
- **Unknown outcome.** These throw `PayPlusUnknownOutcome` and nothing sends money again automatically:
  - a timeout (20 s, capped at 30 s) or transport error;
  - a non-JSON or non-object body;
  - HTTP 5xx;
  - a refund answer that says success without an approved refund transaction.
- **No buyer details kept.** Card digits, card holder name and customer ids from the callback never reach the payment
  event; only `transaction_type`, `uid`, `payment_request_uid`, `status_code` and `more_info` are kept.

## Configuration (Guy enters these in Vercel; never in the repo or chat)

- `PAYMENT_PROVIDER=payplus`
- `PAYPLUS_API_KEY`, `PAYPLUS_SECRET_KEY`: from the PayPlus dashboard. Sandbox and live are separate.
- `PAYPLUS_PAYMENT_PAGE_UID`: the terminal's hosted payment page.
- `PAYPLUS_ENVIRONMENT=sandbox` or `live`. There is no default to live.
- `PAYPLUS_VAT=exempt` (the default) or `included`:
  - **exempt** (an עוסק פטור): every item `vat_type: 2`, in ₪ and in $.
  - **included** (a licensed dealer): ₪ items `vat_type: 0`, VAT inside the price.
  - generateLink documents `vat_type` as 0 included, 1 not included, 2 exempt.
  - The top-level `paying_vat` is not sent: its effect is undocumented. The receipt is checked in gap 4.
  - The site says "final price", never "includes VAT", so the copy is true either way.
- `PURCHASING_ENABLED=testers` with `PURCHASE_TESTER_EMAILS` (comma-separated): the qualification run below.
- `APP_URL` must be a public https host: the callback URL is `${APP_URL}/api/webhooks/payment`.

Boot rules (`src/lib/env.ts`):
- `PAYMENT_PROVIDER=payplus` without all four settings refuses to boot.
- A PayPlus **sandbox** counts as a simulation: allowed on development/QA, refused on an active production shop
  (`sandbox-payments-in-production`).
- `PAYPLUS_ENVIRONMENT=live` with `PURCHASING_ENABLED=on` in production still refuses until every qualification gap is
  closed in code, with the evidence linked here.
- `PURCHASING_ENABLED=testers` in production needs the live terminal (never the mock or a sandbox) and at least one
  tester. Payment readiness reports it as `qualification`: ready for the named buyers, not qualified.

- A live terminal is refused outside production (`PAYPLUS_ENVIRONMENT=live is for production only`). On QA and
  development `PURCHASING_ENABLED` gates nothing, so live keys there would take money from anyone with access.
  - Production must be stated explicitly: `APP_ENV=production`, not the NODE_ENV fallback.
  - On Vercel it must be the production deployment (`VERCEL_ENV=production`). A preview built from the same settings
    never takes real money.
- `testers` needs `ENGINE_RELEASE=launch-v1` (the qualified engine with generation on), so a real charge is always painted
  and delivered.
- `off` on a real terminal with real generation boots as `closed`: no new sales, while orders already paid are painted
  and their callbacks and refunds keep working. Ending a run never takes settlement down with it.
  - A PayPlus page handed out before `off` can still be paid: the adapter has no checkout-close call. Such a payment is
    settled like any other: PAID, painted and refundable.

**Who gets through in a testers run** (`src/lib/purchasing.ts`). Production stays closed to everyone else:
- **Pages:** the create steps and the family world purchase show the prelaunch page unless the signed-in session's email
  is a tester.
- **Server actions and the photo upload:** they refuse the same way.
- **`startCheckout`:** also refuses unless the checkout email (the one that pays and receives the game) is a tester,
  before any read or write.
- **Return to a saved payment page** (`/checkout/close`): shown only to someone who may buy now. Cancelling and support
  stay available to everyone.
- **Not changed:** QA and development ignore `testers`.
- **Deliberate exception:** the owner's photo replacement for a game already paid that needs a new photo
  (`/api/games/[gameId]/photo`, `NEEDS_NEW_PHOTO`) stays open. It repairs a paid order and sells nothing.

**Saved quotes.** A provider attempt keeps the amount it was made with. If the launch price ends, or starts, meanwhile,
checkout shows that amount and:
- **a saved page:** returns the buyer to that same page;
- **an attempt whose answer was lost:** retries it after its lease, with the same order id and the stored amount, under
  the retry contract;
- **an unkeyed attempt from before checkout keys:** also keeps its quote.

Before this, a changed quote stranded the attempt, and PayPlus has no close call to release it. Only an order no
provider has seen is repriced. Another currency waits.

**Refund answers.**
- An approval closes the order only with all of these:
  - HTTP 2xx;
  - `results.status success`;
  - `status_code 000`;
  - `data.transaction.amount` equal to what was asked, exact to the agora (29.899 is not 29.90).
- An error envelope around an approved transaction contradicts itself, so it is unknown, not a refusal.
- Anything unknown leaves the manual refund in review, and nothing is sent again.
- The documented answer (RefundByTransactionUID, last updated 28 May 2025) carries `data.transaction` with `uid`,
  `type`, `status_code`, `amount` and `currency`, and nothing that names the original charge.
- The adapter logs the answer's allow-listed shape (`[payplus] refund answer`: keys, type, status, amount, currency; no
  card or customer data). That log is the evidence for gap 3.

## Prices (same branch)

- List price: ₪39.90 / $14.90 per world, no discount for an additional world (`WORLD_PRICES`).
- Launch price: ₪29 / $14 (`LAUNCH_WORLD_PRICES`, Guy 2026-12-10), shown while `LAUNCH_PRICE_UNTIL` (an ISO date-time) is in the
  future. Unset means list prices. On launch day set it to the end of the matching date one calendar month later in Israel, e.g. `2027-01-09T23:59:59+02:00` for a 9 December opening.
- The site shows the launch price with the list price struck through and the end date (Asia/Jerusalem).

## Live qualification evidence · 8–9 December 2026

- **Charge and fulfillment.** On 8 December an approved real PayPlus charge settled the order and delivered one 27-hide game. On 9 December the ledger recorded one accepted PayPlus paid event and a verified webhook corroborated by the provider transaction lookup. The running webhook accepts signed JSON POSTs. The exact matching signature form and user agent were not captured by that build, so both supported signature forms remain verified in tests.
- **Refund and documents.** On 9 December the admin refund API recorded a confirmed full same-day cancellation and the order moved to REFUNDED. The owner verified an Invoice+ receipt without VAT and a corresponding negative receipt. A separate refund webhook and a credit after batch settlement were not observed. The successful refund API response is the recorded evidence for this cancellation, and any ambiguous answer still requires reconciliation before a retry.
- **Browser return.** Browser POSTs discard PayPlus's transaction fields and redirect to a clean page. The wait screen can show that the authenticated PayPlus lookup found the order's charge. Only a verified signed payment callback records PAID and starts generation. The pending screen offers help with the existing payment.
- **Old checkout records.** Admin can close an unissued checkout after confirming that it has no saved payment page, provider reference, active claim or payment event. A checkout held for a dashboard refund can be recorded as refunded when PayPlus View confirms a full cancellation of the matching charge. Neither action sends money.

**Codex review of 31407d01 (2026-12-02): MERGE AFTER FIXES.** Fixed on the branch:
- the saved-page link;
- qualification scoped to production and to the qualified engine;
- `off` settles instead of failing readiness;
- live keys refused outside production;
- clean full refunds only;
- saved quotes honoured;
- `paying_vat` dropped;
- an end-to-end money path test (`payplus-money-path.test.ts`: checkout, a signed charge delivered twice, one queued
  game, the admin refund, PayPlus's refund callback, and unclean refund answers).

**Codex re-review of 12ad648b (2026-12-02): MERGE AFTER FIXES.** Fixed on the branch:
- live PayPlus bound to an explicit `APP_ENV=production` and to Vercel's production deployment;
- refund amounts exact to the agora;
- a contradictory error envelope stays unknown;
- a lost dispatch (keyed or unkeyed) is retried at its stored quote, and checkout shows that quote;
- the refund answer's shape is logged for gap 3.

## Production qualification profile

Guy creates the hosted payment page, enables Invoice+ receipts, and sets the production environment in the dedicated
`find-me-production` project. `PAYPLUS_VAT` defaults to `exempt`. The two PayPlus keys, Page UID, `PURCHASE_TESTER_EMAILS`,
and `ADMIN_EMAILS` belong in the production environment. Use the full settings in [`ENGINE_LAUNCH_V1.md`](ENGINE_LAUNCH_V1.md),
including the authorized `GENERATION_DAILY_CENTS` and the selected Kingdom release (v7 or v8). The profile pins live
PayPlus, `PURCHASING_ENABLED=testers`, the canonical `APP_URL=https://findmeworlds.com`, and `launch-v1`.

The release lane runs the following from a clean, linked production checkout. Each evidence file is a fresh sanitized
observation for the exact commit. Use version `findme-production-payplus-qualification/v1`, the profile's non-secret
`environment` values from `scripts/production-prelaunch-proof.mjs`, and booleans for credential and allowlist presence.
Keep the credential-bound `app` schema, `findme_runtime`, all-table RLS, and the synthetic database probe. The exact push
must pass Quality gate, including the production build and private-asset audit.

```powershell
node scripts/deploy-production-prelaunch.mjs --check --preflight <evidence.json> --profile payplus-qualification
node scripts/deploy-production-prelaunch.mjs --deploy --preflight <evidence.json> --profile payplus-qualification
node scripts/deploy-production-prelaunch.mjs --verify-live --preflight <fresh-evidence.json> --profile payplus-qualification
```

Stage with `--skip-domain`. Standard Protection keeps generated deployment URLs behind Vercel Authentication while
allowing public traffic on the production domain. After confirming the staged build, the release lane assigns the
verified canonical domain on the dedicated project and runs `--verify-live` before the first charge. That command
requires the same full commit on both `/api/health` and the webhook. Public PayPlus health exposes only `ok`, the short
commit and `paymentQualification.purchasing`. When the operator process has the existing production `CRON_SECRET`,
the command also verifies the protected report for providers, engine, VAT, callback origin and player review. A signed-in
admin can see the same report. Keep the secret out of the evidence file and command arguments.

The webhook check sends an unsigned JSON POST with the PayPlus user agent and requires the application's HTTP 400
signature rejection. That POST is anonymous. The supervised purchase records evidence of the signed charge, receipt,
game delivery, refund and corresponding document.

## Public purchase profile

Ship Wave 0 to the canonical domain first with `payplus-qualification` and confirm `purchasing=testers` there. Keep
that deployment as the rollback target. Stage `payplus-public` separately with exact-commit CI, protected staging,
production database evidence and preflight version `findme-production-payplus-public/v1`. The profile pins
`PURCHASING_ENABLED=on`, `GENERATION_DAILY_CENTS=15000` ($150 per day) and `LAUNCH_PRICE_UNTIL`. The date helper in
`scripts/production-prelaunch-proof.mjs` computes the expiry in UTC for 23:59:59 in Israel one calendar month after
the first public opening. If the initial promotion slips to a different Israeli date, regenerate the expiry and
stage a new build. For a re-release of the open shop, capture the current expiry from authenticated production
health before rotating credentials. Record it as `existingLaunchPriceUntil` in sanitized preflight evidence and
use the same value for `environment.LAUNCH_PRICE_UNTIL`. The gate requires both timestamps to match.

Before assigning the domain, use the protected staged URL to check both health responses, the anonymous creation wizard
and the visible launch price. After assignment, repeat these checks on the canonical domain. For `--verify-live` with
`payplus-public`, supply the existing production `CRON_SECRET` in the operator process environment. The command
checks the public response and short and full commit, the runtime settings (including price expiry and daily cap)
through authenticated health, and anonymous webhook ingress.

### Initial production setup (2026-12-02)

These settings are for `find-me-production`. The legacy `find-me` project hosted the domain when this setup was written.
The verified canonical domain now belongs on the dedicated production project.

**Guy enters these** (secrets and the tester list). Only their names are ever checked:
- `PAYPLUS_API_KEY`, `PAYPLUS_SECRET_KEY`, `PAYPLUS_PAYMENT_PAGE_UID` (the existing page with "issue document" on).
- `PURCHASE_TESTER_EMAILS`.
- `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `RESEND_API_KEY`.
- `ADMIN_EMAILS`: the foundation pinned it empty, and the profile needs a real address.
- Already on the project by name on 2026-12-02: `DATABASE_URL` (the `findme_runtime` credential), `SESSION_SECRET`,
  `CRON_SECRET`.

**Guy's decisions** (2026-12-02): `KINGDOM_GENERATION_RELEASE=v8` and `GENERATION_DAILY_CENTS=2000`.
The qualification profile also pins `LOCAL_PATCH_PLAYER_REVIEW=on`, the configured QA value.

**Set at deploy time (non-secret):** run `node scripts/qualification-env.mjs --kingdom v8 --daily-cents 2000`.
- Without `--apply` it prints the plan. With `--apply` it writes `QUALIFICATION_ENVIRONMENT` plus the two decisions.
  These are the exact values `--check` requires.
- The script requires production credential metadata and the absence of any QA-only setting pinned to an empty value.
- Existing settings must have a single binding in the dedicated project's production environment. New settings get a production-only binding.

**Order:**
1. Guy enters the secrets.
2. The release lane waits for exact-commit CI and checks the dedicated production database evidence. It runs
   `qualification-env.mjs` in dry-run mode before applying the non-secret settings.
3. The release lane sets Standard Protection with automatic custom-domain assignment off immediately before `--check`.
   It stages the verified build with `--deploy`, assigns the canonical domain after the deployment is ready, and runs
   `--verify-live` before the supervised purchase.
4. The supervised purchase.

The dedicated project reads its own isolated `app` schema. The domain move preserves the data on the legacy project.

**Name on the receipt.** `customer_name` is the buyer's email (`payplus.ts`), and that stays for the run:
- The app stores no buyer name: `User` holds an email only.
- A child's name never goes to PayPlus.
- Gap 4 records what the Invoice+ receipt shows. If PayPlus's page collects a name for the document, dropping
  `customer_name` is the follow-up.

## Missing charge callback during the supervised run

Open the pending order in admin and choose **Check charge in PayPlus**. The application queries the saved order ID
with `Transactions/View`. One approved, uncancelled charge must match the exact order reference, amount and currency.
Other results require review or leave the charge unconfirmed. The response's card and customer details are discarded.
Neither an API lookup nor a browser redirect can authorize generation. A valid PayPlus callback settles the matching
checkout through the normal idempotent path. PayPlus documents lookup endpoints, but the public docs do not specify a
signed callback resend API or give the view a complete refund state.

If the signed callback stays missing and the verified charge needs a dashboard refund, confirm **Hold game for a refund
in PayPlus** on the order before using the dashboard. The hold keeps the current order intact, stops the app from
offering the hosted link again, and records a late signed charge without starting the game. Verify the dashboard's
current refund state, issue at most one refund, and keep its evidence for follow-up. A dashboard refund stays in
reconciliation until it can be matched to the original charge. If the callback has already settled the order, use
the normal admin refund flow. Do not submit a second payment to recover a missing callback.

## Open questions for PayPlus (ask before live)

- Hiding the installments field is deferred until it has been tested on a real shekel (ILS) payment page.
- Callback retry policy: how often and for how long an unacknowledged callback is retried (undocumented).
- The exact `transaction_type` value of a refund callback, and whether dashboard refunds keep `more_info`.
- Whether the Isracard terminal and the payment page take USD, or a separate page is needed. As an עוסק פטור, USD items
  are sent VAT-exempt like ₪ items.
- Dashboard settings: callback URL override vs `refURL_callback`, PayPlus's own receipt email (on or off), invoice module.
- Whether API calls need a server IP allowlist (the site runs on Vercel, with no fixed IP).
- How `vat_type: 2` shows on the Invoice+ receipt (checked in gap 4). `paying_vat` is not sent unless PayPlus confirms
  what it does for generateLink.

## Sources (read 2026-11-30; `vat_type` and the dashboard paths 2026-12-02)

- Dashboard (PayPlus FAQ, "העתקת הפרמטרים API Key/Secret Key/Page UID"): the keys are under הגדרות ← התממשקות לפיי פלוס
  באמצעות API; the Page UID under תשלומים ← דפי תשלום.

- https://docs.payplus.co.il/reference/payplus-rest-api-urls
- https://docs.payplus.co.il/reference/post_paymentpages-generatelink
- https://docs.payplus.co.il/reference/get_yourdomain-yourendpoint (transaction callback body, charge and refund)
- https://docs.payplus.co.il/reference/validate-requests-received-from-payplus (`hash` header)
- https://docs.payplus.co.il/reference/post_transactions-refundbytransactionuid
- https://docs.payplus.co.il/en/payplus/v1/post-transactions-view (read-only order lookup)
- https://docs.payplus.co.il/en/payplus/v1/post-paymentpages-ipn (lookup by saved payment request)
- https://vercel.com/docs/deployment-protection (Standard Protection)
- https://docs.payplus.co.il/reference/sandbox-credit-card-numbers
- PayPlus's official WooCommerce plugin (`payplus-payment-gateway`), for the raw-body hash form
