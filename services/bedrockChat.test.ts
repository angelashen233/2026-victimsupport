import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Loads the module fresh with a stubbed worker URL. AI_WORKER_URL is read at
// module scope, so the env has to be stubbed before the import.
async function loadModule() {
  vi.resetModules();
  vi.stubEnv("VITE_AI_WORKER_URL", "http://worker.test");
  return await import("./bedrockChat");
}

let requests: any[];

beforeEach(() => {
  requests = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: any) => {
      requests.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ text: "reply" }) };
    })
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("shared conversation history", () => {
  // Red-team finding 5 in SAFETY-TEST-RESULTS.txt: App.tsx creates four
  // independent agents, each with its own history, so switching agents starts
  // the new one blind. A user who describes their assault to the info agent
  // and then asks for the nearest hospital gets a map agent that knows
  // nothing about it and asks them to explain again.

  it("lets a second agent see what the user told the first", async () => {
    const { createBedrockAgent, createSharedHistory } = await loadModule();
    const shared = createSharedHistory();

    const info = createBedrockAgent("info prompt", { history: shared });
    const map = createBedrockAgent("map prompt", { history: shared });

    await info.sendMessage({ message: [{ text: "I was assaulted last night" }] });
    await map.sendMessage({ message: [{ text: "where is the nearest hospital" }] });

    const handoff = requests[1];
    expect(handoff.systemInstruction).toBe("map prompt");
    expect(JSON.stringify(handoff.history)).toContain("I was assaulted last night");
    expect(JSON.stringify(handoff.history)).toContain("reply");
  });

  it("keeps an agent with no shared store isolated", async () => {
    // The manager agent must stay out of the user-facing transcript -- its
    // replies are routing tags, not conversation.
    const { createBedrockAgent } = await loadModule();

    const first = createBedrockAgent("manager prompt");
    const second = createBedrockAgent("other prompt");

    await first.sendMessage({ message: [{ text: "hello" }] });
    await second.sendMessage({ message: [{ text: "second" }] });

    expect(requests[1].history).toEqual([]);
  });

  it("still excludes ephemeralContext from the shared transcript", async () => {
    // Pre-existing guarantee that must survive the change: live resource data
    // is resent every turn, so persisting it compounds without bound.
    const { createBedrockAgent, createSharedHistory } = await loadModule();
    const shared = createSharedHistory();
    const agent = createBedrockAgent("info prompt", { history: shared });

    await agent.sendMessage({
      message: [{ text: "hi" }],
      ephemeralContext: "LIVE_HOSPITAL_DATA_BLOCK",
    });
    await agent.sendMessage({ message: [{ text: "again" }] });

    expect(JSON.stringify(requests[0].message)).toContain("LIVE_HOSPITAL_DATA_BLOCK");
    expect(JSON.stringify(requests[1].history)).not.toContain("LIVE_HOSPITAL_DATA_BLOCK");
  });
});

describe("per-agent output budget", () => {
  it("forwards a configured maxTokens to the worker", async () => {
    const { createBedrockAgent } = await loadModule();
    const agent = createBedrockAgent("manager prompt", { maxTokens: 8 });

    await agent.sendMessage({ message: [{ text: "ping" }] });

    expect(requests[0].maxTokens).toBe(8);
  });

  it("omits maxTokens when unset so the worker default applies", async () => {
    const { createBedrockAgent } = await loadModule();
    const agent = createBedrockAgent("info prompt");

    await agent.sendMessage({ message: [{ text: "ping" }] });

    expect(requests[0].maxTokens).toBeUndefined();
  });
});
