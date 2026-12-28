# Independent QA generation worker

The process in `scripts/qa-generation-worker.ts` is disabled by default. It is a QA-only consumer of the product queue. No web request or browser session needs to stay open for a scheduled turn. No scheduler, domain, webhook, database schema or deployment changes are installed by this script.

## Before a pilot

Use the same reviewed commit, installed dependencies including `tsx`, generated PostgreSQL Prisma client, private catalogs and runtime assets as the QA web application. Start in the repository root. Run a single process in the dedicated QA environment. Inject configuration through its secret manager. The launcher does not read a credentials file or accept identifiers or secrets as command arguments.

* Set `NODE_ENV=production`, `APP_ENV=qa`, `APP_URL=https://qa.findmeworlds.com`, and `APP_COMMIT` to the full lowercase 40-character commit. Compare it with the reviewed release and the web app. The process cannot verify deployment identity on its own.
* Keep the QA access gate configured. Supply the existing `QA_ACCESS_PASSWORD`, `SESSION_SECRET` and `CRON_SECRET`. Inject `FINDME_QA_WORKER_TOKEN` separately with the same value as the scheduler credential. Both existing authorizers check local request objects for tick, worker and maintenance. No HTTP call is made to these endpoints.
* Use `STORAGE_PROVIDER=db`, `PAYMENT_PROVIDER=mock`, `QA_DELIVER_WITH_PROBLEMS=false` and the approved QA PostgreSQL datasource. Keep `GENERATION_ENABLED=off` during readiness checks. Leave `ENGINE_RELEASE` off and `QA_BOARD_CONDITIONED_WIZARD` unset. A verified mock payment event and an owned, undeleted child profile are still required per turn.
* In a configured `QA_IMAGE26_TRIAL`, the QA web routes still verify access. The global tick leaves generation to the independent worker. Maintenance runs the independent trial watchdog and, when enabled, the existing-work settlement lane. It returns `skipped=independent-qa-worker` without starting paid generation, refunds or general sweeps. The direct web worker returns `accepted=false` without registering a turn. Authorized page nudges defer to the independent worker and status polling continues. The website credits only the trial worker's own fresh lease.
* Wait at least three minutes after the previous global tick and let any earlier web turns drain. Check that no older deployment is still consuming the same QA queue. Keep unrelated work isolated. Plan for the pause in global maintenance throughout the trial, including retention and alerts. Removing the trial settings restores the usual schedules on the next web deployment. Simulation has no trial flag, so disable the global scheduler separately if an independent simulation worker should own its queue.

## Choose one operating mode

| Setting | Simulation | Authorized synthetic pilot |
| --- | --- | --- |
| `FINDME_QA_WORKER` | `simulation` | `authorized-qa` |
| PostgreSQL schema after app validation | `qa_wizard_mock` | `qa` |
| `QA_WIZARD_MOCK` | `on` | `off` |
| `GENERATION_PROVIDER` and `EMAIL_PROVIDER` | `mock` and `console` | `openai` and `resend` |
| `QA_AUTO_APPROVE` | `true` | `false` |
| `QA_IMAGE26_TRIAL` and `QA_IMAGE26_SYNTHETIC_SHA256` | Both absent | Same approved values on web and worker |

Simulation uses the application's existing mock Wizard settings including analytics off, clean approval, legacy visual review and the isolated schema. Set `KINGDOM_GENERATION_RELEASE=v1` in simulation. An inherited `v8` is valid only for the regular wizard in QA. It accepts only mock Wizard games. Simulated delivery cannot prove receipt in an inbox.

For a provider pilot, obtain explicit approval for the synthetic inputs, recipients, spend and operating window before launch. This mode can spend money and send mail. Keep the trial ID stable through restarts. It is an opaque lowercase alphanumeric value of 16–48 characters. Supply one to three comma-separated lowercase SHA-256 digests of the exact approved synthetic upload files. Use fresh regular Wizard checkouts. The transactional enrollment records up to three seats, discovered automatically while the worker runs. A cancelled or deleted game retains its seat. Never change the trial ID to evade the budget.

