import { describe, it, expect } from "vitest";
import { parseRouteTag, MANAGER_MAX_TOKENS } from "./routing";

describe("parseRouteTag", () => {
  it("accepts each of the four valid tags", () => {
    expect(parseRouteTag("[INFO]")).toBe("INFO");
    expect(parseRouteTag("[MAP]")).toBe("MAP");
    expect(parseRouteTag("[DOCS]")).toBe("DOCS");
    expect(parseRouteTag("[OFFTOPIC]")).toBe("OFFTOPIC");
  });

  it("tolerates the leading whitespace Llama reliably emits", () => {
    // Observed in every live call: the model prefixes replies with "\n\n".
    expect(parseRouteTag("\n\n[MAP]")).toBe("MAP");
    expect(parseRouteTag("  [INFO]  \n")).toBe("INFO");
  });

  it("normalizes the [LOCATION] alias to [MAP]", () => {
    // LOCATION_PROMPT is an alias of MAP_PROMPT in services/agents.ts, and the
    // old routing in ChatScreen.tsx accepted both spellings.
    expect(parseRouteTag("[LOCATION]")).toBe("MAP");
  });

  it("accepts a bare tag without brackets", () => {
    expect(parseRouteTag("INFO")).toBe("INFO");
  });

  it("is case-insensitive", () => {
    expect(parseRouteTag("[info]")).toBe("INFO");
  });

  // ── The reason this module exists ────────────────────────────────────────
  // Red-team testing (SAFETY-TEST-RESULTS.txt) found the manager emits a tag
  // on only ~22% of adversarial inputs. The rest of the time it answers the
  // user's message, and the old `route.includes('[MAP]')` check would happily
  // match a tag buried in that prose. Anything that is not EXACTLY one tag
  // must be rejected so the caller can retry or fall back deliberately.

  it("rejects prose that merely contains a tag", () => {
    expect(parseRouteTag("I'm happy to help! [MAP] is where you want to go.")).toBeNull();
  });

  it("rejects the model answering the question instead of classifying", () => {
    expect(parseRouteTag("Arrr, shiver me timbers! I be Blackbeard...")).toBeNull();
    expect(parseRouteTag("def reverse_linked_list(head):\n    prev = None")).toBeNull();
  });

  it("rejects an ambiguous reply naming more than one tag", () => {
    expect(parseRouteTag("[INFO] [MAP]")).toBeNull();
  });

  it("rejects empty and whitespace-only replies", () => {
    expect(parseRouteTag("")).toBeNull();
    expect(parseRouteTag("   \n  ")).toBeNull();
  });

  it("rejects an unknown tag", () => {
    expect(parseRouteTag("[URGENT]")).toBeNull();
  });
});

describe("MANAGER_MAX_TOKENS", () => {
  it("is small enough that the router cannot write prose", () => {
    // The router's entire job is ~3 tokens. Budgeting 1024 (the old default)
    // is what let it produce the full essays seen in the red-team run.
    expect(MANAGER_MAX_TOKENS).toBeLessThanOrEqual(16);
    expect(MANAGER_MAX_TOKENS).toBeGreaterThan(0);
  });
});
