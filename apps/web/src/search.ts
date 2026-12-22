// Finds stations and lines by name. It is also the keyboard's way to them: the
// map's dots can only be clicked.
import { MODE_BITS, type Mode, type Network } from "./api";
import { escapeHtml } from "./format";
import { MODE_ORDER, MODES } from "./palette";
import { PICTOGRAMS } from "./pictograms";

const RESULTS_SHOWN = 7;

export type SearchHit =
  | { kind: "station"; id: number; label: string; sub: string; mode: Mode }
  | { kind: "line"; routes: Set<number>; label: string; sub: string; mode: Mode };

interface Entry {
  hit: SearchHit;
  text: string;
  /** Higher first among equally good matches. */
  weight: number;
}

/** Lower case without accents, so "sodra" finds "Södra". */
const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

export function buildIndex(network: Network): Entry[] {
  const prominent = [...MODE_ORDER].reverse();
  const entries: Entry[] = network.stations.map((s, id) => {
    const modes = prominent.filter((m) => s.modes & MODE_BITS[m]);
    const sub = modes.map((m) => MODES[m].label).join(", ");
    return {
      hit: { kind: "station", id, label: s.name, sub, mode: modes[0] ?? "bus" },
      text: plain(s.name),
      weight: 10 - prominent.indexOf(modes[0] ?? "bus"),
    };
  });
  const lines = new Map<string, Extract<SearchHit, { kind: "line" }>>();
  network.routes.forEach((route, id) => {
    const key = `${route.mode}/${route.name}`;
    const known = lines.get(key);
    if (known) known.routes.add(id);
    else {
      lines.set(key, {
        kind: "line", routes: new Set([id]), label: `Linje ${route.name}`, sub: MODES[route.mode].label, mode: route.mode,
      });
    }
  });
  for (const hit of lines.values()) {
    entries.push({ hit, text: plain(hit.label.slice(6)), weight: 20 - prominent.indexOf(hit.mode) });
  }
  return entries;
}

export function search(index: Entry[], query: string): SearchHit[] {
  const q = plain(query.trim()).replace(/^linje\s+/, "");
  if (!q) return [];
  const score = (text: string) =>
    text === q ? 3 : text.startsWith(q) ? 2 : text.includes(` ${q}`) ? 1 : 0;
  const rank = ({ e, s }: { e: Entry; s: number }) => s * 3 + e.weight;
  return index
    .map((e) => ({ e, s: score(e.text) }))
    .filter(({ s }) => s > 0)
    // An exact name first; otherwise a metro station can outrank a better-matching bus stop.
    .sort((a, b) => Number(b.s === 3) - Number(a.s === 3) || rank(b) - rank(a) || b.e.weight - a.e.weight || a.e.text.localeCompare(b.e.text, "sv"))
    .slice(0, RESULTS_SHOWN)
    .map(({ e }) => e.hit);
}

interface SearchEls {
  toggle: HTMLButtonElement;
  panel: HTMLElement;
  input: HTMLInputElement;
  list: HTMLElement;
  empty: HTMLElement;
}

/** Wires up the search box (a combobox: arrows move, Enter opens, Escape closes). */
export function setupSearch(els: SearchEls, getIndex: () => Entry[], pick: (hit: SearchHit) => void) {
  let hits: SearchHit[] = [];
  let active = 0;

  const render = () => {
    els.list.innerHTML = hits
      .map((hit, i) => `<li role="option" id="hit-${i}" data-hit="${i}" aria-selected="${i === active}">
          ${PICTOGRAMS[hit.mode]}
          <span><b>${escapeHtml(hit.label)}</b><small>${escapeHtml(hit.sub)}</small></span>
        </li>`)
      .join("");
    els.list.hidden = !hits.length;
    els.empty.hidden = hits.length > 0 || !els.input.value.trim();
    els.input.setAttribute("aria-expanded", String(hits.length > 0));
    if (hits.length) els.input.setAttribute("aria-activedescendant", `hit-${active}`);
    else els.input.removeAttribute("aria-activedescendant");
  };
  const setOpen = (open: boolean) => {
    els.panel.hidden = !open;
    els.toggle.setAttribute("aria-expanded", String(open));
    if (open) {
      els.input.select();
      els.input.focus();
    }
  };
  const choose = (i: number) => {
    const hit = hits[i];
    if (!hit) return;
    els.toggle.focus();
    setOpen(false);
    pick(hit);
  };

  els.toggle.addEventListener("click", () => setOpen(els.panel.hidden === true));
  els.input.addEventListener("input", () => {
    hits = search(getIndex(), els.input.value);
    active = 0;
    render();
  });
  els.input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (hits.length) active = (active + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length;
      render();
    } else if (e.key === "Enter") {
      choose(active);
    } else if (e.key === "Escape") {
      // Closes the search only, not the card behind it.
      e.stopPropagation();
      els.toggle.focus();
      setOpen(false);
    }
  });
  els.list.addEventListener("click", (e) => {
    const li = (e.target as Element).closest<HTMLElement>("[data-hit]");
    if (li) choose(Number(li.dataset.hit));
  });
  document.addEventListener("pointerdown", (e) => {
    if (!els.panel.hidden && !(e.target as Element).closest("#search, #search-toggle")) setOpen(false);
  });
  return { open: () => setOpen(true) };
}