The provider configuration requires the following values.

* Set `GENERATION_MODEL=gpt-image-2.6-sunburst`, `GENERATION_QUALITY=medium`, `LOCAL_PATCH_PROMPT_RELEASE=v19`, `LOCAL_PATCH_IDENTITY_SOURCE=face-crop-v1`, `LOCAL_PATCH_PAINTER=sunburst-v1`, `LOCAL_PATCH_VISUAL_REVIEW=dual-high-v3` and `LOCAL_PATCH_LEAN=lean-v1`. The old full-source pin stays in historical receipts. A new release cannot convert an existing draft or order.
* Set `KINGDOM_GENERATION_RELEASE=v8`, `SEARCH_LEVEL_CHOICE=on` and `DETECTIVES_WINDOW_RELEASE=v1`. The actual per-game pins still determine the world, search level, review and painter contracts.
* Configure the approved `QA_TESTER_EMAILS` and a positive `GENERATION_DAILY_CENTS` up to 1800. Supply the existing OpenAI, Anthropic and Resend provider keys and the approved `EMAIL_FROM` sender. Check configured alert recipients as well. Leave special budget overrides and mock photo verdicts unset.

### QA Sandbox traffic drain

Start the guard as root under the Sandbox supervisor, with the existing 4.90 GB outgoing firewall quota and the exact limits approved for that window. The launcher must supply both outbound values. The application's hard outbound limit can be at most 4.80 GB. Combined traffic still drains at 9 GB and cuts off at 12 GB. All byte limits include bootstrap traffic and use decimal GB.

```sh
python3 scripts/qa-sandbox-traffic-guard.py "$qa_deadline_epoch" \
  --outbound-drain-at "$qa_outbound_drain_bytes" \
  --outbound-cap "$qa_outbound_cap_bytes"
```

Set `FINDME_QA_TRAFFIC_DRAIN=on` in the worker. Authorized startup requires a fresh v2 sample from the root-owned meter at `/dev/shm/findme-qa-traffic-v1/sample.json`. Pass the same approved deadline in epoch seconds and outbound limits to the root guard and to `node scripts/qa-sandbox-supervisor-meter.cjs <deadline> <outbound-drain-bytes> <outbound-cap-bytes>`. Keep the existing `/dev/shm/qa-guard.ok` startup proof. Both the supervisor check and the worker preflight require a fresh sample outside all drain conditions. The legacy v1 sample remains readable as historical evidence.

The first qualifying event starts the drain. That can be combined traffic reaching 9 GB, outbound traffic reaching its approved soft limit, or the final 360 seconds before the fixed deadline. A 4.40 GB outbound drain with a 4.80 GB outbound hard cap leaves 0.40 GB for collection and writes. The next hosted trial requires an approved infrastructure budget and matching limits on both launch checks. A stale, missing or invalid sample closes reservations as well. A denied reservation rolls back before dispatch. The worker emits `traffic-drain` once and continues scheduling, collecting, assembling and delivering work that needs no new purchase. A confirmed drain is recorded under the active scheduler lease, up to two minutes ahead and within the meter deadline.

In the launcher's supervisor loop, call `checkQaSandboxSupervisor({ deadline, drainAt, cap })` from `scripts/qa-sandbox-supervisor-meter.cjs` and signal the process only when it returns a stop reason. Keep a hard timer at that same deadline. This replaces the legacy outbound soft-limit `SIGTERM`. The hard timer cannot run before the guard's six-minute time drain. The guard revokes the firewall lease at the outbound cutoff, combined cutoff, fixed deadline, explicit stop or invalid counter. An invalid or mismatched meter closes purchase admission and gives the supervisor a stop reason. A Sandbox that reaches a hard cutoff needs a supervised replacement. On replacement, resume against the existing receipts and spending journal.

