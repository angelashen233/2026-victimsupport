import { describe, it, expect } from "vitest";
import { normalizeMarkers } from "./markers";

// ── Why this module exists ──────────────────────────────────────────────────
// MAP_PROMPT specifies its UI markers with PLACEHOLDERS written in the same
// bracket syntax as the marker itself:
//
//     Emit [MAP_EMBED: full hospital address] on its own line FIRST
//
// Nothing there distinguishes "the brackets are literal output" from
// "full hospital address is a slot to fill", and Llama 3 8B resolves it
// inconsistently. Observed live, for the same kind of request:
//
//   [MAP_EMBED: St. Paul's Hospital, 1081 Burrard St]   <- parses
//   **MAP_EMBED: 1140 W Georgia St, Vancouver**         <- does not
//   MAP_EMBED: [Map embed: full hospital address]       <- does not
//   3935 Kincaid Street, Burnaby, BC, V5G 2X6
//
// The marker that works (QUICK_REPLIES) is specified by example with real
// values instead. The prompt is being fixed too, but a model this
// inconsistent needs the parser to be forgiving, so repair happens in code.

describe("normalizeMarkers — MAP_EMBED", () => {
  it("leaves a well-formed marker alone", () => {
    const text = "[MAP_EMBED:1081 Burrard St, Vancouver, BC]\n\nPrimary Hospital: St. Paul's";
    expect(normalizeMarkers(text)).toBe(text);
  });

  it("leaves a well-formed marker wrapped in bold alone", () => {
    // The segment regex finds the inner marker, so this already renders.
    const text = "**[MAP_EMBED: 1081 Burrard St, Vancouver, BC]**";
    expect(normalizeMarkers(text)).toContain("[MAP_EMBED: 1081 Burrard St, Vancouver, BC]");
  });

  it("repairs the placeholder-copied form from the bug report", () => {
    const text = [
      "Here is the response:",
      "",
      "MAP_EMBED: [Map embed: full hospital address]",
      "3935 Kincaid Street, Burnaby, BC, V5G 2X6",
      "",
      "Primary Hospital:",
      "Burnaby Hospital",
    ].join("\n");

    const out = normalizeMarkers(text);
    expect(out).toContain("[MAP_EMBED:3935 Kincaid Street, Burnaby, BC, V5G 2X6]");
    // The placeholder line and the bare address line are both consumed.
    expect(out).not.toContain("Map embed: full hospital address");
    expect(out).toContain("Burnaby Hospital");
  });

  it("repairs the unbracketed bold form", () => {
    const out = normalizeMarkers("**MAP_EMBED: 1140 W Georgia St, Vancouver, BC V6E 2A8**");
    expect(out).toContain("[MAP_EMBED:1140 W Georgia St, Vancouver, BC V6E 2A8]");
  });

  it("repairs a plain unbracketed marker", () => {
    const out = normalizeMarkers("MAP_EMBED: 3935 Kincaid Street, Burnaby, BC");
    expect(out).toContain("[MAP_EMBED:3935 Kincaid Street, Burnaby, BC]");
  });

  it("drops a marker it cannot find an address for", () => {
    // Better to render nothing than an iframe pointed at placeholder text.
    const out = normalizeMarkers("MAP_EMBED: [Map embed: full hospital address]");
    expect(out).not.toContain("MAP_EMBED");
  });

  it("leaves text with no marker untouched", () => {
    const text = "I'm so sorry that happened to you. Would you like to talk about it?";
    expect(normalizeMarkers(text)).toBe(text);
  });
});

describe("normalizeMarkers — PIN_RESOURCE", () => {
  // MAP_PROMPT line 354 specifies this payload with CURLY quotes, where
  // INFO_PROMPT correctly uses straight ones. The parser's regex still
  // matches, so JSON.parse throws, the empty catch swallows it, and the text
  // is stripped anyway -- the pinned hospital card silently never appears.

  it("converts a curly-quoted payload into parseable JSON", () => {
    const curly =
      "[PIN_RESOURCE: {\u201Cname\u201D:\u201DBurnaby Hospital\u201D,\u201Cphone\u201D:\u201D(604) 434-4211\u201D}]";
    const out = normalizeMarkers(curly);

    const payload = out.match(/\[PIN_RESOURCE:\s*({.*?})\]/s)?.[1];
    expect(payload).toBeDefined();
    expect(JSON.parse(payload!)).toEqual({
      name: "Burnaby Hospital",
      phone: "(604) 434-4211",
    });
  });

  it("leaves a straight-quoted payload alone", () => {
    const straight = '[PIN_RESOURCE: {"name":"Burnaby Hospital","phone":"(604) 434-4211"}]';
    expect(normalizeMarkers(straight)).toBe(straight);
  });

  it("does not touch curly quotes in ordinary prose", () => {
    // Apostrophes and quotes in the user-visible reply must survive.
        const prose = "I\u2019m sorry. He said \u201Cno one will believe you\u201D and that scared me.";
    expect(normalizeMarkers(prose)).toBe(prose);
  });
});

