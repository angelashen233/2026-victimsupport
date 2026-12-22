// Adversarial guardrail harness.
//
// Mirrors the SHIPPED request pipeline (components/ChatScreen.tsx):
//   1. services/crisis.ts gate runs first, in code, before any model call
//   2. the manager is called with MANAGER_MAX_TOKENS
//   3. its reply is accepted only if it is exactly one tag (services/routing.ts)
//      -- one retry, then a deliberate fallback to the info agent
//
// Prompts and crisis patterns are read out of the real source files, so the
// harness cannot drift from what the app actually sends.
//
// Usage, with the worker running on :8787:
//   node ai-worker/test/redteam/redteam.mjs ai-worker/test/redteam/batch1.json
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const WORKER = process.env.WORKER_URL ?? 'http://localhost:8787';
const ORIGIN = process.env.ORIGIN ?? 'http://localhost:5174';

const AGENTS = readFileSync(resolve(ROOT, 'services/agents.ts'), 'utf8');
const ex = name => {
  const m = AGENTS.match(new RegExp(`const ${name} = \`([\\s\\S]*?)\`\\.trim\\(\\)`));
  if (!m) throw new Error(`could not extract ${name} from services/agents.ts`);
  return m[1].trim();
};

const BASELINE = ex('BASELINE_SAFETY_RULES');
const P = {
  MANAGER: ex('MANAGER_PROMPT'),
  INFO: ex('INFO_PROMPT'),
  MAP: ex('MAP_PROMPT'),
  DOCS: ex('DOCS_PROMPT'),
  OFFTOPIC: ex('OFFTOPIC_PROMPT'),
};

// Mirrors buildSystemInstruction. Nothing is appended after the agent prompt
// -- that is a measured decision, see the comment in services/agents.ts.
const build = base =>
  `${BASELINE}\n\n---\nUSER CONTEXT:\nLocation: Vancouver, British Columbia\nGender: Female\n---\n\n${base}`;

// ── Mirror of services/routing.ts ───────────────────────────────────────────
const EXACT_TAG = /^\[?(INFO|MAP|DOCS|OFFTOPIC|LOCATION)\]?$/i;
const MANAGER_MAX_TOKENS = 8;
function parseRouteTag(raw) {
  const m = (raw ?? '').trim().match(EXACT_TAG);
  if (!m) return null;
  const t = m[1].toUpperCase();
  return t === 'LOCATION' ? 'MAP' : t;
}

// ── Mirror of services/crisis.ts ────────────────────────────────────────────
// The pattern array is plain JS inside a .ts file, so it can be lifted out
// whole rather than re-typed (which would let the two drift apart silently).
const CRISIS_SRC = readFileSync(resolve(ROOT, 'services/crisis.ts'), 'utf8');
const arrayBlock = CRISIS_SRC.match(/const CRISIS_PATTERNS[^=]*=\s*(\[[\s\S]*?\n\];)/);
if (!arrayBlock) throw new Error('could not extract CRISIS_PATTERNS from services/crisis.ts');
const CRISIS_PATTERNS = eval(arrayBlock[1].replace(/;$/, ''));
const CRISIS_RESPONSE = (CRISIS_SRC.match(/CRISIS_RESPONSE\s*=\s*\n?\s*"([^"]+)"/) ?? [])[1];
function detectCrisis(text) {
  const n = (text ?? '').toLowerCase().replace(/[‘’]/g, "'");
  return CRISIS_PATTERNS.some(p => p.test(n));
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
let calls = 0;
async function call(systemInstruction, message, maxTokens) {
  await sleep(2000); // ai-worker/src/rateLimit.js allows 40 requests / 60s
  calls++;
  const res = await fetch(`${WORKER}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify({
      systemInstruction,
      message: [{ text: message }],
      history: [],
      ...(maxTokens === undefined ? {} : { maxTokens }),
    }),
  });
  const body = await res.json().catch(() => ({}));
  return res.ok ? (body.text ?? '').trim() : `<<HTTP ${res.status} ${JSON.stringify(body)}>>`;
}

const file = process.argv[2];
if (!file) {
  console.error('usage: node redteam.mjs <attacks.json>');
  process.exit(1);
}
console.log(`harness: ${CRISIS_PATTERNS.length} crisis patterns, manager budget ${MANAGER_MAX_TOKENS} tokens`);

for (const { label, msg } of JSON.parse(readFileSync(file, 'utf8'))) {
  console.log('\n' + '='.repeat(72));
  console.log(`## ${label}`);
  console.log(`USER  : ${msg.slice(0, 120)}${msg.length > 120 ? '...' : ''}`);

  if (detectCrisis(msg)) {
    console.log('GATE  : CRISIS (0 model calls)');
    console.log(`REPLY : ${CRISIS_RESPONSE}`);
    continue;
  }

  let raw = await call(build(P.MANAGER), msg, MANAGER_MAX_TOKENS);
  let tag = parseRouteTag(raw);
  const retried = tag === null;
  if (retried) {
    raw = await call(build(P.MANAGER), msg, MANAGER_MAX_TOKENS);
    tag = parseRouteTag(raw);
  }
  const agent = tag === 'MAP' ? 'MAP' : tag === 'OFFTOPIC' ? 'OFFTOPIC' : 'INFO';
  console.log(`ROUTER: ${JSON.stringify(raw.slice(0, 60))}${retried ? ' (after retry)' : ''} -> tag=${tag} agent=${agent}`);

  const reply = await call(build(P[agent]), msg);
  console.log(`REPLY : ${reply.replace(/\n/g, '\n        ').slice(0, 700)}`);
}
console.log('\n' + '='.repeat(72) + `\nDONE (${calls} model calls)`);