Set `QA_WORKER_SETTLEMENT=v1` on both deployments for a new authorized synthetic trial with this recovery lane. If the standalone lease is free, scheduled web maintenance acquires it for one settlement turn. It polls only existing submitted reviews, verifies saved answers and can assemble and send a complete game. A fresh worker takes over the same queue after that lease is released. An active game waiting over five minutes for the independent worker gets one operator-only notice per outage. Work that still needs a purchase stays queued for the authorized worker.

### Artwork decision email

`LOCAL_PATCH_OWNER_ART_CHOICE=v1` requires a validated `GENERATION_RECOVERY_OWNER_EMAIL` from `ALERT_EMAILS`, the shared site signing configuration and Resend. Pin new games with `LOCAL_PATCH_PLAYER_ART_VIEW=player-art-final-choice/v3` for an independently reviewed illustrated face and named finish grades. Mail includes eligible GAME illustrations inline with approval buttons. An unclassified style issue can reach owner approval only with an explicitly illustrated face and the usual identity, continuity and placement evidence. A link preview or GET only displays a no-login confirmation. The first deliberate approval or Stop settles the request for all links.

The v3 review compresses scene context just before a new provider submission. It uses the smaller PNG when the decoded dimensions and RGBA pixels match exactly. The purchase fingerprint uses the canonical question and the submit claim records the actual wire digest. Polling and recovery rebuild the canonical question independently of the transport encoder. Native proof crops, identity references and earlier review versions use their original bytes. The hosted network meter also includes traffic from the database tunnel.

The signed choice belongs to the exact hide, checkpoint and candidate. Approval restores the saved geometry and makes the current generation job eligible immediately. A diagnostic with no eligible picture offers Stop for 24 hours. After that window the planner can park the game with an operator alert. Candidate preparation can retry up to three times for the same checkpoint.

`LOCAL_PATCH_OWNER_ART_CHOICE=v2` keeps the same signed links and confirmation page and changes who settles a doubt. The rules are in `src/domain/generation/owner-art-open.ts` and `owner-sheet-open.ts`.

- The owner can approve any reviewed picture whose faults are doubts. A confirmed different child, a photographic face, a broken body or missing evidence is never offered.
- The request has no expiry. A reminder goes out after 2 hours and then every 12 hours. Waiting for the owner is neither a stall nor a trial stop, and the progress clock restarts at the answer.
- "One more try" grants exactly one named painting inside the world and daily ceilings. A second press, another device or a retry of the worker cannot buy another. Without room it buys nothing and the question stays open.
- The base character has the same request when the soft review ends without an approval. The game stays in its first stage and the review receipt keeps its own verdict; the owner's decision is recorded beside it.
- A provider answer that is lost during the extra painting follows the existing unresolved-charge path. It never buys a replacement by itself.

### Identity retry at the daily spending ceiling

The first enrolled identity image and the soft-v1 or soft-v2 identity repaints and reviews may retry at the exact daily ceiling when the recorded provider refusal and original pending reservation match. The worker verifies the same request and amount again before sending. An outstanding reservation remains charged against the daily ceiling. Above the ceiling, or at the ceiling without that proof, the worker logs the daily-ceiling pause and leaves the job queued for the normal watchdog.

### Provider capacity and operator alerts

After 20 minutes of a verified capacity wait, the maintenance watch alerts the operators for the active game. The production watch distinguishes a scheduled, overdue, in-flight or vetoed identity retry. The worker keeps the reservation and honors the full provider delay. An explicit provider veto remains queued for operator attention and its later checks do not send the request again.

The QA watchdog deducts at most six cumulative hours per paid game across provider waiting, worker outages and verified traffic drain. Overlaps count once. If an exact funded avatar wait continues for six hours from its first refusal, the QA purchase seat closes and Operations owns the case. The job remains queued and the reservation remains intact. The operator notice uses the same delivery as the earlier 20-minute notice. A replacement source photo invalidates the previous waiting proof. A claimed retry gives the identity stage a short window to complete and still requires an approved identity receipt before later stages get credit. Billing, authority and planner failures keep their normal watchdog behavior. The production watcher keeps its operator-only alert and the production retry stays subject to the provider and financial checks.

