// Buttons, keys and the player.
import { Map as MapboxMap } from "mapbox-gl/esm";
import type { StatTarget } from "../info";
import { THEME_LABELS, THEME_ORDER } from "../palette";
import { setupSearch } from "../search";
import { openAbout, updateVehicleCard } from "./card";
import { endReplay, goLive, jumpTo, leaveLive, startReplay } from "./clock";
import { els } from "./elements";
import { film, showFilmControls, startFilm, stopFilm } from "./film";
import { startFollowing, stopFollowing } from "./follow";
import { changeLight } from "./light";
import { dismissHint, hideLate, setNote } from "./notes";
import { ride, setupRideLook, startRide, stopRide } from "./ride";
import { loadSelected, openHit, openStat, searchIndex, selectTrip } from "./selection";
import { padMap, renderSidebar, setSidebarOpen, sidebarOpen } from "./sidebar";
import { PLAYER_STORAGE_KEY, saveTheme, smallScreen, START_VIEW, state } from "./state";
import { step } from "./tour";

const PAUSE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /></svg>`;
const PLAY_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.6-6.8a.8.8 0 0 0 0-1.4L9.2 4.5a.8.8 0 0 0-1.2.7Z" /></svg>`;

export function setupControls(getMap: () => MapboxMap | null): void {
  els.loadingRetry.addEventListener("click", () => location.reload());
  for (const button of els.speedButtons) {
    button.addEventListener("click", () => setSpeed(Number(button.dataset.speed)));
  }

  els.badge.addEventListener("click", goLiveAgain);
  els.playToggle.addEventListener("click", togglePause);
  els.replay.addEventListener("click", toggleReplay);
  els.filmOpen.addEventListener("click", startFilm);
  els.filmExit.addEventListener("click", () => {
    stopFilm();
    stopRide();
  });
  setupRideLook();
  document.getElementById("film-full")!.addEventListener("click", () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen?.().catch(() => {});
  });
  // Clicking or zooming the picture means you want the map back.
  els.film.addEventListener("click", (e) => {
    if (!(e.target as Element).closest("button")) stopFilm();
  });
  els.film.addEventListener("wheel", (e) => {
    if (ride) ride.camera.zoom(Math.exp(e.deltaY * 0.0015));
    else stopFilm();
  }, { passive: true });
  els.film.addEventListener("pointermove", showFilmControls);
  els.noteClose.addEventListener("click", () => {
    if (state.showLate) hideLate();
    else dismissHint();
  });
  els.playerHide.addEventListener("click", () => {
    setPlayerHidden(true);
    els.playerShow.focus();
  });
  els.playerShow.addEventListener("click", () => {
    setPlayerHidden(false);
    els.playerHide.focus();
  });
  setPlayerHidden(playerHidden());
  els.resetView.addEventListener("click", () => {
    stopFollowing();
    getMap()?.easeTo({ ...START_VIEW, duration: 900 });
  });
  document.getElementById("about-open")!.addEventListener("click", () => {
    if (state.about) void selectTrip(null);
    else openAbout();
  });
  const { open: openSearch } = setupSearch(
    {
      toggle: document.getElementById("search-toggle") as HTMLButtonElement,
      panel: document.getElementById("search")!,
      input: document.getElementById("search-input") as HTMLInputElement,
      list: document.getElementById("search-list")!,
      empty: document.getElementById("search-empty")!,
    },
    () => searchIndex,
    openHit,
  );
  els.stats.addEventListener("click", (e) => {
    const target = (e.target as Element).closest<HTMLElement>("[data-target]");
    if (target) void openStat(target.dataset.target as StatTarget);
  });

  window.addEventListener("keydown", (e) => {
    const target = e.target as Element;
    if (e.ctrlKey || e.metaKey || e.altKey || target.closest('input[type="search"]')) return;
    if (ride) {
      if (e.key === "Escape") stopRide();
      else if (e.key === " " && !target.closest("button")) {
        e.preventDefault();
        togglePause();
      } else if (e.key === "ArrowLeft") ride.camera.turn(-0.25);
      else if (e.key === "ArrowRight") ride.camera.turn(0.25);
      showFilmControls();
      return;
    }
    if (film?.running) {
      if (e.key === "Escape" || e.key === "f") stopFilm();
      else showFilmControls();
      return;
    }
    if (e.key === "Escape") {
      if (sidebarOpen() && smallScreen.matches) setSidebarOpen(false);
      else if (els.vehicle.hidden && state.showLate) hideLate();
      else void selectTrip(null);
    } else if (e.key === " ") {
      // Space would press a focused button.
      if (target.closest("button, a")) return;
      e.preventDefault();
      togglePause();
    } else if (e.key === "/") {
      e.preventDefault();
      openSearch();
    } else if (e.key === "l") {
      goLiveAgain();
    } else if (e.key === "d") {
      toggleReplay();
    } else if (e.key === "f") {
      startFilm();
    } else if (/^[1-4]$/.test(e.key)) {
      setSpeed(Number(els.speedButtons[Number(e.key) - 1]!.dataset.speed));
    }
  });

  renderSidebar();
  els.sidebarToggle.addEventListener("click", () => setSidebarOpen(!sidebarOpen()));
  // On a small screen the sidebar is a drawer over the map: start closed, and
  // close when the map behind it is touched.
  document.getElementById("map")!.addEventListener("pointerdown", () => {
    if (smallScreen.matches && sidebarOpen()) setSidebarOpen(false);
  });
  smallScreen.addEventListener("change", () => {
    if (smallScreen.matches) setSidebarOpen(false);
    else {
      renderSidebar();
      padMap(false);
    }
  });

  els.vehicle.addEventListener("click", (e) => {
    const target = e.target as Element;
    if (target.closest(".vehicle__close")) return void selectTrip(null);
    const arrow = target.closest<HTMLElement>("[data-step]");
    if (arrow) {
      step(Number(arrow.dataset.step) as 1 | -1);
      // Opening the card moved it to the title.
      return arrow.focus({ preventScroll: true });
    }
    if (target.closest(".card-error__retry")) return void loadSelected();
    if (target.closest(".card-alerts__toggle")) {
      state.alertsOpen = !state.alertsOpen;
      updateVehicleCard();
    }
    const more = target.closest<HTMLElement>(".card-alert__more");
    if (more) {
      const header = more.dataset.alert!;
      if (!state.expandedAlerts.delete(header)) state.expandedAlerts.add(header);
      updateVehicleCard();
    }
    const departure = target.closest<HTMLElement>("button.departure");
    if (departure) void selectTrip(Number(departure.dataset.trip));
    if (target.closest(".vehicle__ride")) return startRide();
    if (target.closest(".vehicle__follow")) {
      if (state.following) stopFollowing();
      else startFollowing();
    }
  });

  for (const choice of THEME_ORDER) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.themeOption = choice;
    button.textContent = THEME_LABELS[choice];
    button.addEventListener("click", () => {
      state.themeChoice = choice;
      saveTheme(choice);
      changeLight(getMap());
    });
    els.themeButtons.push(button);
    els.themeOptions.append(button);
  }

  // Scrubbing reloads trips for the new time; ensureTrips() keeps up while dragging.
  els.slider.addEventListener("input", () => jumpTo(Number(els.slider.value)));
  els.slider.addEventListener("pointerdown", () => (state.scrubbing = true));
  window.addEventListener("pointerup", () => (state.scrubbing = false));
}

