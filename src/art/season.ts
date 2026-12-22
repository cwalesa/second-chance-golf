// How the land looks through the year and through the day: seasonal ground colours, snow on the trees, and the colour of the light by the hour.
import type { Palette, RegionId, RGB } from '../progression';

const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** How much snow lies on the ground in winter, by region: deep in the mountains, a dusting inland, none by the sea or in the desert. */
export const WINTER_SNOW: Record<RegionId, number> = { parkland: 0.5, plains: 0.42, mountain: 0.82, coast: 0, desert: 0 };
const SNOW: RGB = [236, 242, 248];

/** The region's palette as it looks in one season (0 spring to 3 winter). Mown turf is kept greener than the rough, as a real club would. */
export function seasonPalette(p: Palette, region: RegionId, season: number): Palette {
  const q = { ...p };
  if (region === 'desert') return q;
  if (season === 0) { q.roughGood = mix(p.roughGood, [112, 178, 78], 0.22); }
  else if (season === 1) { q.roughGood = mix(p.roughGood, [118, 158, 66], 0.2); q.fairGood = mix(p.fairGood, [140, 200, 84], 0.15); }
  else if (season === 2) {
    q.roughGood = mix(p.roughGood, [164, 146, 70], 0.42); q.roughBad = mix(p.roughBad, [170, 130, 72], 0.4);
    q.fairGood = mix(p.fairGood, [168, 178, 84], 0.26); q.greenGood = mix(p.greenGood, [168, 198, 98], 0.18); q.teeGood = mix(p.teeGood, [168, 178, 84], 0.22);
  } else {
    const s = WINTER_SNOW[region];
    if (s) {
      q.roughGood = mix(p.roughGood, SNOW, s); q.roughBad = mix(p.roughBad, SNOW, s * 0.9);
      q.fairGood = mix(p.fairGood, [214, 226, 216], s * 0.62); q.fairWorn = mix(p.fairWorn, SNOW, s * 0.4);
      q.greenGood = mix(p.greenGood, [206, 226, 208], s * 0.4); q.teeGood = mix(p.teeGood, [214, 226, 216], s * 0.6);
      q.water = mix(p.water, [168, 200, 216], s * 0.5); q.waterDeep = mix(p.waterDeep, [110, 150, 178], s * 0.5);
      q.path = mix(p.path, SNOW, s * 0.4);
    } else { q.roughGood = mix(p.roughGood, [128, 142, 92], 0.3); q.fairGood = mix(p.fairGood, [138, 172, 98], 0.25); }
  }
  return q;
}

/** Snow caught on a sprite: the parts that face the light go white, most at the top. In place. */
export function snowCap(cv: HTMLCanvasElement, amount: number): HTMLCanvasElement {
  const c = cv.getContext('2d')!;
  let img: ImageData;
  try { img = c.getImageData(0, 0, cv.width, cv.height); } catch { return cv; }
  const d = img.data, w = cv.width, h = cv.height;
  for (let x = 0; x < w; x++) {
    // how deep below the nearest open sky this pixel is: snow sits on ledges and thins underneath them
    let depth = 0;
    for (let y = 0; y < h; y++) {
      const o = (y * w + x) * 4;
      if (d[o + 3] < 40) { depth = 0; continue; }
      const lum = (d[o] * 0.3 + d[o + 1] * 0.6 + d[o + 2] * 0.1) / 255;
      depth = lum < 0.2 ? Math.max(0, depth - 5) : depth + 1;
      if (lum < 0.17) continue;
      const k = Math.min(1, Math.max(0, 1 - depth / 30) * 0.75 + Math.max(0, lum - 0.34) * 1.7) * amount * (1 - (y / h) * 0.35);
      d[o] += (244 - d[o]) * k; d[o + 1] += (248 - d[o + 1]) * k; d[o + 2] += (253 - d[o + 2]) * k;
    }
  }
  c.putImageData(img, 0, 0);
  return cv;
}

/** Light through the day: the colour the scene is multiplied by, and how dark it has become (0 to 1), which brings up the lamps. */
export interface Light { rgb: RGB; dark: number; gold: number }
const KEYS: [number, RGB, number, number][] = [
  // hour, multiply colour, darkness, golden-hour strength
  [7, [255, 222, 190], 0.12, 0.7],
  [8, [255, 240, 222], 0, 0.35],
  [9.5, [255, 255, 255], 0, 0],
  [14.8, [255, 255, 255], 0, 0],
  [16.4, [255, 242, 224], 0, 0.45],
  [17.5, [255, 218, 188], 0.18, 1],
  [18.3, [214, 162, 162], 0.62, 0.55],
  [18.8, [146, 132, 186], 0.92, 0.1],
  [19.2, [108, 112, 176], 1, 0],
];
/** `hour` is the clock hour (7 to 19). Winter dusk comes about an hour early, summer's a little late. */
export function lightAt(hour: number, season = 0): Light {
  const h = hour > 12 ? hour + (season === 3 ? 0.8 * Math.min(1, (hour - 12) / 4) : season === 1 ? -0.35 * Math.min(1, (hour - 12) / 4) : 0) : hour;
  if (h <= KEYS[0][0]) return { rgb: KEYS[0][1], dark: KEYS[0][2], gold: KEYS[0][3] };
  for (let i = 1; i < KEYS.length; i++) {
    if (h > KEYS[i][0]) continue;
    const a = KEYS[i - 1], b = KEYS[i], t = (h - a[0]) / (b[0] - a[0]);
    return { rgb: mix(a[1], b[1], t), dark: a[2] + (b[2] - a[2]) * t, gold: a[3] + (b[3] - a[3]) * t };
  }
  const z = KEYS[KEYS.length - 1];
  return { rgb: z[1], dark: z[2], gold: z[3] };
}
