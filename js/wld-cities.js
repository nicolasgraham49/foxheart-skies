// City realism: per-city SKYLINE parameters for the featured regions (surroundings.js).
// The downtown cores already exist as analytic city blobs ({lat, lon, r, d, h} — position,
// radius, density, tallest-building height). What they lacked was identity: every core
// extruded the same blue-grey glass. This table gives each featured city a glass tint
// family, a masonry tint family and an accent colour (drawn from the airport identity
// palette in env-identity.js — Tampa teal, Miami pink, JFK taxi yellow, Heathrow purple,
// Haneda red, Dubai gold...), plus a peak-height scale and a tower-density scale.
// terrain.js (City) turns each qualifying core blob (h >= 90, d >= 0.75) into a skyline
// cluster via wld-hood.js genSkyline(); the parameters live here so a city is tuned by
// editing one row, never by hand-building a scene.
import { REGIONS } from './surroundings.js';

// glass / wall: linear RGB base tints for tower instance colours (varied per tower by hash)
// accent: a minority of towers take this tint (the city's signature colour)
// hScale: skyline peak height as a fraction of the blob's tallest-building height
// density: tower spacing scale (1 = the standard ~62 m jittered grid, higher = tighter)
export const SKYLINE = {
  tampa:     { glass: [0.40, 0.51, 0.57], wall: [0.76, 0.72, 0.66], accent: [0.15, 0.44, 0.44], hScale: 0.95, density: 1.0 },
  miami:     { glass: [0.54, 0.62, 0.63], wall: [0.92, 0.85, 0.78], accent: [0.96, 0.64, 0.72], hScale: 1.0, density: 1.1 },
  seoul:     { glass: [0.44, 0.51, 0.59], wall: [0.79, 0.81, 0.83], accent: [0.19, 0.29, 0.54], hScale: 1.0, density: 1.25 },
  la:        { glass: [0.49, 0.54, 0.59], wall: [0.84, 0.79, 0.71], accent: [0.84, 0.61, 0.34], hScale: 1.0, density: 1.0 },
  sf:        { glass: [0.47, 0.55, 0.57], wall: [0.81, 0.81, 0.79], accent: [0.12, 0.47, 0.42], hScale: 0.95, density: 1.0 },
  nyc:       { glass: [0.39, 0.46, 0.55], wall: [0.60, 0.56, 0.52], accent: [0.95, 0.70, 0.09], hScale: 1.0, density: 1.3 },
  panama:    { glass: [0.51, 0.59, 0.61], wall: [0.89, 0.83, 0.75], accent: [0.17, 0.61, 0.35], hScale: 1.0, density: 1.0 },
  tokyo:     { glass: [0.43, 0.49, 0.57], wall: [0.79, 0.78, 0.76], accent: [0.64, 0.09, 0.17], hScale: 1.0, density: 1.3 },
  london:    { glass: [0.41, 0.47, 0.55], wall: [0.64, 0.60, 0.56], accent: [0.33, 0.16, 0.51], hScale: 0.95, density: 1.1 },
  dubai:     { glass: [0.54, 0.57, 0.54], wall: [0.87, 0.81, 0.67], accent: [0.97, 0.79, 0.44], hScale: 1.0, density: 1.0 },
  singapore: { glass: [0.45, 0.54, 0.54], wall: [0.83, 0.85, 0.81], accent: [0.89, 0.44, 0.69], hScale: 1.0, density: 1.15 },
};
// ---- far-ring landmark forms: the REAL towers of a featured downtown, at
// their real coordinates, so the skyline ring reads as THAT city from the air
// and not just a tinted cluster of jittered boxes. terrain.js converts each
// entry's lat/lon into the local frame and wld-hood.js genSkylineLandmarks()
// builds the forms into the same far-ring lists genSkyline fills; genSkyline
// keeps its generic towers off each landmark's footprint. Field semantics:
//   cyl: radius (m) of a cylindrical tower; w/d: footprint (m); st: hood body
//   style (2 glass, 3 office); col: linear RGB tint; tiers: 3-step setback
//   stack; crown: hip-roof cap in the entry's crown colour; pyramid: upper
//   tiers rotated 45 degrees with a stepped cap.
// Heights, positions and forms are sourced per city (Tampa:
// fsim-harness/citywalk-refs/tampa/REFERENCE.md); footprints are modelled
// typical floor plates. The walk district (citywalk.js) imports Tampa's row
// from here too — one table, two fidelities, no drift.
export const SKYLINE_LANDMARKS = {
  tampa: [
    { name: 'Rivergate Tower', lat: 27.9473, lon: -82.4606, h: 138, cyl: 19, st: 3, col: [0.84, 0.80, 0.69] }, // the "beer can": beige limestone cylinder on the riverbank
    { name: 'Bank of America Plaza', lat: 27.9468, lon: -82.4591, h: 176, w: 36, d: 36, st: 2, col: [0.80, 0.85, 0.82], tiers: 1 }, // white marble + deep-green glass, flat setback top — NO spire (the spired BoA Plaza is Atlanta's)
    { name: 'Park Tower', lat: 27.9477, lon: -82.4593, h: 140, w: 38, d: 28, st: 3, col: [0.78, 0.76, 0.72] }, // pale slab (2019 repaint)
    { name: '100 North Tampa', lat: 27.9455, lon: -82.4583, h: 176, w: 38, d: 38, st: 3, col: [0.72, 0.58, 0.47], tiers: 1, crown: 1, crownCol: [0.15, 0.30, 0.22] }, // the "Regions Building": Rosa Dante granite + green Gothic crown; Tampa's tallest
    { name: 'One Tampa City Center', lat: 27.9468, lon: -82.4570, h: 164, w: 42, d: 30, st: 2, col: [0.55, 0.62, 0.68] }, // glass slab
    { name: 'Wells Fargo Center', lat: 27.9447, lon: -82.4578, h: 95, w: 30, d: 30, st: 3, col: [0.58, 0.60, 0.62] },
    { name: 'Truist Place', lat: 27.9470, lon: -82.4561, h: 160, w: 36, d: 36, st: 3, col: [0.62, 0.60, 0.58], tiers: 1, pyramid: 1 }, // stepped ziggurat top, upper floors rotated 45 degrees
  ],
};
export function landmarksFor(regionId) { return (regionId && SKYLINE_LANDMARKS[regionId]) || null; }

const FALLBACK = { glass: [0.45, 0.51, 0.57], wall: [0.74, 0.71, 0.66], accent: [0.5, 0.5, 0.48], hScale: 1.0, density: 1.0 };

const REGION_OF = new Map();
for (const r of REGIONS) for (const c of r.cities) REGION_OF.set(c, r.id);

// A city blob from the masks (the same object as in REGIONS) -> its skyline style,
// or null when the blob is not a skyline core (too low / too sparse to read as a downtown).
export function skylineStyle(cityObj) {
  if (!cityObj || cityObj.h < 90 || cityObj.d < 0.75) return null;
  const id = REGION_OF.get(cityObj);
  return (id && SKYLINE[id]) || FALLBACK;
}
export function regionIdOf(cityObj) { return REGION_OF.get(cityObj) || null; }
