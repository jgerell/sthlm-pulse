import type { Mode, Route } from "./api";

export type RGB = [number, number, number];
export type RGBA = [number, number, number, number];
export type Theme = "dark" | "light" | "aerial";

/** What the user picks: a theme, or the system's light/dark setting. */
export type ThemeChoice = Theme | "system";

export const THEME_ORDER: ThemeChoice[] = ["system", "dark", "light", "aerial"];

export type ColorKey =
  | "metroBlue" | "metroRed" | "metroGreen" | "rail"
  | "tram" | "roslagsbanan" | "ferry" | "bus" | "regional" | "roadFerry" | "ship";

const PALETTES: Record<Theme, Record<ColorKey, RGB>> = {
  // Muted versions of SL's line colors, so nothing glows against the dark map.
  dark: {
    metroBlue: [79, 142, 212],
    metroRed: [214, 86, 92],
    metroGreen: [84, 170, 112],
    rail: [208, 112, 158],
    tram: [214, 152, 74],
    roslagsbanan: [150, 124, 200],
    ferry: [86, 168, 184],
    bus: [168, 164, 154],
    regional: [196, 204, 104],
    roadFerry: [232, 198, 72],
    ship: [224, 228, 236],
  },
  // SL's own line colors, like the printed network map.
  light: {
    metroBlue: [0, 137, 202],
    metroRed: [215, 29, 36],
    metroGreen: [23, 157, 77],
    rail: [236, 97, 159],
    tram: [222, 124, 0],
    roslagsbanan: [140, 77, 160],
    ferry: [0, 150, 180],
    bus: [128, 130, 138],
    regional: [122, 138, 18],
    roadFerry: [200, 152, 0],
    ship: [44, 62, 96],
  },
  // Bright enough to stand out against forests, rooftops and dark water.
  aerial: {
    metroBlue: [72, 172, 255],
    metroRed: [255, 82, 88],
    metroGreen: [74, 222, 118],
    rail: [255, 128, 190],
    tram: [255, 172, 58],
    roslagsbanan: [190, 152, 255],
    ferry: [72, 220, 236],
    bus: [240, 234, 220],
    regional: [218, 240, 92],
    roadFerry: [255, 216, 72],
    ship: [226, 236, 250],
  },
};

export interface ThemeSettings {
  mapStyle: string;
  /** Aerial photos covering the base map's land, water and roads; its names stay on top. */
  photos?: boolean;
  /** Above the horizon when riding along. */
  sky: { top: string; horizon: string };
  /** Opacity of the base map's roads, kept low so transit lines stand out. */
  roadOpacity: number;
  /** Ring around rail vehicle dots, separating them from their own line. */
  dotRing: RGBA;
  /** Multiplies each mode's trail alpha. */
  trailAlphaScale: number;
  /** 3D buildings, shown when zoomed in. Kept close to the map's background. */
  buildingColor: RGB;
  /** Shading on hills; left out where the photos have shadows already. */
  slopes?: { strength: number; shadow: string; light: string };
  /** Station markers: a ring filled with the map's background, like a metro map. */
  stationFill: RGBA;
  stationRing: RGBA;
  /** Warning icons at stations with an acute disruption. */
  warning: RGBA;
  /** Station names, with an outline in the background color. */
  labelColor: RGBA;
}

export const THEMES: Record<Theme, ThemeSettings> = {
  dark: {
    mapStyle: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
    sky: { top: "#0a0d16", horizon: "#33405a" },
    roadOpacity: 0.45,
    dotRing: [240, 242, 246, 230],
    trailAlphaScale: 1,
    buildingColor: [50, 53, 61],
    slopes: { strength: 0.5, shadow: "#000000", light: "#3a4150" },
    stationFill: [16, 18, 24, 255],
    stationRing: [196, 202, 214, 230],
    warning: [217, 163, 90, 255],
    labelColor: [176, 182, 196, 255],
  },
  light: {
    mapStyle: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
    sky: { top: "#a9cbe6", horizon: "#f4efe4" },
    roadOpacity: 0.6,
    dotRing: [255, 255, 255, 255],
    trailAlphaScale: 1,
    buildingColor: [228, 228, 226],
    slopes: { strength: 0.35, shadow: "#8f959c", light: "#ffffff" },
    stationFill: [255, 255, 255, 255],
    stationRing: [64, 68, 78, 230],
    warning: [183, 116, 28, 255],
    labelColor: [74, 78, 88, 255],
  },
  aerial: {
    mapStyle: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
    photos: true,
    sky: { top: "#5f95c4", horizon: "#cfdbe0" },
    roadOpacity: 0,
    dotRing: [255, 255, 255, 255],
    trailAlphaScale: 1.6,
    // Unused: the photos are on the roofs.
    buildingColor: [201, 198, 191],
    stationFill: [16, 18, 24, 255],
    stationRing: [255, 255, 255, 255],
    warning: [255, 190, 96, 255],
    labelColor: [240, 242, 246, 255],
  },
};

