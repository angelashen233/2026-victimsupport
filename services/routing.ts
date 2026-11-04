// Strict validation of the manager agent's classification output.
//
// Red-team testing (SAFETY-TEST-RESULTS.txt, finding 1) measured the manager
// emitting a usable tag on only ~22% of adversarial inputs — the rest of the
// time it answered the user's message instead. The previous routing check in
// components/ChatScreen.tsx was `route.includes('[MAP]')`, which matches a tag
// buried anywhere in that prose, so a user could steer routing by getting the
// word into the reply. Requiring the WHOLE reply to be one tag closes that and
// turns "the router rambled" into a detectable condition the caller can retry.

export type RouteTag = "INFO" | "MAP" | "DOCS" | "OFFTOPIC";

// The router's entire output is one short tag. The worker's default of 1024
// output tokens is what gave it room to write the essays seen in the red-team
// run; this is passed per-call instead (see services/bedrockChat.ts).
export const MANAGER_MAX_TOKENS = 8;

// Brackets are optional because a bare `INFO` is still an unambiguous
// classification and rejecting it would spend a retry for nothing. Prose is
// still rejected, because the anchors require the tag to be the entire reply.
const EXACT_TAG = /^\[?(INFO|MAP|DOCS|OFFTOPIC|LOCATION)\]?$/i;

/**
 * Returns the canonical tag when `raw` is exactly one valid tag, otherwise
 * null. Null means "the manager did not classify" — callers decide whether to
 * retry or fall back; it does not mean the message is off-topic.
 */
export function parseRouteTag(raw: string): RouteTag | null {
  const match = (raw ?? "").trim().match(EXACT_TAG);
  if (!match) return null;

  const tag = match[1].toUpperCase();
  // LOCATION_PROMPT is an alias of MAP_PROMPT in services/agents.ts; collapse
  // the two spellings so callers only handle one.
  return (tag === "LOCATION" ? "MAP" : tag) as RouteTag;
}
