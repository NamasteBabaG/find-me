# PayPlus adapter (`src/infra/payment/payplus.ts`)

Written 2026-11-30 (Guy: PayPlus as the gateway). The acquirer (Max or Isracard: to be confirmed by Guy before the
terminal is opened) is a setting of the PayPlus terminal; nothing in the code depends on it. The adapter is built from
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
- `APP_URL` must be a public https host: the callback URL is `${APP_URL}/api/webhooks/payment`.

Boot rules (`src/lib/env.ts`):
- `PAYMENT_PROVIDER=payplus` without all four settings refuses to boot.
- A PayPlus **sandbox** counts as a simulation: allowed on development/QA, refused on an active production shop
  (`sandbox-payments-in-production`).
- `PAYPLUS_ENVIRONMENT=live` with `PURCHASING_ENABLED=on` in production still refuses until every qualification gap is
  closed in code, with the evidence linked here.

## Prices (same branch)

- List price: ₪39.90 / $14.90 per world, no discount for an additional world (`WORLD_PRICES`).
- Launch price: ₪29.90 / $9.90 (`LAUNCH_WORLD_PRICES`), shown while `LAUNCH_PRICE_UNTIL` (an ISO date-time) is in the
  future. Unset means list prices. On launch day set it to launch + 30 days, e.g. `2027-01-01T00:00:00+02:00`.
- The site shows the launch price with the list price struck through and the end date (Asia/Jerusalem).

## Before real payments (`PAYPLUS_QUALIFICATION_GAPS`)

The acceptance test (Codex, 2026-11-30): **one test transaction that the server approves, opens one game, produces one
receipt and ends in one refund.**

1. `sandbox-payment-and-callback-unverified`: on a non-production deployment with sandbox keys, pay with the test card
   (approved: 5326-1402-8077-9844, 05/30, CVV 000), receive the callback, see the order become PAID and exactly one game
   queued. Then pay with the declined card (5326-1402-0001-0120) and see the page return marked declined with no order
   change. Record the callback's HTTP method (the docs page header says GET; the official plugin receives a JSON POST,
   which is what `/api/webhooks/payment` accepts) and its `user-agent` (the docs say `PayPlus`).
2. `callback-hash-unverified-against-a-real-callback`: record which of the two signature forms the real callback matches,
   and keep only that one if PayPlus confirms it.
3. `sandbox-refund-unverified`: an admin refund in the sandbox returns an approved refund and the order becomes REFUNDED;
   the `Refund` callback arrives and is recorded without a second state change. Record the exact `transaction_type`
   string of a refund callback, and whether it carries `more_info` or any reference to the original charge (if it
   does, map it so the callback alone can confirm a refund whose answer was lost).
4. Receipt: the charge produces one receipt/invoice document (Invoice+ on the payment page; `initial_invoice` is not
   sent, so the page's own setting decides) and the refund one credit document. If the refund produces none, add
   `initial_invoice: true` to `RefundByTransactionUID` after checking it with the accountant.
5. `live-terminal-first-charge-and-refund-unverified`: one real ₪ charge on the live terminal by Guy, refunded the same day.

**Prerequisite.** The QA access gate turns away requests without a QA session, and PayPlus callbacks carry none. A
sandbox run needs a deployment without the gate (preferred: a separate test deployment with its own database schema), or
a deliberate, reviewed exemption for `/api/webhooks/payment` (safe only because every callback is signed).

## Open questions for PayPlus (ask before live)

- Callback retry policy: how often and for how long an unacknowledged callback is retried (undocumented).
- The exact `transaction_type` value of a refund callback, and whether dashboard refunds keep `more_info`.
- Whether the same terminal and payment page take USD, or a separate page is needed; how VAT and the invoice are handled
  for USD buyers abroad (`vat_type` is sent only for ILS today).
- Dashboard settings: callback URL override vs `refURL_callback`, PayPlus's own receipt email (on or off), invoice module.

## Sources (read 2026-11-30)

- https://docs.payplus.co.il/reference/payplus-rest-api-urls
- https://docs.payplus.co.il/reference/post_paymentpages-generatelink
- https://docs.payplus.co.il/reference/get_yourdomain-yourendpoint (transaction callback body, charge and refund)
- https://docs.payplus.co.il/reference/validate-requests-received-from-payplus (`hash` header)
- https://docs.payplus.co.il/reference/post_transactions-refundbytransactionuid
- https://docs.payplus.co.il/reference/sandbox-credit-card-numbers
- PayPlus's official WooCommerce plugin (`payplus-payment-gateway`), for the raw-body hash form

Not used yet: `PaymentPages/ipn` and `Transactions/View` (read a page request or transaction by id). They are the
candidates for reconciling a lost callback and, if PayPlus documents refund states there, for a `refundStatus`.
