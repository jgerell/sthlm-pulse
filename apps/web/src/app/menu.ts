// The rows of the sidebar: kinds of vehicles, map options and themes.
import type { Mode } from "../api";
import { escapeHtml } from "../format";
import { color, type ColorKey, MODE_ORDER, MODES } from "../palette";
import { PICTOGRAMS, REGIONAL_PICTOGRAM, ROAD_FERRY_PICTOGRAM, SHIP_PICTOGRAM } from "../pictograms";
import { loadRailLines, refreshLive, refreshVisibleTrips } from "./data";
import { els } from "./elements";
import { selectTrip } from "./selection";
import { GROUND_STORAGE_KEY, saveFlag, saveLineModes, saveOtherLines, state, STATIONS_STORAGE_KEY, WARNINGS_STORAGE_KEY } from "./state";
import { openKind } from "./tour";

export const countEls = new Map<Mode, HTMLElement>();
/** Line-color stripes in the mode tiles, repainted when the theme changes. */
const swatchEls: [Mode, HTMLElement][] = [];

// Toggle icons drawn like the map itself: a vehicle is a dot with its trail
// fading behind it, a line is a route with stop rings, metro-map style.
const VEHICLE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true">
  <path d="M2.5 12h3.5" opacity="0.3" />
  <path d="M8.5 12h3" opacity="0.65" />
  <circle cx="17" cy="12" r="4" fill="currentColor" stroke="none" />
</svg>`;
const LINE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true">
  <path d="M2.5 19 6.6 14.9M10.6 13h2.8M17.4 11.1 21.5 7" />
  <circle cx="8.3" cy="13" r="2.4" />
  <circle cx="15.7" cy="13" r="2.4" />
</svg>`;

/** Mode rows in the sidebar, tinted with their mode's color when the theme changes. */
export const modeRows = new Map<Mode, HTMLElement>();

const STATION_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true">
  <circle cx="12" cy="12" r="5" />
</svg>`;

const WARNING_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true">
  <path d="M12 4 21 19.5H3Z" stroke-linejoin="round" />
  <path d="M12 10v4" />
</svg>`;

const GROUND_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 18 6-10 4 6 2.5-3.5L21 18Z" /></svg>`;

interface MapOption {
  label: string;
  hint: string;
  /** Small marker before the label, as drawn on the map. */
  marker: string;
  icon: string;
  get(): boolean;
  set(on: boolean): void;
}

const MAP_OPTIONS: MapOption[] = [
  {
    label: "Hållplatser",
    hint: "Syns när du zoomar in",
    marker: `<span class="mode__icon" aria-hidden="true"></span>`,
    icon: STATION_ICON,
    get: () => state.showStations,
    set(on) {
      state.showStations = on;
      saveFlag(STATIONS_STORAGE_KEY, on);
      // A hidden station can't stay selected.
      if (!on && state.station) void selectTrip(null);
    },
  },
  {
    label: "Varningar",
    hint: "Akuta syns alltid, övriga när du zoomar in",
    marker: `<span class="mode__icon mode__icon--warning" aria-hidden="true"></span>`,
    icon: WARNING_ICON,
    get: () => state.showWarnings,
    set(on) {
      state.showWarnings = on;
      saveFlag(WARNINGS_STORAGE_KEY, on);
    },
  },
  {
    label: "Terräng",
    hint: "Höjder och backar",
    marker: `<span class="mode__icon mode__icon--ground" aria-hidden="true"></span>`,
    icon: GROUND_ICON,
    get: () => state.showGround,
    set(on) {
      state.showGround = on;
      saveFlag(GROUND_STORAGE_KEY, on);
    },
  },
];

/** Toggles for things on the map other than vehicles and lines. */
export function buildMapOptions(): void {
  for (const option of MAP_OPTIONS) {
    const li = document.createElement("li");
    li.className = "mode mode--option";
    li.innerHTML = `
      ${option.marker}
      <span class="mode__text">
        <span class="mode__label">${option.label}</span>
        <span class="mode__count">${option.hint}</span>
      </span>
      <button type="button" class="chip" title="${option.label}" aria-label="Visa ${option.label.toLowerCase()}">${option.icon}</button>`;
    const button = li.querySelector("button")!;
    const render = () => {
      button.setAttribute("aria-pressed", String(option.get()));
      li.classList.toggle("is-off", !option.get());
    };
    button.addEventListener("click", () => {
      option.set(!option.get());
      render();
    });
    render();
    els.mapOptions.append(li);
  }
}

/** One row per mode, with toggles for its vehicles and its route lines. */
/** One of each kind. */
export const KINDS: Record<Mode | OtherRow["kind"], string> = {
  bus: "en buss",
  metro: "ett tunnelbanetåg",
  tram: "en spårvagn",
  rail: "ett pendeltåg",
  ferry: "en båt",
  regional: "ett tåg",
  roadFerry: "en vägfärja",
  ship: "ett fartyg",
};

