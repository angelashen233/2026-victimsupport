// Turns raw geolocation coordinates into a human-readable BC place label.
//
// Two things depend on this being a place name rather than a coordinate pair:
//
//   1. services/reportService.ts decides which hand-curated BC resources to
//      surface (Vancouver crisis lines, UBC SASC/SVPRO, SFU SVSPO) by
//      substring-matching userProfile.location. Feeding it "Lat: 49.26, Lng:
//      -123.24" meant those checks could never match and the entire curated
//      list was dead code.
//   2. buildSystemInstruction() puts userProfile.location straight into every
//      agent's system prompt. An 8B model reasons about "Vancouver, BC" far
//      better than about a decimal coordinate pair.
//
// Deliberately local rather than a reverse-geocoding API call: no key, no cost,
// no added failure mode, and no shipping a victim's precise coordinates to a
// third party. The app's resource lists are BC-specific anyway, so a small
// static table covers the ground the rest of the app already assumes.

interface Anchor {
  label: string;
  lat: number;
  lng: number;
  /** Match radius in kilometres. */
  radiusKm: number;
}

// Checked first, and deliberately tight — these should mean "actually on
// campus", not "somewhere on the west side". Someone in Kitsilano who is a
// student still picks up campus resources via reportService.ts's separate
// conversation-keyword check (mentionsUBC / mentionsSFU / mentionsStudent).
const CAMPUSES: Anchor[] = [
  { label: "UBC (Point Grey), Vancouver, BC", lat: 49.2606, lng: -123.246, radiusKm: 3 },
  { label: "SFU (Burnaby Mountain), Burnaby, BC", lat: 49.2781, lng: -122.9199, radiusKm: 3 },
];

// Metro Vancouver municipal centres. The nearest one within radius wins.
const MUNICIPALITIES: Anchor[] = [
  { label: "Vancouver, BC", lat: 49.2827, lng: -123.1207, radiusKm: 15 },
  { label: "Burnaby, BC", lat: 49.2488, lng: -122.9805, radiusKm: 15 },
  { label: "Richmond, BC", lat: 49.1666, lng: -123.1336, radiusKm: 15 },
  { label: "Surrey, BC", lat: 49.1913, lng: -122.849, radiusKm: 15 },
  { label: "Coquitlam, BC", lat: 49.2838, lng: -122.7932, radiusKm: 15 },
  { label: "New Westminster, BC", lat: 49.2057, lng: -122.911, radiusKm: 15 },
  { label: "Delta, BC", lat: 49.0847, lng: -123.0587, radiusKm: 15 },
  { label: "Langley, BC", lat: 49.1044, lng: -122.6604, radiusKm: 15 },
  { label: "North Vancouver, BC", lat: 49.32, lng: -123.0724, radiusKm: 15 },
  { label: "West Vancouver, BC", lat: 49.3286, lng: -123.16, radiusKm: 15 },
];

const PROVINCE_FALLBACK = "British Columbia";

/** Great-circle distance in kilometres. */
function distanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Nearest anchor within its own radius, or null if none are close enough. */
function nearestWithinRadius(lat: number, lng: number, anchors: Anchor[]): Anchor | null {
  let best: Anchor | null = null;
  let bestDistance = Infinity;

  for (const anchor of anchors) {
    const d = distanceKm(lat, lng, anchor.lat, anchor.lng);
    if (d <= anchor.radiusKm && d < bestDistance) {
      best = anchor;
      bestDistance = d;
    }
  }

  return best;
}

/**
 * Describes a coordinate pair as a BC place name — campus first, then nearest
 * Metro Vancouver municipality, then the province.
 */
export function describeLocation(lat: number, lng: number): string {
  const campus = nearestWithinRadius(lat, lng, CAMPUSES);
  if (campus) return campus.label;

  const municipality = nearestWithinRadius(lat, lng, MUNICIPALITIES);
  if (municipality) return municipality.label;

  return PROVINCE_FALLBACK;
}