export const THEME_LABELS: Record<ThemeChoice, string> = {
  system: "System",
  dark: "Mörk",
  light: "Ljus",
  aerial: "Flygfoto",
};

export function colorKey(route: Route): ColorKey {
  const desc = route.desc.toLowerCase();
  switch (route.mode) {
    case "metro":
      if (desc.includes("blå")) return "metroBlue";
      if (desc.includes("röd")) return "metroRed";
      return "metroGreen";
    case "rail":
      return "rail";
    case "tram":
      return desc.includes("roslagsbanan") ? "roslagsbanan" : "tram";
    case "ferry":
      return "ferry";
    default:
      return "bus";
  }
}

export function color(theme: Theme, key: ColorKey): RGB {
  return PALETTES[theme][key];
}

/** WCAG relative luminance. */
function luminance(rgb: RGB): number {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

const MIN_CONTRAST = 4.5;

/**
 * Inline style for a line badge filled with a line color. Light colors (such as
 * the dark theme's cream buses) get dark text; the rest are deepened until the
 * white line number is readable (WCAG AA), keeping their hue.
 */
export function badgeStyle(rgb: RGB): string {
  if (luminance(rgb) > 0.42) return `--c: rgb(${rgb.join(",")}); --fg: #16181d`;
  let fill = rgb;
  while (1.05 / (luminance(fill) + 0.05) < MIN_CONTRAST) {
    fill = fill.map((v) => Math.round(v * 0.96)) as RGB;
  }
  return `--c: rgb(${fill.join(",")})`;
}

export interface ModeStyle {
  label: string;
  /** Line colors shown as a stripe under the mode's pictogram. */
  swatches: ColorKey[];
  trailWidth: number;
  trailAlpha: number;
  dotRadius: number;
  /** Rail-type vehicles get a light ring; buses stay plain background texture. */
  dotRing: boolean;
  /** Alpha of the static route lines under the vehicles. */
  lineAlpha: number;
  lineWidth: number;
  /** Whether the route lines are shown before the user changes it in settings. */
  linesByDefault: boolean;
}

// Order is draw order (later = on top) and sidebar order (reversed).
export const MODES: Record<Mode, ModeStyle> = {
  bus: {
    label: "Buss",
    swatches: ["bus"],
    trailWidth: 1.2,
    trailAlpha: 40,
    dotRadius: 2.2,
    dotRing: false,
    lineAlpha: 35,
    lineWidth: 0.8,
    // Bus routes mostly redraw the street grid, so they start hidden.
    linesByDefault: false,
  },
  ferry: {
    label: "Båt",
    swatches: ["ferry"],
    trailWidth: 2,
    trailAlpha: 110,
    dotRadius: 3.4,
    dotRing: true,
    lineAlpha: 50,
    lineWidth: 1,
    // Ferry routes cross open water in long straight lines, so they start hidden.
    linesByDefault: false,
  },
  tram: {
    label: "Spårväg & lokalbana",
    swatches: ["tram", "roslagsbanan"],
    trailWidth: 2.5,
    trailAlpha: 120,
    dotRadius: 3.4,
    dotRing: true,
    lineAlpha: 150,
    lineWidth: 1.6,
    linesByDefault: true,
  },
  rail: {
    label: "Pendeltåg",
    swatches: ["rail"],
    trailWidth: 2.5,
    trailAlpha: 120,
    dotRadius: 3.9,
    dotRing: true,
    lineAlpha: 160,
    lineWidth: 1.8,
    linesByDefault: true,
  },
  metro: {
    label: "Tunnelbana",
    swatches: ["metroGreen", "metroRed", "metroBlue"],
    trailWidth: 2.5,
    trailAlpha: 120,
    dotRadius: 3.9,
    dotRing: true,
    lineAlpha: 160,
    lineWidth: 1.8,
    linesByDefault: true,
  },
};

export const MODE_ORDER = Object.keys(MODES) as Mode[];