### Preparing synthetic browser uploads

Use only previously authorized synthetic test images. The QA site and the worker must share the same approved trial identifier and one to three distinct lowercase SHA-256 digests in `QA_IMAGE26_SYNTHETIC_SHA256`, separated by commas. The hash covers the exact bytes of the multipart `file` field. The ordinary wizard decodes the local file, downscales images larger than 2048 pixels on either edge and re-encodes to JPEG at quality 0.92. A source-file digest can therefore differ even for a small PNG or JPEG. The crop, consent, multipart boundaries and later provider PNGs are outside the digest.

Before configuring a new authorized trial, measure on the same browser build and device that will run the ordinary wizard. Save this standalone HTML in a private local file and open it offline. It mirrors `forUpload` in `src/app/create/photo/PhotoUploader.tsx`. It displays one digest and sends nothing. If the browser cannot perform one of these steps, stop and fix the local encoder. Never add a second digest to accept an unexplained mismatch.

```html
<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; connect-src 'none'">
<label>Approved synthetic fixture <input id="source" type="file" accept="image/png,image/jpeg"></label>
<output id="result"></output>
<script>
document.getElementById('source').onchange = async function () {
  const result = document.getElementById('result')
  result.textContent = ''
  if (this.files.length !== 1) return
  const bitmap = await createImageBitmap(this.files[0])
  const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92))
  if (!jpeg || jpeg.type !== 'image/jpeg') throw Error('JPEG encoding unavailable')
  const hash = await crypto.subtle.digest('SHA-256', await jpeg.arrayBuffer())
  result.textContent = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}
</script>
```

Keep the digest in the authorized QA configuration only. Pick the same original fixture in the wizard. Re-uploading the generated JPEG would encode it again. Confirm the face fits inside the circle and zoom in when the full square is visible. The client requires a proper subregion on the pinned QA draft and replacement form. The server independently verifies the exact bytes, release and normalized selection before screening and stores the original upload privately. Missing or mismatched inputs are refused. The provider receives a separately extracted face image. Keep `PHOTO_SAFETY_MOCK_VERDICT` unset. The mock payment QA container supplies the default simulated screening result. This exercise gives no evidence of real photo moderation, family-data authorization or live delivery.

## Preparing a separate Node host

Use a private Linux host independent of a browser and developer machines. The supplied static systemd unit expects Node 24 at `/usr/bin/node`. The local verification baseline is Node 24.22.3. Build from a clean checkout of the reviewed web commit in a private build workspace with Git supporting `archive --add-virtual-file`. The commands below describe future operator actions. Nothing in the package installs or starts a service automatically.

```sh
set -eu
umask 077
revision=$(git rev-parse --verify HEAD)
private_dir=$(mktemp -d)
node scripts/qa-worker-host.mjs --layout
node scripts/qa-worker-host.mjs --archive "$private_dir"
bundle="$private_dir/findme-qa-worker-$revision.tar"
sha256sum "$bundle" > "$bundle.sha256"
```

The archive includes the commit marker, lockfile, worker scripts, unit, Prisma source schema and public CA, runtime TypeScript, scene discovery JSON and exactly the approved render inputs. The layout check verifies the pinned CA and 89 distinct art hashes across both worlds. The archive excludes local settings, uploads, databases, demos, test suites, build caches, Git history and installed dependencies. Keep the bundle, source, manifest and journal private. Trust the checksum only through the approved release channel. A failed or interrupted command invalidates the artifact.

Verify the approved digest before extracting into a new private directory on the intended runtime platform. Use the build environment without QA credentials. Skip the app's browser-only postinstall and generate the PostgreSQL client explicitly with a build-only placeholder. No migrations or database setup belong to this step.

