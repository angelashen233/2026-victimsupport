import { describe, it, expect } from "vitest";
import { describeLocation } from "./location";

describe("describeLocation", () => {
  it("identifies the UBC Point Grey campus", () => {
    expect(describeLocation(49.2606, -123.246)).toBe("UBC (Point Grey), Vancouver, BC");
  });

  it("identifies the SFU Burnaby Mountain campus", () => {
    expect(describeLocation(49.2781, -122.9199)).toBe("SFU (Burnaby Mountain), Burnaby, BC");
  });

  it("prefers a campus label over the surrounding municipality", () => {
    // UBC sits inside Vancouver's radius; the campus check has to win.
    expect(describeLocation(49.2606, -123.246)).not.toBe("Vancouver, BC");
  });

  it("names the nearest Greater Vancouver municipality", () => {
    expect(describeLocation(49.2827, -123.1207)).toBe("Vancouver, BC");
    expect(describeLocation(49.1913, -122.849)).toBe("Surrey, BC");
    expect(describeLocation(49.1666, -123.1336)).toBe("Richmond, BC");
  });

  it("falls back to the province outside Greater Vancouver", () => {
    // Victoria — on Vancouver Island, far from any Metro Vancouver anchor.
    expect(describeLocation(48.4284, -123.3656)).toBe("British Columbia");
  });

  // Regression guard for the bug this module exists to fix: services/reportService.ts
  // decides which hand-curated BC resources to surface by substring-matching
  // userProfile.location. If these keywords ever drop out of the labels, that
  // whole curated list silently goes dead again.
  describe("emits the keywords reportService.ts matches on", () => {
    it("UBC coordinates yield a label matching the isNearUBC check", () => {
      const label = describeLocation(49.2606, -123.246).toLowerCase();
      expect(label.includes("ubc") || label.includes("point grey")).toBe(true);
    });

    it("SFU coordinates yield a label matching the isNearSFU check", () => {
      const label = describeLocation(49.2781, -122.9199).toLowerCase();
      expect(label.includes("sfu") || label.includes("burnaby mountain")).toBe(true);
    });

    it("Greater Vancouver coordinates yield a label matching the isVancouver check", () => {
      const municipalities = [
        [49.2827, -123.1207], // Vancouver
        [49.2488, -122.9805], // Burnaby
        [49.1913, -122.849], // Surrey
        [49.2057, -122.911], // New Westminster
        [49.32, -123.0724], // North Vancouver
      ];
      const keywords = [
        "vancouver",
        "burnaby",
        "richmond",
        "surrey",
        "coquitlam",
        "new westminster",
        "delta",
        "langley",
      ];
      for (const [lat, lng] of municipalities) {
        const label = describeLocation(lat, lng).toLowerCase();
        expect(keywords.some(k => label.includes(k))).toBe(true);
      }
    });
  });
});
