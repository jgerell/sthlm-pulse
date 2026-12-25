// The sidebar opens and closes, and the map makes room for it, the player and the card.
import { playerHidden } from "./controls";
import { els } from "./elements";
import { map, SIDEBAR_STORAGE_KEY, smallScreen } from "./state";

export function sidebarOpen(): boolean {
  return document.documentElement.dataset.sidebar !== "collapsed";
}

export function setSidebarOpen(open: boolean): void {
  document.documentElement.dataset.sidebar = open ? "open" : "collapsed";
  // Small screens always start closed, so only remember the desktop choice.
  if (!smallScreen.matches) {
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, open ? "open" : "collapsed");
    } catch {
      // Storage unavailable; the choice just won't persist.
    }
  }
  renderSidebar();
  padMap(true);
}

export function renderSidebar(): void {
  const open = sidebarOpen();
  const label = open ? "Dölj inställningar och siffror" : "Visa inställningar och siffror";
  els.sidebarToggle.setAttribute("aria-expanded", String(open));
  els.sidebarToggle.setAttribute("aria-label", label);
  els.sidebarToggle.title = label;
  // The drawer covers what's behind it on a small screen, so Tab shouldn't go there.
  const covered = open && smallScreen.matches;
  els.player.inert = covered;
  els.vehicle.inert = covered;
}

/**
 * Pads the map by what the interface covers so its center (and a followed vehicle)
 * sits in the visible part. Animated together with the sidebar, the map glides
 * along as it opens and closes.
 */
export function padMap(animate: boolean): void {
  const padding = coveredPart();
  if (animate) map?.easeTo({ padding, duration: 300 });
  else map?.setPadding(padding);
}

/** As padMap, but with the same view: only what counts as its center moves. */
export function padMapInPlace(): void {
  if (!map) return;
  const padding = coveredPart();
  const { clientWidth, clientHeight } = map.getContainer();
  const center = map.unproject([(padding.left + clientWidth - padding.right) / 2, (padding.top + clientHeight - padding.bottom) / 2]);
  map.jumpTo({ center, padding });
}

function coveredPart() {
  const left = !smallScreen.matches && sidebarOpen() ? document.getElementById("sidebar")!.offsetWidth : 0;
  // On a small screen the player covers the bottom third, and a card much of the top.
  const bottom = smallScreen.matches && !playerHidden() ? els.player.offsetHeight + 40 : 0;
  const card = smallScreen.matches && !els.vehicle.hidden ? els.vehicle.getBoundingClientRect().bottom : 0;
  return { top: Math.min(card, Math.max(0, innerHeight - bottom - MIN_CLEAR_PX)), right: 0, bottom, left };
}

/** Some of the map is always taken as visible, however tall the card is. */
const MIN_CLEAR_PX = 60;