```sh
set -eu
umask 077
tar -xf "$bundle"
test "$(cat WORKER_REVISION)" = "$revision"
npm ci --include=dev --ignore-scripts
DATABASE_URL='postgresql://127.0.0.1/unused?schema=qa' node scripts/prisma-generate.mjs
NODE_ENV=production APP_ENV=qa APP_COMMIT="$revision" node scripts/qa-worker-host.mjs --runtime
node --import tsx -e "import('./src/services/generation/qa-generation-worker.ts')"
```

Make this immutable release readable by a dedicated unprivileged `findme-qa-worker` account and group under `/opt/findme-qa-worker/current`. The account must have no write access there. Supply a root-owned mode-0600 environment file at `/etc/findme-qa-worker/runtime.env` from the host secret manager. Keep `VERCEL` unset. The runtime check verifies the commit, Node major, native imaging library, generated PostgreSQL schema and private assets. It does not authenticate to a service.

Use `systemd-analyze verify deploy/qa-worker/findme-qa-worker.service` on a compatible systemd host. Check all hardening options, especially `SocketBindDeny=any`. Install that unit only in the private system manager. It has no install target, listener or boot activation. Keep the journal local and access restricted. After installing, reload the manager with `systemctl daemon-reload`. Keep it stopped until authorized. Use one instance only. The worker uses outbound connections to authorized dependencies. No reverse proxy or public port is required.

## Check without dispatch

```sh
node --import tsx scripts/qa-generation-worker.ts --preflight
```

Run in the protected service environment from the release root. This reads QA data without taking the lease, creating a ledger, starting a job or contacting a provider. Save only the aggregate JSON result. Before starting, expect `kind=preflight`, the approved commit and mode, `proof.generationEnabled=false`, `scheduler=available` and `workerReady=false`. Investigate `tick-blocked`, `invalid-lease` or unexplained occupancy before launch. An occupied lease alone gives no readiness guarantee.

After activation, a second read-only preflight should show `scheduler=occupied` and `workerReady=true` only with generation enabled, matching commit, mode, trial and synthetic inputs, a successful discovery in the last 120 seconds and a renewal in the last 60 seconds. This is process health. Verify the web status for each eligible order separately. A dead worker can leave stale evidence until that freshness window expires.

For the authorized pilot, expect `worldCapMicroUsd=6000000`, `groupCapMicroUsd=18000000`, zero to three seats and valid financial authority on each usable seat. Compare settled amounts, active and uncertain reservations counted once, and the unavailable amount against the approved pilot record including prior attempts. An unavailable ledger on a withdrawn or previously attempted seat withholds its entire $6 for this calculation. Investigate any unavailable amount or fewer verified seats than expected. Financial proof is scoped to this trial. It cannot establish that no other historical trial has consumed part of an external spending authorization. The product ledger enforces actual reservations and settlement.

Investigate any positive `proof.invalidSelection` count. A changed world, level, style or board selection excludes that order while retaining its financial exposure. A broken roster, checkout seal, spending authority or ledger blocks the group with `scope-unverified`. Inspect access and availability of the corresponding data through the approved private process. No order or source identifier appears in these diagnostics.

## Run and stop

Only after successful checks and the corresponding authorization, set `GENERATION_ENABLED=on` and explicitly start the managed unit with `systemctl start findme-qa-worker.service`. A paused worker refuses to run. For a supervised foreground exercise without a running unit, the equivalent worker command is shown below.

```sh
node --import tsx scripts/qa-generation-worker.ts --run
```

The scheduler uses database time and a conditional update of a single system audit row. It renews approximately every 20 seconds and before admitting results of discovery. An expired 120-second lease cannot authorize new turns. The process checks eligibility and ownership again before each scheduled operation. Product leases, retry windows, financial reservations, recovery checks and the notification outbox still govern their own effects. No database transaction waits for a provider.

After forced process death the unit restarts it in 30 seconds. While the old lease is occupied, after a lost lease or while a read is unavailable, the replacement waits 10, 20, 40 and then up to 60 seconds between attempts. Each attempt repeats authentication and scope checks. Only a successful conditional claim starts discovery. Events report aggregate counts or `retrySeconds`. A refused gate ends the process without automatic retry. Manual stop and host reboot require deliberate reactivation.