export function buildModeList(): void {
  for (const mode of [...MODE_ORDER].reverse()) {
    const { label } = MODES[mode];
    const li = document.createElement("li");
    li.className = "mode";
    // The mode's pictogram over a stripe of its line colors.
    li.innerHTML = `
      <button type="button" class="mode__open" title="Visa ${KINDS[mode]}">
        <span class="mode__tile">${PICTOGRAMS[mode]}<span class="mode__swatches"></span></span>
        <span class="mode__text">
          <span class="mode__label">${label}</span>
          <span class="mode__count"><b>0</b> i trafik</span>
        </span>
      </button>
      <button type="button" class="chip" title="Fordon" aria-label="Visa fordon: ${label}">${VEHICLE_ICON}</button>
      <button type="button" class="chip" title="Linjer" aria-label="Visa linjer: ${label}">${LINE_ICON}</button>`;
    const [vehicles, lines] = li.querySelectorAll<HTMLButtonElement>(".chip");
    li.querySelector(".mode__open")!.addEventListener("click", () => void openKind(mode));

    const render = () => {
      vehicles!.setAttribute("aria-pressed", String(state.enabled.has(mode)));
      lines!.setAttribute("aria-pressed", String(state.lineModes.has(mode)));
      li.classList.toggle("is-off", !state.enabled.has(mode));
    };
    vehicles!.addEventListener("click", () => {
      if (!state.enabled.delete(mode)) state.enabled.add(mode);
      refreshVisibleTrips();
      render();
    });
    lines!.addEventListener("click", () => {
      if (!state.lineModes.delete(mode)) state.lineModes.add(mode);
      saveLineModes();
      render();
    });
    render();

    countEls.set(mode, li.querySelector(".mode__count b")!);
    swatchEls.push([mode, li.querySelector(".mode__swatches")!]);
    modeRows.set(mode, li);
    els.modes.append(li);
  }
  for (const row of OTHER_ROWS) els.otherModes.append(buildOtherRow(row));
}

/** A row under "Övrig trafik", with toggles for its vehicles and its route lines. */
export interface OtherRow {
  kind: "regional" | "roadFerry" | "ship";
  label: string;
  pictogram: string;
  colorKey: ColorKey;
  get(): boolean;
  set(on: boolean): void;
  /** Whether its route lines are drawn; ships have none. */
  lines?: { get(): boolean; set(on: boolean): void };
  /** Filled in by buildOtherRow. */
  row?: HTMLElement;
  count?: HTMLElement;
}

export const OTHER_ROWS: OtherRow[] = [
  {
    kind: "regional",
    label: "Regional- & fjärrtåg",
    pictogram: REGIONAL_PICTOGRAM,
    colorKey: "regional",
    get: () => state.showRegional,
    set(on) {
      state.showRegional = on;
      if (!on && state.liveSelected?.startsWith("train:")) void selectTrip(null);
      void refreshLive();
    },
    lines: {
      get: () => state.otherLines.regional,
      set(on) {
        state.otherLines.regional = on;
        if (on) void loadRailLines();
      },
    },
  },
  {
    kind: "roadFerry",
    label: "Vägfärjor",
    pictogram: ROAD_FERRY_PICTOGRAM,
    colorKey: "roadFerry",
    get: () => state.showFerries,
    set(on) {
      state.showFerries = on;
      if (!on && state.ferrySelected !== null) void selectTrip(null);
    },
    lines: {
      get: () => state.otherLines.ferries,
      set(on) {
        state.otherLines.ferries = on;
      },
    },
  },
  {
    kind: "ship",
    label: "Fartyg",
    pictogram: SHIP_PICTOGRAM,
    colorKey: "ship",
    get: () => state.showShips,
    set(on) {
      state.showShips = on;
      if (!on && state.liveSelected?.startsWith("ship:")) void selectTrip(null);
      void refreshLive();
    },
  },
];
export const [REGIONAL_ROW, FERRY_ROW, SHIP_ROW] = OTHER_ROWS as [OtherRow, OtherRow, OtherRow];

function buildOtherRow(spec: OtherRow): HTMLElement {
  const li = document.createElement("li");
  li.className = "mode";
  li.innerHTML = `
    <button type="button" class="mode__open" title="Visa ${KINDS[spec.kind]}">
      <span class="mode__tile">${spec.pictogram}<span class="mode__swatches"><i></i></span></span>
      <span class="mode__text">
        <span class="mode__label">${escapeHtml(spec.label)}</span>
        <span class="mode__count"></span>
      </span>
    </button>
    <button type="button" class="chip" title="Fordon" aria-label="Visa fordon: ${escapeHtml(spec.label)}">${VEHICLE_ICON}</button>
    ${spec.lines ? `<button type="button" class="chip" title="Linjer" aria-label="Visa linjer: ${escapeHtml(spec.label)}">${LINE_ICON}</button>` : ""}`;
  const [vehicles, lines] = li.querySelectorAll<HTMLButtonElement>(".chip");
  li.querySelector(".mode__open")!.addEventListener("click", () => void openKind(spec.kind));
  const render = () => {
    vehicles!.setAttribute("aria-pressed", String(spec.get()));
    if (spec.lines) lines!.setAttribute("aria-pressed", String(spec.lines.get()));
    li.classList.toggle("is-off", !spec.get());
  };
  vehicles!.addEventListener("click", () => {
    spec.set(!spec.get());
    render();
  });
  lines?.addEventListener("click", () => {
    spec.lines!.set(!spec.lines!.get());
    saveOtherLines();
    render();
  });
  render();
  spec.row = li;
  spec.count = li.querySelector(".mode__count")!;
  return li;
}

export function paintSwatches(): void {
  for (const [mode, el] of swatchEls) {
    el.innerHTML = MODES[mode].swatches
      .map((key) => `<i style="--c: rgb(${color(state.theme, key).join(",")})"></i>`)
      .join("");
  }
  for (const [mode, row] of modeRows) {
    row.style.setProperty("--c", `rgb(${color(state.theme, MODES[mode].swatches[0]!).join(",")})`);
  }
  for (const { row, colorKey: key } of OTHER_ROWS) {
    row?.style.setProperty("--c", `rgb(${color(state.theme, key).join(",")})`);
  }
}
