# PayPlus adapter (`src/infra/payment/payplus.ts`)

Written 2026-11-30 (Guy: PayPlus as the gateway). The acquirer is **Isracard** (Guy, 2026-12-02: terms closed, supplier
number issued, PayPlus account approved and opened). It is a setting of the PayPlus terminal; nothing in the code
depends on it. Guy is an **עוסק פטור**: every item is sent VAT-exempt (see Configuration). The adapter is built from
PayPlus's public REST documentation and, where the docs are silent, from PayPlus's official WooCommerce plugin.
**Nothing here has run against a real PayPlus terminal yet**: `PAYPLUS_QUALIFICATION_GAPS`
(`src/domain/payment-readiness.ts`) blocks real money until each gap is closed by evidence.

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

Base URLs: sandbox `https://restapidev.payplus.co.il/api/v1.0/`, live `https://restapi.payplus.co.il/api/v1.0/`.
Authentication: the `api-key` and `secret-key` headers on every call.

## Money rules that follow from the docs

- **No idempotency key.** Neither `generateLink` nor `RefundByTransactionUID` takes one.
- **Checkout retry contract** (`checkoutRetryLeavesUnreachableSale`, not idempotency). The link is the only way to pay and
  no saved-card token is ever sent, so a create retried after a lost answer leaves at most a page nobody was given. Once a
  link is stored it is returned again; no second page is made.
- **A signed callback is PayPlus's statement.** Its order reference (`more_info`), amount and currency are what the order
  service checks against the order (the existing amount/currency guard in `order.service.ts`).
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
- Launch price: ₪29.90 / $9.90 (`LAUNCH_WORLD_PRICES`), shown while `LAUNCH_PRICE_UNTIL` (an ISO date-time) is in the
  future. Unset means list prices. On launch day set it to launch + 30 days, e.g. `2027-01-01T00:00:00+02:00`.
- The site shows the launch price with the list price struck through and the end date (Asia/Jerusalem).

## Before real payments (`PAYPLUS_QUALIFICATION_GAPS`)

The acceptance test (Codex, 2026-11-30): **one transaction that the server approves, opens one game, produces one
receipt and ends in one refund.**

**Where it runs (Guy, 2026-12-02).** Not in a PayPlus sandbox and not on QA. It runs on the real site,
findmeworlds.com, with the live terminal, `PURCHASING_ENABLED=testers` and Guy's own card. This proves the things a
sandbox cannot: the Isracard terminal, the real callback reaching production (no QA gate in the way), real mail, and the
real Invoice+ receipt.
- **Cost of each run:** one real game generation, plus any clearing fee.
- **What it does not exercise:** a declined card and a lost callback. Both stay covered by the mocked tests.

The gaps:

1. `first-charge-and-callback-unverified`: Guy buys one world with his card.
   - The callback arrives, the order becomes PAID, and exactly one game is queued and delivered by mail.
   - Record the callback's HTTP method. The docs page header says GET; the official plugin receives a JSON POST, which
     is what `/api/webhooks/payment` accepts.
   - Record its `user-agent`. The docs say `PayPlus`.
2. `callback-hash-unverified-against-a-real-callback`: record which of the two signature forms the real callback matches,
   and keep only that one if PayPlus confirms it.
3. `refund-unverified`: the admin refund returns an approved refund and the order becomes REFUNDED.
   - The `Refund` callback arrives and is recorded without a second state change.
   - Record the exact `transaction_type` string of a refund callback.
   - Record whether it carries `more_info` or any reference to the original charge. If it does, map it so the callback
     alone can confirm a refund whose answer was lost.
4. `receipt-and-credit-document-unverified`: the charge produces one receipt (קבלה: an עוסק פטור issues no tax invoice)
   and the refund one credit document.
   - Invoice+ is set on the payment page. `initial_invoice` is not sent, so the page's own setting decides.
   - Check that the receipt shows no VAT.
   - If the refund produces no document, add `initial_invoice: true` to `RefundByTransactionUID` after checking it with
     the accountant.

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

Still open, for Codex and the release lane:
1. **A production qualification profile in the release tooling** (`scripts/production-prelaunch-proof.mjs`). Its
   requirements:
   - `findmeworlds.com`, live PayPlus, `testers` and the full `launch-v1` configuration;
   - exact-commit CI, production schema and private-asset verification kept;
   - proof that PayPlus reaches `/api/webhooks/payment` without Vercel sign-in.
2. **A verified replay or reconciliation path for a lost charge callback.** Candidates:
   - `Transactions/View`: filters by `more_info`, our order id, and returns `transaction_type`, `status_code`,
     `amount`, `currency` and `transaction_is_cancelled`, but no refund state.
   - `PaymentPages/ipn`, by `page_request_uid`.

   Until then, a charge whose callback never arrives leaves the order pending. During the run, Guy watches the PayPlus
   dashboard and refunds there if that happens.

**Order of work:**
1. Codex reviews and merges this branch.
2. Guy: in PayPlus, creates a payment page (Page UID) and turns on Invoice+ receipts. In Vercel production he enters
   `PAYMENT_PROVIDER=payplus`, `PAYPLUS_ENVIRONMENT=live`, the two keys, the page UID,
   `PURCHASING_ENABLED=testers` and `PURCHASE_TESTER_EMAILS`.
3. Release to production. This is the release lane's call: the prelaunch release tool currently refuses a changed
   `PURCHASING_ENABLED`.
4. The run: buy, check, refund, check. Record the evidence here.
5. Close the gaps in code (a reviewed change), then `PURCHASING_ENABLED=on` is the launch.

## Open questions for PayPlus (ask before live)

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
- https://docs.payplus.co.il/reference/sandbox-credit-card-numbers
- PayPlus's official WooCommerce plugin (`payplus-payment-gateway`), for the raw-body hash form

Not used yet: `PaymentPages/ipn` and `Transactions/View` (read a page request or transaction by id). They are the
candidates for reconciling a lost callback and, if PayPlus documents refund states there, for a `refundStatus`.
