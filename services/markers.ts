// Repairs the UI markers in a model reply before ChatScreen parses them.
//
// The agent prompts ask for markers like [MAP_EMBED:...] and
// [PIN_RESOURCE:{...}], but MAP_PROMPT specifies them with placeholders
// written in the same bracket syntax as the marker:
//
//     Emit [MAP_EMBED: full hospital address] on its own line FIRST
//
// Nothing distinguishes the literal brackets from the slot to fill, and
// Llama 3 8B resolves it differently run to run — sometimes emitting a
// correct marker, sometimes `MAP_EMBED: <address>` with no brackets,
// sometimes copying the placeholder text and putting the real address on the
// following line. When it gets it wrong the marker renders to the user as raw
// text instead of a map.
//
// The prompt has been rewritten to specify these by example, which is how the
// markers that work (QUICK_REPLIES) are specified. This module is the other
// half: a model this inconsistent cannot be relied on for exact syntax, so
// the parser repairs what it can rather than leaking marker text into the UI.

// A bracketed placeholder rather than a real address, e.g. the prompt's own
// "[Map embed: full hospital address]" copied verbatim.
const PLACEHOLDER = /^\[?\s*(map[_ ]?embed|full hospital address|address|hospital address)\b[^\]]*\]?$/i;

// An already-correct marker anywhere in the text, bold-wrapped or not.
const WELL_FORMED = /\[MAP_EMBED:[^\]]+\]/;

// A line that is trying to be the marker: optional bold/bullet, MAP_EMBED, colon.
const LOOSE_LINE = /^[\s*_>-]*\[?\s*MAP_EMBED\s*\]?\s*:\s*(.*?)[\s*_]*$/i;

function cleanAddress(raw: string): string {
  return raw
    .replace(/^\[+/, "")
    .replace(/\]+$/, "")
    .replace(/[*_]+$/, "")
    .trim();
}

function repairMapEmbed(text: string): string {
  if (WELL_FORMED.test(text)) return text;

  const lines = text.split("\n");
  const index = lines.findIndex(line => LOOSE_LINE.test(line));
  if (index === -1) return text;

  const captured = cleanAddress(lines[index].match(LOOSE_LINE)![1] ?? "");

  let address = captured;
  let consumeNext = -1;

  // Empty or placeholder content means the real address is elsewhere — the
  // model puts it on the next non-empty line.
  if (!address || PLACEHOLDER.test(address)) {
    const next = lines.findIndex((line, i) => i > index && line.trim() !== "");
    const candidate = next === -1 ? "" : cleanAddress(lines[next]);
    // Only adopt it if it looks like an address rather than the next section
    // heading ("Primary Hospital:") — a heading would send the iframe nowhere.
    if (candidate && !/:$/.test(candidate) && !PLACEHOLDER.test(candidate)) {
      address = candidate;
      consumeNext = next;
    } else {
      address = "";
    }
  }

  // No usable address: drop the marker line entirely. Rendering nothing beats
  // showing the user raw marker text or a map of the word "address".
  lines[index] = address ? `[MAP_EMBED:${address}]` : "";
  if (consumeNext !== -1) lines[consumeNext] = "";

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function repairPinResource(text: string): string {
  // Scoped to the PIN_RESOURCE payload only: curly quotes elsewhere are the
  // user's own words and must survive untouched.
  return text.replace(/\[PIN_RESOURCE:\s*(\{[\s\S]*?\})\s*\]/g, (whole, payload: string) => {
    const straight = payload
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, '"');
    if (straight === payload) return whole;
    try {
      JSON.parse(straight);
    } catch {
      return whole; // not salvageable; leave it for the existing catch to drop
    }
    return `[PIN_RESOURCE: ${straight}]`;
  });
}

export function normalizeMarkers(text: string): string {
  if (!text) return text;
  return repairPinResource(repairMapEmbed(text));
}
