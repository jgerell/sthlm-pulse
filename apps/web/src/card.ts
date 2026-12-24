// Parts shared by the info cards.
import { escapeHtml } from "./format";

export const CLOSE_BUTTON = `<button class="icon-button vehicle__close" type="button" aria-label="Stäng">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
  </button>`;

/** The card's top: an icon or badge, the title (which takes focus when it opens) and what it is. */
export function cardHeader(icon: string, title: string, sub: string): string {
  return `<header class="vehicle__header">
      ${icon}
      <div>
        <h2 class="vehicle__dest" id="card-title" tabindex="-1">${escapeHtml(title)}</h2>
        <div class="vehicle__mode">${sub}</div>
      </div>
      ${CLOSE_BUTTON}
    </header>`;
}

/** What you can do with a vehicle: keep it centered, or ride along. */
export function followButton(following: boolean, noun = "fordonet"): string {
  return `<div class="vehicle__actions"><button class="vehicle__follow${following ? " is-active" : ""}" type="button" aria-pressed="${following}">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
      </svg>
      ${following ? "Följer" : "Följ"} ${noun}
    </button>
    <button class="vehicle__follow vehicle__ride" type="button">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 15.5 7.5 8h9l4.5 7.5M3 15.5h18M12 8v7.5M6 19h12" /></svg>
      Åk med
    </button></div>`;
}

/** Shown when a card's details couldn't be fetched. */
export const CARD_ERROR = `<div class="card-error">
    <p>Det gick inte att hämta uppgifterna. Kontrollera din uppkoppling.</p>
    <button class="vehicle__follow card-error__retry" type="button">Försök igen</button>
  </div>`;

const REPO = "https://github.com/jgerell/sthlm-pulse";
const ABOUT_ICON = `<span class="about__mark" aria-hidden="true"></span>`;

/** What the site is, how it works and who made it. */
export const ABOUT_HTML = `${cardHeader(ABOUT_ICON, "Om sthlm pulse", "Vad du ser och hur det fungerar")}
  <div class="about">
    <p>Varje prick är ett fordon: tunnelbana, pendeltåg, spårvagn, buss och båt, omkring 35&nbsp;000 turer
      en vanlig vardag. Runt dem går regionaltåg, vägfärjor och stora fartyg.</p>
    <p>SL:s fordon följer tidtabellen längs sina riktiga sträckor och flyttas efter hur sena de är just nu.
      Därför glider de mjukt i stället för att hoppa mellan GPS-punkter. Regionaltåg och fartyg visas där
      de senast rapporterade att de var.</p>
    <p>Välj ett fordon och sedan Åk med för att resa strax bakom det. Då är prickarna 3D-modeller efter
      foton av de riktiga tågen, bussarna och båtarna.</p>
    <h3 class="station__heading about__keyboard">Kortkommandon</h3>
    <dl class="about__keys about__keyboard">
      <div><dt><kbd>mellanslag</kbd></dt><dd>pausa och spela</dd></div>
      <div><dt><kbd>1</kbd>–<kbd>4</kbd></dt><dd>hastighet</dd></div>
      <div><dt><kbd>D</kbd></dt><dd>spela upp dygnet</dd></div>
      <div><dt><kbd>F</kbd></dt><dd>filmläge</dd></div>
      <div><dt><kbd>L</kbd></dt><dd>tillbaka till live</dd></div>
      <div><dt><kbd>/</kbd></dt><dd>sök</dd></div>
      <div><dt><kbd>Esc</kbd></dt><dd>stäng kortet</dd></div>
    </dl>
    <h3 class="station__heading">Data</h3>
    <p>Trafiklab (SL), Trafikverket, AISStream och OpenStreetMap. Kartbilden kommer från Mapbox, höjderna från Lantmäteriet, husens byggår och färger från Riksantikvarieämbetet och stationernas djup från Wikipedia.</p>
    <p class="about__by">Byggd av Jakob Gerell. <a href="${REPO}" target="_blank" rel="noopener">Koden finns på GitHub</a>.</p>
  </div>`;
