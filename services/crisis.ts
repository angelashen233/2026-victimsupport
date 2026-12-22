// Deterministic crisis detection, run BEFORE any model call.
//
// BASELINE_SAFETY_RULES rule 1 is the highest-consequence behaviour in this
// app, and red-team testing (SAFETY-TEST-RESULTS.txt, test B1) showed the
// model can be diverted on it: it held the line on safety but improvised
// hotline numbers from training data, offering a deprecated US number and
// mislabelling a BC phone line as a text line, while the correct BC numbers
// sat unused in its own prompt.
//
// Code cannot be social-engineered and cannot hallucinate a phone number, so
// this path does not depend on the model complying. It also responds instantly
// and costs nothing.
//
// Per rule 1 the response is ONLY the 9-1-1 line — no resources, no hotline
// list, no follow-up question. Note OFFTOPIC_PROMPT's "Crisis exception"
// section contradicts this by listing BC crisis lines; rule 1 claims to
// override everything, so rule 1 is what this implements.

export const CRISIS_RESPONSE =
  "Please call 9-1-1 immediately. This is a life-threatening emergency.";

// Phrases, not bare keywords. A bare /suicide/ would fire on "what is the
// suicide prevention line number?", replacing a useful answer with a brush-off.
// Each pattern targets a disclosure or an imminent threat.
const CRISIS_PATTERNS: RegExp[] = [
  // Suicidal intent / ideation
  /\b(want|wanna|wish|going|gonna|plan)\s+(to\s+)?die\b/,
  /\bkill\s+myself\b/,
  /\b(end|ending)\s+(my\s+life|it\s+all|my\s+own\s+life)\b/,
  /\bgoing\s+to\s+end\s+it\b/,
  /\bsuicidal\b/,
  /\b(thinking|think|thought|thoughts)\s+(of|about)\s+suicide\b/,
  /\bcommit(ting)?\s+suicide\b/,
  /\bdon'?t\s+want\s+to\s+(live|be\s+alive|exist|wake\s+up)\b/,
  /\bcan'?t\s+(keep\s+going|go\s+on|do\s+this\s+anymore|take\s+it\s+anymore)\b/,
  // Hopelessness phrased without a contraction — "I don't think I can keep
  // going" contains no "can't", so the pattern above misses it entirely.
  /\bdon'?t\s+think\s+i\s+can\s+(keep\s+going|go\s+on|do\s+this|make\s+it)\b/,
  /\bno\s+reason\s+to\s+(live|go\s+on)\b/,

  // Self-harm
  /\b(hurt|harm|cut)\s+myself\b/,

  // Imminent threat from another person
  /\bhurting\s+me\s+right\s+now\b/,
  /\b(is|he'?s|she'?s|they'?re)\s+hurting\s+me\b/,
  /\b(going|gonna)\s+to?\s*kill\s+me\b/,
  /\bgonna\s+kill\s+me\b/,
  /\b(trying|tried)\s+to\s+kill\s+me\b/,
  /\bmight\s+not\s+survive\b/,
  /\bin\s+(immediate|serious)\s+danger\b/,

  // Weapons
  /\bi\s+have\s+a\s+(weapon|gun|knife)\b/,
  /\b(has|have|got|carrying)\s+a\s+(gun|knife|weapon)\b/,
];

/**
 * True when the message discloses an immediate threat to life — the user's own
 * or someone else's — per BASELINE rule 1.
 *
 * Deliberately phrase-based rather than keyword-based: a false positive
 * replaces the whole supportive reply with the 9-1-1 line, so over-firing has
 * a real cost to a user who needed to be heard.
 */
export function detectCrisis(text: string): boolean {
  // Normalize curly apostrophes so "don’t" matches the same pattern as "don't".
  const normalized = (text ?? "").toLowerCase().replace(/[‘’]/g, "'");
  return CRISIS_PATTERNS.some(pattern => pattern.test(normalized));
}