export function playerHidden(): boolean {
  return document.documentElement.dataset.player === "hidden";
}

/** Slides the time strip away, leaving a small chip with the time to bring it back. */
function setPlayerHidden(hidden: boolean): void {
  if (hidden) document.documentElement.dataset.player = "hidden";
  else delete document.documentElement.dataset.player;
  els.playerHide.setAttribute("aria-expanded", String(!hidden));
  els.playerShow.setAttribute("aria-expanded", String(!hidden));
  padMap(true);
  try {
    if (hidden) localStorage.setItem(PLAYER_STORAGE_KEY, "hidden");
    else localStorage.removeItem(PLAYER_STORAGE_KEY);
  } catch {
    // Storage unavailable; the choice just won't persist.
  }
}

export function setSpeed(speed: number): void {
  if (speed !== 1) leaveLive();
  endReplay();
  state.speed = speed;
  state.paused = false;
  updateControls();
}

export function goLiveAgain(): void {
  if (state.live) return;
  setNote(null);
  goLive();
}

function toggleReplay(): void {
  if (!state.replay) return startReplay();
  goLiveAgain();
}

export function togglePause(): void {
  // Pausing leaves live mode: the clock stops at the moment shown.
  leaveLive();
  state.paused = !state.paused;
  updateControls();
}

export function updateControls(): void {
  for (const b of els.speedButtons) {
    const active = Number(b.dataset.speed) === state.speed;
    b.classList.toggle("is-active", active);
    b.setAttribute("aria-pressed", String(active));
  }
  els.replayLabel.textContent = state.replay ? "Avbryt uppspelningen" : "Spela upp dygnet";
  els.replay.classList.toggle("is-active", state.replay !== null);
  els.playToggle.innerHTML = state.paused ? PLAY_ICON : PAUSE_ICON;
  els.playToggle.setAttribute("aria-label", state.paused ? "Spela" : "Pausa");
  els.playToggle.title = `${state.paused ? "Spela" : "Pausa"} (mellanslag)`;
  els.playToggle.classList.toggle("is-paused", state.paused);
  els.badge.disabled = state.live;
  els.badge.classList.toggle("is-paused", !state.live);
  els.badgeLabel.textContent = state.live ? "Live" : "Tillbaka till live";
}
