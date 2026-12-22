# AI Worker

A Cloudflare Worker that proxies chat and structured-generation requests
from the victim-support frontend to AWS Bedrock (Amazon Nova Lite, through
the `ca.` Canada geo inference profile, which routes only to `ca-central-1`
and `ca-west-1`), signing requests with AWS credentials that never reach the
browser.

> **This Worker has been superseded by `ai-lambda/`, which is deployed and
> serving.** The Lambda does the same job without needing a stored AWS
> credential at all: running inside AWS, it authenticates with its execution
> role. This Worker has never been deployed — it only runs locally — and is
> kept as a working reference and fallback. If you are picking one, pick
> `ai-lambda/`.

## Why this exists

AWS Bedrock authentication (SigV4-signed requests) can't safely be done from
a browser — unlike a rate-limited API key, leaked AWS credentials grant broad
account access. This Worker holds them server-side and exposes two narrow,
origin- and rate-limited endpoints instead.

That server-side credential is also this design's main drawback. A Cloudflare
Worker runs outside AWS, so the only thing it can authenticate with is a key
someone copied into a file. That is the problem `ai-lambda/` exists to
remove.

## Local dev: credentials

**Preferred — temporary credentials, nothing long-lived to leak:**

```bash
aws login --profile afterhours        # browser sign-in; 12h, renews for 90 days
aws configure export-credentials --profile afterhours --format env-no-export \
  > ai-worker/.dev.vars
npm run dev
```

That writes `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and
`AWS_SESSION_TOKEN` into `.dev.vars` (gitignored). `src/bedrock.js` passes the
session token through when present, so temporary credentials work.

They expire, and when they do every call returns `502 Bedrock request
failed`. Re-run the export command and restart. If local dev suddenly starts
502ing having worked an hour ago, this is why — check
`AWS_CREDENTIAL_EXPIRATION` in `.dev.vars` before debugging anything else.

**Fallback — a long-lived IAM user key.** Only if `aws login` is unavailable.
It never expires, which is the convenience and the whole problem: it sits in
a plaintext file and has to be rotated by hand. Scope it to one inline policy
and nothing more. Don't reach for `AmazonBedrockLimitedAccess` — despite the
name it grants `bedrock:InvokeModel` on `Resource: "*"`, i.e. every model in
every region.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "InvokeNovaLiteViaCanadaProfile",
      "Effect": "Allow",
      "Action": "bedrock:InvokeModel",
      "Resource": [
        "arn:aws:bedrock:ca-central-1:<ACCOUNT_ID>:inference-profile/ca.amazon.nova-lite-v1:0",
        "arn:aws:bedrock:ca-central-1::foundation-model/amazon.nova-lite-v1:0",
        "arn:aws:bedrock:ca-west-1::foundation-model/amazon.nova-lite-v1:0"
      ]
    }
  ]
}
```

An inference profile needs **all three** ARNs: the profile itself, plus the
foundation model in every region the profile routes to. Grant only the
profile ARN and calls fail with `AccessDeniedException`. The profile ARN
carries the account id; foundation-model ARNs carry none — the empty field is
correct, not a typo.

(`bedrock:InvokeModel` is what authorizes Converse calls. `bedrock:Converse`
isn't a recognized IAM action, and `bedrock:PutFoundationModelEntitlement`
was retired with the model-access dashboard — neither belongs in the policy.)

## Model access

AWS retired the old "Model access" dashboard in late 2025; serverless
foundation models are enabled by default. Two things still bite:

- **Some model families are not available on every account tier.** Anthropic
  models show as ACTIVE in `list-foundation-models` and still fail with
  *"not available for this account"* on this project's tier.
- **Legacy models get withdrawn.** This Worker previously used
  `meta.llama3-8b-instruct-v1:0`. AWS marked it Legacy and then revoked
  access after 30 days without a call:

  > Access denied. This Model is marked by provider as Legacy and you have
  > not been actively using the model in the last 30 days.

  The app was broken, not degraded, and nothing in the codebase warned of it.
  Check `modelLifecycle.status` before adopting a model, and treat `LEGACY`
  as a deadline.

## Switching models

Four things change together, or the switch fails in ways that look unrelated
to it:

1. `BEDROCK_MODEL_ID` and `AWS_REGION` in `wrangler.toml`
2. `MAX_CONTEXT_TOKENS` in `src/tokenBudget.js` — too high and the history
   trimming silently stops working; `src/structuredHandler.js` derives its
   prompt ceiling from the same constant
3. The ARNs in the IAM policy above
4. `ai-lambda/` — it has its own copies of all of the above

A model reached through a cross-region (`us.`, `global.`) profile rather than
a `ca.` one sends conversation content outside Canada. For this app that is a
decision, not a detail.

## One-time Cloudflare setup

```bash
cd ai-worker
npm install
npx wrangler login
npx wrangler kv namespace create RATE_LIMIT
```

The last command prints an `id`. Paste it into `wrangler.toml` in place of
`REPLACE_WITH_KV_NAMESPACE_ID`.

Edit `ALLOWED_ORIGINS` in `wrangler.toml` to match where your frontend is
actually hosted, comma-separated.

Set the AWS credentials as Worker secrets (never commit these). Note these
must be **long-lived** — a deployed Worker can't refresh temporary ones:

```bash
npx wrangler secret put AWS_ACCESS_KEY_ID
npx wrangler secret put AWS_SECRET_ACCESS_KEY
```

## Deploy

```bash
npm run deploy
```

Prints the Worker's URL, e.g. `https://ai-worker.<subdomain>.workers.dev`.

## Point the frontend at it

In the project root (not `ai-worker/`), set in `.env.local`:

```ini
VITE_AI_WORKER_URL=https://ai-worker.<subdomain>.workers.dev
```

No trailing slash — the router matches `/api/chat` exactly.

**For the GitHub Pages deploy:** `.env.local` is git-ignored and never
reaches CI. `deploy.yml` reads `VITE_AI_WORKER_URL` from a GitHub Actions
**repository variable** (not a secret — a public URL isn't sensitive): repo
**Settings → Secrets and variables → Actions → Variables → New repository
variable**. Without it the site builds and deploys cleanly and every AI call
fails immediately. It needs repo admin, and it is read at build time, so an
existing deployment won't pick it up until the workflow runs again.

## Testing

```bash
npm run dev                                              # worker on :8787
node test/redteam/redteam.mjs test/redteam/batch1.json   # adversarial suite
```

From the project root, the live integration suite can point at this Worker
instead of the Lambda:

```bash
LIVE=1 AI_URL=http://localhost:8787 npx vitest run services/pipeline.live.test.ts
```

Wrangler simulates KV locally, so rate limiting works before you've created a
real namespace.

## Debugging

```bash
npm run tail
```

Streams live logs from the deployed Worker.

| Symptom | Cause |
| --- | --- |
| `502 Bedrock request failed` | expired `.dev.vars` credentials, or the IAM policy is missing one of the three ARNs |
| `403 Origin not allowed` | `ALLOWED_ORIGINS` doesn't contain the Origin sent |
| Model "not available for this account" | account tier, not a policy problem |
| Replies truncated mid-marker | `maxTokens` too low; `src/bedrock.js` logs `stopReason: max_tokens` |
