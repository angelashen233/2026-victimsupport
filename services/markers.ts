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

const DEFAULT_COLLAPSIBLE_TITLE = "More resources — tap to expand:";

// A first line that is really a resource, not a heading: a bullet, a bolded
// name, or anything carrying a phone number.
const LOOKS_LIKE_CONTENT = /^\s*(?:[•\-*]|\*\*|\d+[.)]\s)|\d{3}[-.\s]?\d{4}/;

/**
 * The model writes the opening tag three ways. ChatScreen's parser accepts
 * only the bare one, and an unmatched tag renders to the user as raw text:
 *
 *   [COLLAPSIBLE_START]           <- what the parser wants
 *   [COLLAPSIBLE_START:Title]     <- seen live from MAP_PROMPT's "dropdown
 *   [COLLAPSIBLE_START: Title]       titled X" phrasing
 *
 * Fold the title out of the tag and onto the line the renderer reads it from.
 */
function repairCollapsibleTag(text: string): string {
  return text.replace(
    /\[COLLAPSIBLE_START\s*:\s*([^\]\n]*)\]/g,
    (_whole, title: string) => `[COLLAPSIBLE_START]\n${title.trim()}`
  );
}

/**
 * A START with no END, or an END with no START, never matches the parser's
 * paired regex, so the marker itself reaches the user as text. Drop it and
 * keep the content.
 */
function dropOrphanCollapsibles(text: string): string {
  const starts = (text.match(/\[COLLAPSIBLE_START\]/g) ?? []).length;
  const ends = (text.match(/\[COLLAPSIBLE_END\]/g) ?? []).length;
  if (starts === ends) return text;
  return text
    .replace(/\[COLLAPSIBLE_START\]\n?/g, "")
    .replace(/\n?\[COLLAPSIBLE_END\]/g, "")
    .trim();
}

/**
 * ChatScreen renders the first line inside [COLLAPSIBLE_START] as the
 * <summary>. INFO_PROMPT asks for a title there, but the model sometimes
 * starts straight into the list, and that first resource is then swallowed
 * into the summary and disappears from the list -- observed live with
 * VictimLink BC. Insert a title so the content stays content.
 */
function repairCollapsibleTitle(text: string): string {
  return text.replace(/\[COLLAPSIBLE_START\]\n?([\s\S]*?)\[COLLAPSIBLE_END\]/g, (whole, inner: string) => {
    const lines = inner.replace(/\n+$/, "").split("\n");
    const first = lines[0] ?? "";
    if (!first.trim() || !LOOKS_LIKE_CONTENT.test(first)) return whole;
    return `[COLLAPSIBLE_START]\n${DEFAULT_COLLAPSIBLE_TITLE}\n${lines.join("\n")}\n[COLLAPSIBLE_END]`;
  });
}

/**
 * formatRegularText recognises bold as text wrapped in SINGLE asterisks, so
 * a standard double-asterisk bold renders as literal asterisks instead.
 * Collapse the double form to the single one the renderer understands,
 * leaving lone asterisks (e.g. "2 * 3") untouched.
 */
function normalizeBold(text: string): string {
  return text.replace(/\*\*([^*\n]+)\*\*/g, "*$1*");
}

export function normalizeMarkers(text: string): string {
  if (!text) return text;
  // Order matters: fix the tag shape first, so repairCollapsibleTitle and the
  // orphan check both see blocks in the form they expect.
  return normalizeBold(
    dropOrphanCollapsibles(repairCollapsibleTitle(repairCollapsibleTag(repairPinResource(repairMapEmbed(text)))))
  );
}
