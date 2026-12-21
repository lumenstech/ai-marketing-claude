# Ad Factory Core

Owned creative-production infrastructure for short-form advertising.

## Read-only portfolio pilot

The Worker rejects the former global key. Configure a dedicated read-only database role
and set the Worker secret `AD_FACTORY_GRANTS` to a JSON array. Each element has
`brandId` (existing lowercase adf_brand UUID), `brandSlug` (exact database slug,
for example `partwall`, `data-gear` or `servicefixes`), `role` and `tokenSha256`
(lowercase SHA-256 hex of a unique, randomly generated 32-byte base64url bearer token).
Use a different token for each grant. Never put tokens in query strings.
Reject duplicate token bindings. Rotate callers by issuing a new grant and revoking the old one.

The `pilot` role only reads `GET /v1/pilot?brandId=<uuid>&creativeId=<uuid>`
with `Authorization: Bearer <token>`. See [synthetic response](test/fixtures/partwall-pilot.json).
An unknown or inaccessible creative returns 404. The result exposes one latest observed
snapshot per publication, ordered by capture time and snapshot ID. Repeated reads
replace that publication's previous snapshot. Never sum snapshots across reads.
Null means unknown. Currency comes from snapshot raw.currency and must be independently
confirmed before combining monetary amounts. Platform revenue is an ad-platform estimate.
Use the invoicing system for collections, refunds and net revenue.

The `reader` role additionally permits brand-filtered library reads. The `planner`
role also permits in-memory /v1/plan requests. Writing drafts via /v1/factory/run
requires a planner, a matching stored product, a writer database role and
DRAFT_WRITES_ENABLED=true. The pilot does not enqueue generation. Direct raw mutation,
metric injection, scoring, experiment promotion and provider endpoints are closed.
The legacy inactive n8n sample is incompatible with this pilot.

Keep GENERATION_ENABLED=false. A separate generation deployment would need an
explicit GENERATION_BRAND_ID, GENERATION_BRAND_SLUG, reviewed queued jobs and
provider configuration. Inspect failed and expired jobs against provider and R2
receipts before manual requeue to avoid duplicate charges. No automatic retry.
Do not run bootstrap as part of the pilot. It creates resources and deploys.

## Core modules

`Product -> planner -> persisted creative variants -> generation jobs -> Nano Banana -> R2 -> Neon creative library`

Meta, TikTok, OAuth and paid publishing are not dependencies of the production path. Distribution and performance measurement are optional downstream adapters.

## Architecture

- Existing `/market ads` skill: upstream marketing analysis and campaign intelligence.
- Neon: canonical source of truth for products, creatives, jobs, assets, experiments and metrics.
- Cloudflare Worker: API plus scheduled job processor.
- Cloudflare R2: generated asset storage.
- Nano Banana: source-image and first-frame generation.
- Video providers: interchangeable adapters; Linah remains disabled until a verified contract/API is available.
- n8n: optional orchestration, never the system of record.

## Implemented

- Credential-free product-to-creative planner.
- `POST /v1/factory/run` batch planning/persistence/job creation.
- Creative library endpoints.
- Brand-scoped job claims with five-minute leases. Failed or expired jobs require review before requeue.
- Scheduled Worker processor every five minutes.
- Nano Banana generation and R2 persistence.
- Creative/asset linkage in Neon.
- Winner scoring, controlled mutation and experiment evaluation infrastructure.
- Development migrations `001` through `006`.

## Runtime configuration

Values are never committed. The Worker uses its R2 binding directly, so separate R2 access-key variables are not required.

Required for the full generation path:

- `DATABASE_URL`
- `GEMINI_API_KEY`
- `AD_FACTORY_GRANTS`

Optional:

- `NANO_BANANA_MODEL` (defaults to `gemini-3.1-flash-image`)

Normal operation does not require Meta/TikTok credentials.

## Cloudflare deployment

From `ad-factory/` on an already authenticated machine:

```sh
npm install
npm run typecheck
npm test
npm run cf:bootstrap
```

`cf:bootstrap` is deliberately non-interactive. It:

1. verifies the machine is already authenticated with Wrangler;
2. creates the production/development R2 buckets if missing;
3. copies `DATABASE_URL`, `GEMINI_API_KEY` and `AD_FACTORY_GRANTS` from existing shell environment variables only when they are already present;
4. runs a Wrangler dry-run;
5. deploys the Worker.

It never prints secret values and does not ask the operator to type credentials into the script.

## Safety boundaries

- No live ad publishing or spend is enabled.
- Synthetic testimonials and unsupported product claims are prohibited by the creative/mutation design.
- Linah calls remain disabled until its official API and output-rights terms are verified.
- Provider secrets stay outside Git.

## Replay handling

The factory derives draft IDs from the complete brief, including the brand and product.
Equivalent object key order and duplicate variants reuse a single draft. A changed
brief receives a different ID. Existing random-ID drafts predate this convention.
Review them before enabling writes. Generation requires explicit opt-in in trusted
code and remains unavailable to HTTP callers. Retain old jobs for reconciliation.
