# AI Lambda

A Lambda function that proxies chat and structured-generation requests from
the victim-support frontend to AWS Bedrock (Llama 3 8B Instruct,
`ca-central-1`).

## Why it runs here rather than on Cloudflare

This replaced a Cloudflare Worker, now removed. One reason decided it:
**there is no access key.**

A Worker runs outside AWS, so the only way it can call Bedrock is with a
long-lived access key id and secret. That key has to be stored somewhere,
shipped somewhere, and rotated by hand when it leaks — which is exactly the
situation that prompted the move.

A Lambda in the same account as Bedrock uses its **execution role**. The SDK
picks up temporary, auto-rotating credentials from the environment. Nothing to
store, nothing to leak, nothing to rotate.

Secondary: it sits in the same region as Bedrock, and it lives in the account
that owns the model access, so there is one bill and one owner.

## What this costs you, honestly

Lambda bills **wall-clock GB-seconds, including time spent waiting on
Bedrock**. Cloudflare billed CPU time only, so waiting was free there. A chat
turn is almost entirely waiting. At 512 MB and ~5s per call that is ~2.5
GB-seconds per request, so Lambda's perpetual 400,000 GB-second monthly
allowance covers roughly 160,000 requests. Not a concern at this scale, but
the shape of the bill is different — check current free-tier terms rather than
trusting this paragraph.

The thing that actually matters: **this URL is public and spends money.**
`AuthType: NONE` means anyone who finds it can invoke it, and every invocation
costs a Lambda charge plus Bedrock tokens. On Cloudflare abuse mostly hit a
free quota. Here it hits a card. The origin check and the rate limiter are
what stand in the way, so treat them as load-bearing, and **set a billing
alarm before you hand the URL out** (see below).

## Prerequisites

1. **AWS SAM CLI.** Already installed on the machine this was deployed from;
   for a new machine:

   ```bash
   winget install Amazon.SAM-CLI        # Windows
   brew install aws-sam-cli             # macOS
   ```

   On Windows the installer ships `sam.cmd`, which Git Bash will not resolve
   as a bare `sam` — use a fresh terminal (the installer puts it on PATH), or
   call `"/c/Program Files/Amazon/AWSSAMCLI/bin/sam.cmd"` directly.

2. **Credentials with deploy permissions.** `aws login --profile <name>`
   gives temporary credentials that are good for 12 hours and renew for 90
   days without returning to the browser — nothing long-lived to store. The
   old Bedrock-only IAM user CANNOT deploy this: creating the stack needs
   CloudFormation, Lambda, IAM, DynamoDB and S3.

## Updating the deployed function

**Pushing to GitHub does NOT update the Lambda.** The only workflow in this
repo, `.github/workflows/deploy.yml`, builds the frontend to GitHub Pages and
never touches AWS. The running function is whatever `sam deploy` last
uploaded from somebody's machine, so source and production can silently
diverge — worth remembering before assuming a merged fix is live.

```bash
cd ai-lambda
npm run deploy -- --profile <your-profile>
```

That builds and deploys, then prints the change set and waits for
confirmation. A code-only change shows as:

```text
* Modify   AiFunction   AWS::Lambda::Function   Replacement: False
```

In-place, so the Function URL does not change. `Replacement: True` on the
URL or the table means something is being recreated — stop and look.

| | |
| --- | --- |
| `npm run deploy:dry` | build and show the change set without applying it |
| `npm run build` | build only |
| `npm run logs` | tail CloudWatch logs |

Stack name, region and capabilities live in `samconfig.toml`, which is
committed. That matters: forgetting `--region us-east-2` would target
`ca-central-1`, where an organization SCP denies Lambda, DynamoDB and
CloudFormation.

If credentials have expired — every AWS call failing with an expired-token
error — run `aws login --profile <your-profile>` first.

If a build fails with `Access is denied` on a path inside `.aws-sam`, that is
OneDrive holding a file open. `rm -rf .aws-sam` and retry. Build caching is
deliberately off in `samconfig.toml` for this reason.

### Automating it later

There is no CI deploy, which also means one person is the deploy mechanism.
If this outlives the hackathon, add a workflow on pushes to `main` touching
`ai-lambda/**`, authenticating with **GitHub OIDC** — an IAM role that trusts
GitHub's identity provider, so no AWS key is stored in the repo. Putting an
access key in GitHub secrets would reintroduce exactly the problem this
Lambda exists to remove.

