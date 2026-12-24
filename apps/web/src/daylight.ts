// The light over Stockholm at a moment, from how high the sun stands.

/** The map's light, by Mapbox Standard's names. */
export type Light = "dawn" | "day" | "dusk" | "night";

/** Degrees over the horizon where the light changes. Dusk is dark, stars and all, so it waits for the sunset. */
const NIGHT_UNDER = -6;
const MORNING_OVER = 2;
const SUNSET = -0.8;
const [LON, LAT] = [18.07, 59.33];

const RAD = Math.PI / 180;

/** `moment` is in milliseconds since 1970. */
export function lightAt(moment: number): Light {
  // The Astronomical Almanac's short formula, good to a hundredth of a degree.
  const days = moment / 86_400_000 - 10_957.5;
  const anomaly = (357.529 + 0.98560028 * days) * RAD;
  const along = (280.459 + 0.98564736 * days + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * RAD;
  const tilt = 23.439 * RAD;
  const ascension = Math.atan2(Math.cos(tilt) * Math.sin(along), Math.cos(along));
  const declination = Math.asin(Math.sin(tilt) * Math.sin(along));
  const past = (280.4606 + 360.98564737 * days + LON) * RAD - ascension;
  const height = Math.asin(Math.sin(LAT * RAD) * Math.sin(declination) + Math.cos(LAT * RAD) * Math.cos(declination) * Math.cos(past)) / RAD;
  if (height < NIGHT_UNDER) return "night";
  // West of south it's going down.
  if (Math.sin(past) > 0) return height > SUNSET ? "day" : "dusk";
  return height > MORNING_OVER ? "day" : "dawn";
}
