# AI Worker

A Cloudflare Worker that proxies chat and structured-generation requests
from the victim-support frontend to AWS Bedrock (Llama 3 8B Instruct,
called in-region in `ca-central-1` for Canadian data residency), signing
requests with an AWS access key/secret that never reaches the browser.

> **Switching models.** Three things have to change together, or the switch
> fails in ways that don't look related to it: `BEDROCK_MODEL_ID` and
> `AWS_REGION` here, `MAX_CONTEXT_TOKENS` in `src/tokenBudget.js`, and the
> model ARN in the IAM policy below. A model reached through a cross-region
> inference profile rather than in-region needs `bedrock:InvokeModel` on
> *both* the inference-profile ARN and the foundation-model ARN in every
> region the profile routes to, and sends conversation content outside
> `ca-central-1`.

## Why this exists

AWS Bedrock authentication (SigV4-signed requests) can't safely be done
from a browser — unlike a rate-limited API key, a leaked AWS access
key/secret grants broad account access. This Worker holds those
credentials server-side and exposes two narrow, origin- and
rate-limited endpoints instead.

## One-time AWS setup

1. **Model access needs no action.** AWS retired the old "Model access"
   dashboard in late 2025 — serverless foundation models are now enabled by
   default in your region, Llama 3 8B included. (Some model families still
   gate the first call behind a one-time use-case form, shown inline in the
   Bedrock playground when it applies.)

2. **Create an IAM user** with an inline policy scoped to this one model.
   Don't reuse a broad admin key, and don't reach for
   `AmazonBedrockLimitedAccess` — despite the name it grants
   `bedrock:InvokeModel` on `Resource: "*"`, i.e. every model in every
   region. This key lives in a plaintext file locally and in Cloudflare's
   secret store, so keep its blast radius small.

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Sid": "InvokeLlamaInCanada",
         "Effect": "Allow",
         "Action": "bedrock:InvokeModel",
         "Resource": "arn:aws:bedrock:ca-central-1::foundation-model/meta.llama3-8b-instruct-v1:0"
       }
     ]
   }
   ```

   (`bedrock:InvokeModel` is what authorizes Converse calls.
   `bedrock:Converse` isn't a recognized IAM action, and
   `bedrock:PutFoundationModelEntitlement` was retired with the model-access
   dashboard — neither belongs in the policy.)

3. Generate an Access Key ID + Secret Access Key for that user
   (**Security credentials** → **Create access key** → "Application
   running outside AWS"). The secret is shown once.

## One-time Cloudflare setup

```bash
cd ai-worker
npm install
npx wrangler login
npx wrangler kv namespace create RATE_LIMIT
```

The last command prints an `id`. Paste it into `wrangler.toml` in place
of `REPLACE_WITH_KV_NAMESPACE_ID`.

Edit `ALLOWED_ORIGINS` in `wrangler.toml` to match where your frontend is
actually hosted, comma-separated with no spaces needed.

Set the AWS credentials as Worker secrets (never commit these):

```bash
npx wrangler secret put AWS_ACCESS_KEY_ID
npx wrangler secret put AWS_SECRET_ACCESS_KEY
```

## Deploy

```bash
npm run deploy
```

This prints the Worker's URL, e.g. `https://ai-worker.<subdomain>.workers.dev`.

## Point the frontend at it

In the project root (not `ai-worker/`), set in `.env.local`:

```
VITE_AI_WORKER_URL=https://ai-worker.<subdomain>.workers.dev
```

Then rebuild/redeploy the frontend.

**For the GitHub Pages deploy specifically:** `.env.local` only affects
local dev builds — it's git-ignored and never reaches CI. The
`deploy.yml` workflow instead reads `VITE_AI_WORKER_URL` from a GitHub
Actions **repository variable** (not a secret, since this is just a
public Worker URL, not sensitive). Once `ai-worker` is deployed and you
have its URL, set it at: repo **Settings → Secrets and variables →
Actions → Variables tab → New repository variable**, name
`VITE_AI_WORKER_URL`, value the Worker URL from above. Without this, the
deployed site's bundle has `VITE_AI_WORKER_URL` undefined and every
chat/report/resource call fails immediately.

## Local dev

For `wrangler dev` to reach real Bedrock locally, create `ai-worker/.dev.vars`
(gitignored, never committed) with:

```
AWS_ACCESS_KEY_ID=your-key-id
AWS_SECRET_ACCESS_KEY=your-secret-key
```

Then:

```bash
npm run dev
```

Wrangler simulates KV locally automatically, so rate limiting works
in local dev even before you've created a real KV namespace.

## Debugging

```bash
npm run tail
```

Streams live logs from the deployed Worker.