## First-time deploy

```bash
cd ai-lambda
sam build
sam deploy --guided        # writes samconfig.toml; already committed here
```

The guided prompts that matter:

| Prompt | Answer |
| --- | --- |
| Stack Name | `ai-lambda` |
| AWS Region | `ca-central-1` — must match where Bedrock is enabled |
| `AllowedOrigins` | keep the default unless the site moves |
| `BedrockModelId` | keep the default |
| Allow SAM CLI IAM role creation | **Yes** — it creates the execution role |
| `AiFunction` has no authentication. Is this okay? | **Yes** — see the note above |
| Save arguments to configuration file | Yes |

Afterwards, `sam deploy` alone redeploys.

The stack prints `FunctionUrl` on success. That is the value the frontend
needs.

## Point the frontend at it

Local dev — in the project root (not here), `.env.local`:

```ini
VITE_AI_WORKER_URL=https://<id>.lambda-url.us-east-2.on.aws
```

The function lives in **us-east-2**, not `ca-central-1` — see the SCP note
above. Only the Bedrock call goes to Canada.

No trailing slash; the function matches `/api/chat` exactly.

**For the GitHub Pages deploy:** `.env.local` is git-ignored and never reaches
CI. `deploy.yml` reads `VITE_AI_WORKER_URL` from a GitHub Actions **repository
variable**: repo **Settings → Secrets and variables → Actions → Variables →
New repository variable**. Without it the site builds and deploys cleanly and
every AI call fails immediately, because the bundle has the URL undefined.

## Smoke test

```bash
curl -s -X POST "$URL/api/chat" \
  -H 'Content-Type: application/json' \
  -H 'Origin: https://angelashen233.github.io' \
  -d '{"systemInstruction":"Reply with exactly: pong","message":[{"text":"ping"}],"history":[]}'
```

Expect `{"text":"\n\npong"}` (Llama reliably prefixes replies with newlines).

| Symptom | Cause |
| --- | --- |
| `403 Origin not allowed` | `AllowedOrigins` does not contain the Origin you sent |
| `502 Bedrock request failed` | execution role lacks `bedrock:InvokeModel`, or the model id is wrong for this region |
| `429` immediately | a stale rate-limit row; wait one minute |
| Hangs then fails | Bedrock is slow; the 60s timeout covers the two-call report path |

Logs: `sam logs -n AiFunction --stack-name ai-lambda --tail`

## Set a billing alarm

Do this before sharing the URL. In the Billing console, **Budgets → Create
budget → Zero spend budget** (or a $5 monthly cost budget) with an email
alert. It does not cap spending — it tells you fast, which is what you need
for a public endpoint backed by a paid model.

## Switching models

Three things change together or the switch fails in ways that do not look
related to it:

1. `BedrockModelId` in `template.yaml` (also updates the IAM policy ARN, which
   is derived from it)
2. `MAX_CONTEXT_TOKENS` in `src/tokenBudget.mjs` — leaving it too high
   silently disables history trimming and brings back multi-turn 502s
3. The region, if the new model is not available in `ca-central-1`

A model reached through a cross-region inference profile rather than
in-region needs `bedrock:InvokeModel` on **both** the inference-profile ARN
and the foundation-model ARN in every region the profile routes to — and it
sends conversation content outside Canada.

## What changed from the Cloudflare Worker it replaced

Kept for anyone reading the git history, where that implementation still
lives.

| | Worker (Cloudflare) | this (AWS) |
| --- | --- | --- |
| Bedrock auth | static access key + aws4fetch | execution role, no key |
| Rate limit store | Workers KV | DynamoDB |
| Rate limit accuracy | read-then-write, could overshoot | one atomic conditional write |
| Billing | CPU time | wall clock, including Bedrock wait |
| CORS | in code | in code (**not** the Function URL `Cors` block — both would emit duplicate headers) |

The rate limiter was rewritten rather than ported: the KV version read the
counter and wrote it back, which let concurrent requests overshoot the limit.
That mattered more here, where every request past the limit spends real money
on Bedrock tokens.

## Tests

Run from the project root, where vitest is installed:

```bash
npx vitest run ai-lambda/
```
