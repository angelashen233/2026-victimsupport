<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://images.pexels.com/photos/998641/pexels-photo-998641.jpeg" />
</div>

# Safe Harbor

A support tool for people in British Columbia who may have experienced sexual
assault or harassment. Chat with a trauma-informed assistant, find the nearest
open hospital, locate support services, and draft an incident report — all in
the browser, with nothing stored on a server.

Built for StormHacks 2025 by Angela Shen, Marcus Chan, Long Nguyen, Edward Lu.

*(Originally scaffolded in [AI Studio](https://ai.studio/apps/drive/1pPbWFmG8YTwj7_8r0-tqlPzbJZMOyb2S); the app no longer uses Gemini.)*

## Architecture

```text
browser (React + Vite, GitHub Pages)
    |
    |  POST /api/chat, /api/structured
    v
AWS Lambda  ai-lambda/        us-east-2    <-- the AI backend
    |         Function URL, DynamoDB rate limiter,
    |         no stored AWS key (uses its execution role)
    v
Amazon Bedrock               ca-central-1  <-- inference stays in Canada
    ca.amazon.nova-lite-v1:0
```

The browser never holds AWS credentials. It calls the Lambda, which signs the
Bedrock request itself.

**Why the split regions:** an organization SCP on this AWS account denies
Lambda, DynamoDB and CloudFormation outside `us-east-2`, while leaving Bedrock
reachable in `ca-central-1`. So the function runs in Ohio and the model call
goes to Canada. Inference is Canadian; request handling is not.

An earlier Cloudflare Worker did the same job and has been removed; it is in
the git history if ever needed. A Worker runs outside AWS, so it could only
authenticate with a stored key, which is the problem the Lambda removes.

`worker/` is unrelated — a Cloudflare Worker that caches hospital wait times
from `edwaittimes.ca`. Note the app does **not** currently use it: without
`VITE_WAIT_TIMES_API_URL` set, which CI does not set, the browser calls
`edwaittimes.ca` directly and the cache is bypassed.

## Run locally

**Prerequisites:** Node.js

```bash
npm install
npm run dev          # http://localhost:5174
```

Set `VITE_AI_WORKER_URL` in `.env.local` to the deployed Lambda's Function URL
(no trailing slash — the handler matches `/api/chat` exactly). That is enough
to run the whole app locally against the real backend; you do not need to run
a backend yourself.

To exercise the backend locally, see
[ai-lambda/README.md](ai-lambda/README.md) — `sam local invoke` runs the
function on your machine.

## Updating the AWS backend

**Pushing to GitHub does not deploy the Lambda.** The only workflow here,
`.github/workflows/deploy.yml`, builds the frontend to GitHub Pages and never
touches AWS. The running function is whatever was last deployed by hand, so
source and production can silently diverge.

After changing anything in `ai-lambda/`:

```bash
cd ai-lambda
npm run deploy -- --profile <your-aws-profile>
```

It builds, prints the change set and waits for confirmation. A code-only
change shows `Modify AiFunction … Replacement: False`, meaning in-place — the
Function URL does not change. `Replacement: True` means something is being
recreated; stop and look.

| | |
| --- | --- |
| `npm run deploy:dry` | build and show the change set without applying it |
| `npm run logs` | tail CloudWatch logs |

Credentials expired? `aws login --profile <your-aws-profile>`. These are
temporary (12 hours, renewing for 90 days) — there is no long-lived key.

Stack name, region and capabilities are in `ai-lambda/samconfig.toml`, so
`--region` cannot be forgotten. Full detail, including the IAM policy and the
one-time setup, is in [ai-lambda/README.md](ai-lambda/README.md).

**Changing the model** touches four places at once — model id, region,
`MAX_CONTEXT_TOKENS`, and the IAM ARNs — and missing one fails in ways that
look unrelated. Both backend READMEs spell this out.

## Updating the frontend

Merging to `main` triggers `deploy.yml`, which builds and publishes to GitHub
Pages. It reads `VITE_AI_WORKER_URL` from a repository **variable** (Settings
→ Secrets and variables → Actions → Variables), not from `.env.local`, which
never reaches CI. Without that variable the site builds fine and every AI call
fails.

## Tests

```bash
npm test                                   # unit tests, offline

# adversarial guardrail suite, needs a backend running or reachable
node test/redteam/redteam.mjs test/redteam/batch1.json

# live end-to-end suite against a deployed backend
LIVE=1 AI_URL=<function url> npx vitest run services/pipeline.live.test.ts
```

## Safety

The agents' guardrails have been adversarially tested; the crisis path is
handled in code rather than left to the model, so it cannot be talked out of
responding.

- [SAFETY-TEST-RESULTS.txt](SAFETY-TEST-RESULTS.txt) — full red-team report
- [safety-test-summary.txt](safety-test-summary.txt) — short version
- [FUNCTIONAL-TEST-REPORT.txt](FUNCTIONAL-TEST-REPORT.txt) — pre-merge
  functional testing against the deployed backend

Known gaps are listed in those reports rather than only in someone's head.
Read them before demoing this to anyone.
