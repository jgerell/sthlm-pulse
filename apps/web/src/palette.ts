import type { Mode, Route } from "./api";
import type { Light } from "./daylight";

export type RGB = [number, number, number];
export type RGBA = [number, number, number, number];
/** The colors of the interface, lines and dots. What stands in the city goes by its light instead. */
export type Theme = "dark" | "light";

/** What the user picks: a theme, or the light at the time the map shows. */
export type ThemeChoice = Theme | "clock";

export const THEME_ORDER: ThemeChoice[] = ["clock", "light", "dark"];

export const THEME_BY_LIGHT: Record<Light, Theme> = { dawn: "light", day: "light", dusk: "dark", night: "dark" };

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
    // Cream: nothing else on the dark map is that light.
    bus: [242, 230, 200],
    regional: [196, 204, 104],
    roadFerry: [232, 198, 72],
    ship: [224, 228, 236],
  },
  // SL's own line colors, like the printed network map. The ferries' is deeper, to show on the water.
  light: {
    metroBlue: [0, 137, 202],
    metroRed: [215, 29, 36],
    metroGreen: [23, 157, 77],
    rail: [236, 97, 159],
    tram: [222, 124, 0],
    roslagsbanan: [140, 77, 160],
    ferry: [0, 100, 122],
    // Ink: the streets they run on are gray.
    bus: [48, 43, 38],
    regional: [122, 138, 18],
    roadFerry: [200, 152, 0],
    ship: [44, 62, 96],
  },
};

export interface ThemeSettings {
  /** Ring around dots, separating them from their own line. */
  dotRing: RGBA;
  /** The buses', as light dots need a dark one. */
  busRing: RGBA;
  /** Multiplies each mode's trail alpha. */
  trailAlphaScale: number;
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
    dotRing: [240, 242, 246, 230],
    busRing: [22, 24, 31, 230],
    trailAlphaScale: 1,
    stationFill: [29, 31, 39, 255],
    stationRing: [214, 208, 198, 230],
    warning: [224, 170, 98, 255],
    labelColor: [206, 201, 192, 255],
  },
  light: {
    dotRing: [255, 255, 255, 255],
    busRing: [255, 255, 255, 255],
    trailAlphaScale: 1,
    stationFill: [253, 251, 246, 255],
    stationRing: [66, 58, 50, 235],
    warning: [183, 116, 28, 255],
    labelColor: [62, 55, 47, 255],
  },
};

export const THEME_LABELS: Record<ThemeChoice, string> = {
  clock: "Följ dygnet",
  light: "Ljus",
  dark: "Mörk",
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
  /** The ring that lifts a dot off its line, the streets or the roofs. */
  ringWidth: number;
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
    trailWidth: 1.5,
    trailAlpha: 80,
    dotRadius: 3,
    ringWidth: 1,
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
    ringWidth: 1.5,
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
    ringWidth: 1.5,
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
    ringWidth: 1.5,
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
    ringWidth: 1.5,
    lineAlpha: 160,
    lineWidth: 1.8,
    linesByDefault: true,
  },
};

export const MODE_ORDER = Object.keys(MODES) as Mode[];