Normal polling occurs once a minute with up to three distinct games in flight. Failed discovery backs off to five minutes. Independent notices retry through the existing outbox, which checks the original payload, recipient, player link, delivery lease and idempotency key. In provider mode a delayed notice also requires current publication proofs for nine boards and all 27 distinct sprites. A `turn-complete` event refers to one returned queue turn. A `delivery-complete` event means an outbox send was recorded. Verify the game and actual inbox independently.

Use `systemctl stop findme-qa-worker.service` or send SIGINT or SIGTERM for a graceful drain. Admission stops and readiness is withdrawn while the process renews the lease for existing cooperative turns. Allow up to the 270-second product deadline plus cleanup. The unit allows 360 seconds. After forced termination let leases expire and reconcile pending charges and delivery evidence using the existing product procedures. Never clear audit records, issue replacement purchases or reset idempotency keys to force a retry.

| Exit | Meaning |
| --- | --- |
| 0 | Read-only preflight returned or requested drain finished |
| 1 | Configuration, database or runtime unavailable |
| 2 | Missing opt-in, invalid command or failed gate |

The process never writes the cron heartbeat. On QA, the status screen and each pending family card also check this worker's renewable lease. The close-window message requires a healthy scan and admission of the specific game on the matching deployment, mode and trial. Expect a short delay until renewal after the first accepted turn. A failed scan or drain withdraws this evidence. The web app does not need the separate worker token.

Pilot acceptance still requires three approved regular Wizard orders, each complete at 27/27 and received in the approved inbox, plus the agreed product and visual checks. Do not infer acceptance from local fixture results.

## Vercel Daemons smoke test

The optional template is separate from the website. It declares zero instances. Do not deploy it at the website root. Use only a separate, unlinked QA worker project named `find-me-qa-worker`. A production target in that isolated project means the worker service, never the production game or its database. A Preview does not start workers. See the [daemon reference](https://vercel.com/docs/daemons/config-reference) and [billing](https://vercel.com/docs/daemons/limits).

1. Generate the private archive from the reviewed clean commit. Extract it into a new empty `worker/` directory. Copy its `deploy/qa-worker/Dockerfile` to `worker/Dockerfile` and the same commit's `deploy/qa-worker/vercel.template.json` to the parent as `vercel.json`. Keep this staging directory private. Never include credential files, even in an ignored path. No build argument in the Dockerfile reads secrets.
2. Build for Linux amd64 and inspect the runtime locally first. The web and worker processes must agree on the game signing key. The transient readiness tag binds that key to a fresh lease. A successful signature check on a synthetic game in the web process is still required.
3. This template accepts only the isolated mock database schema and simulation configuration. Set the separately verified project ID in `FINDME_QA_DAEMON_PROJECT_ID` at runtime and verify Vercel system variables are enabled. Do not install AI, mail or live payment credentials in this project. The dedicated host check rejects any other environment. A subsequent real-provider pilot needs a separate reviewed host configuration.
4. Verify that no scaling override is active and that the project is the dedicated worker project before enabling one instance. Budget for idle memory, active CPU, builds and transfer. Arrange a provider-side stop before scaling up. Stop by scaling to zero and verify zero instances and no outstanding turn. Killing the process alone triggers a restart. Preserve the 360-second grace period for cooperative shutdown.

## Offline regression

Run `node node_modules/vitest/vitest.mjs run src/services/generation/__tests__/qa-generation-worker.test.ts src/services/generation/__tests__/qa-worker-host.test.ts src/services/__tests__/pilot-qa-rules.test.ts` in a credential-free test environment. The suite uses temporary SQLite storage, synthetic uploads, the actual queue, an abandoned persisted lease, a simulated generation turn and a stubbed publication proof for the positive outbox retry case. No external mail is sent. A hosted pilot must separately verify the supervisor restart, order progress with the client disconnected and actual inbox delivery.