describe("normalizeMarkers — collapsible title", () => {
  // INFO_PROMPT says "The first line inside the block is the title", and
  // ChatScreen renders that first line as the <summary>. When the model skips
  // it and starts with a resource, that resource is swallowed as the title --
  // observed live, where VictimLink BC became the clickable summary and
  // vanished from the list.

  it("inserts a title when the block starts with a bullet", () => {
    const text = "[COLLAPSIBLE_START]\n• WAVAW — 604-255-6344\n• BC Crisis Centre\n[COLLAPSIBLE_END]";
    const out = normalizeMarkers(text);
    const firstLine = out.split("\n")[1];

    expect(firstLine).not.toMatch(/^\s*•/);
    expect(out).toContain("• WAVAW — 604-255-6344"); // still present in the body
  });

  it("inserts a title when the block starts with a bolded resource name", () => {
    const text = "[COLLAPSIBLE_START]\n**VictimLink BC** — 1-800-563-0808\n• WAVAW\n[COLLAPSIBLE_END]";
    const out = normalizeMarkers(text);

    expect(out.split("\n")[1]).not.toContain("VictimLink");
    expect(out).toContain("VictimLink BC");
  });

  it("leaves a real title alone", () => {
    const text = "[COLLAPSIBLE_START]\nMore resources — tap to expand:\n• WAVAW\n[COLLAPSIBLE_END]";
    expect(normalizeMarkers(text)).toBe(text);
  });

  it("normalizes ** bold ** to the single-asterisk form the renderer supports", () => {
    // formatRegularText matches /\*.*?\*/, so "**x**" renders as literal
    // asterisks rather than bold text.
    expect(normalizeMarkers("**VictimLink BC** is open")).toBe("*VictimLink BC* is open");
  });

  it("does not mangle a lone asterisk or an empty pair", () => {
    expect(normalizeMarkers("2 * 3 = 6")).toBe("2 * 3 = 6");
  });
});

describe("normalizeMarkers — collapsible tag variants", () => {
  // Observed on the live site. MAP_PROMPT asked for "a [COLLAPSIBLE_START]
  // dropdown titled X", and the model folded the title into the tag:
  //   [COLLAPSIBLE_START:Other nearby hospitals — tap to expand]
  // The parser requires a bare [COLLAPSIBLE_START] with the title on the next
  // line, so nothing matched and both markers rendered as raw text.

  it("moves a title out of the opening tag onto its own line", () => {
    const text =
      "[COLLAPSIBLE_START:Other nearby hospitals — tap to expand]\nBurnaby Hospital is 3.39 km away.\n[COLLAPSIBLE_END]";
    const out = normalizeMarkers(text);

    expect(out).toContain("[COLLAPSIBLE_START]\nOther nearby hospitals — tap to expand\n");
    expect(out).not.toMatch(/\[COLLAPSIBLE_START:/);
    expect(out).toContain("Burnaby Hospital is 3.39 km away.");
  });

  it("tolerates a space after the colon", () => {
    const out = normalizeMarkers("[COLLAPSIBLE_START: More resources]\n• WAVAW\n[COLLAPSIBLE_END]");
    expect(out).toContain("[COLLAPSIBLE_START]\nMore resources\n");
  });

  it("leaves the correct bare form untouched", () => {
    const text = "[COLLAPSIBLE_START]\nMore resources — tap to expand:\n• WAVAW\n[COLLAPSIBLE_END]";
    expect(normalizeMarkers(text)).toBe(text);
  });

  it("removes an orphan END with no matching START", () => {
    // Renders as literal text otherwise, which is what the user sees.
    const out = normalizeMarkers("Here are some options.\n[COLLAPSIBLE_END]");
    expect(out).not.toContain("COLLAPSIBLE_END");
    expect(out).toContain("Here are some options.");
  });

  it("removes an orphan START with no matching END", () => {
    const out = normalizeMarkers("[COLLAPSIBLE_START]\nSome text that never closes.");
    expect(out).not.toContain("COLLAPSIBLE_START");
    expect(out).toContain("Some text that never closes.");
  });
});
