# sthlm pulse

An animated map of Stockholm's public transport. Every metro, commuter train,
tram, bus and ferry is a moving dot, from the first departure of the day to the
last, together with the regional trains, ships and road ferries around them.

**[Open the live map → http://9.205.248.168](http://9.205.248.168)**
(the interface is in Swedish)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/hero-dark.webp">
  <img src="docs/hero-light.webp" alt="Metro trains, buses and boats moving between the houses around Gamla stan and Slussen, played at 20 times real speed" width="100%">
</picture>

Built with TypeScript, Node, Mapbox GL and deck.gl, on open data from
Trafiklab, Trafikverket and AISStream. Runs in Docker behind Caddy.

## What you can do

### Watch the whole city move

About 35 000 trips on a normal weekday, drawn along their real routes and
shifted by how late each one is running. Watch it live, scrub to any time of
day, or play the whole day from four in the morning in 80 seconds. The menu
shows the day in figures, and each figure takes you to its place on the map.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/map-dark.webp">
  <img src="docs/map-light.webp" alt="The live map with the day in figures, switches for each kind of traffic, and the time controls" width="100%">
</picture>

### Ride along

Pick a vehicle and travel just behind it, over the rooftops, among 3D models
of the real fleet: metro trains, trams, red and blue buses, archipelago boats,
even the Finland ferries. The models are built in code from reference photos.
Houses standing on the track are left out along the way.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/ride-dark.webp">
  <img src="docs/ride-light.webp" alt="Riding behind a green line metro train through Gamla stan, towards the bridge to Slussen" width="100%">
</picture>

### Look closer

Zoom in and the dots turn into the same 3D models, driving among the houses.
Click a vehicle for its next stops and delay. Click a station for its next
departures, disruptions and traffic hour by hour.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/station-dark.webp">
  <img src="docs/station-light.webp" alt="The station card for Slussen, with disruptions, next departures and vehicles per hour" width="100%">
</picture>

### And more

- **Film mode** hides the interface and lets the camera cut between vehicles
  and views of the city by itself.
- **Search** finds any station or line. The view, time and station are kept in
  the address, so any moment can be shared as a link.
- **Terrain:** the ground rises in 3D as you zoom in, with the city's hills and
  cliffs, the traffic and houses follow it, and bridges stand over the water.
- **Tunnels:** ride a metro or commuter train and you follow it underground, at
  the depth its tracks really have, through rock tunnels and stations.
- **Stops and stations:** the metro's outdoor stations have their platforms and
  roofs, with Gamla stan and its bridge modeled on the real one, and there's a
  pole at every bus stop.
- **Themes:** light, dark, or following the day: dawn, daylight, dusk and night come
  when the sun says so in Stockholm at the time the map shows.
- **Accessibility:** everything but picking a single dot works from the
  keyboard, and the interface respects reduced motion.

## How it works

```mermaid
flowchart LR
  T["Trafiklab<br>timetable, delays, disruptions"] --> S
  V["Trafikverket<br>train positions, road ferries"] --> S
  A["AISStream<br>ship positions"] --> S
  S["Node server<br>builds the day's network, caches the feeds"] -->|HTTP API| W["Browser<br>Mapbox + deck.gl"]
```

**SL's vehicles follow the timetable, not GPS.** A trip's stop times are spread
along its route, so vehicles glide between stops instead of jumping between GPS
fixes, and wait at each station for a typical dwell time. Realtime data then
adds a delay per trip. This also covers the metro and trams, which have no GPS
feed.

**Regional trains and ships are placed by GPS.** Their positions arrive every
few seconds to minutes, so the map draws them 30 seconds behind real time and
moves them between real fixes on curves that follow each fix's bearing. They
have no timetable here, so they only show in live mode.

**Road ferries run to Trafikverket's timetable.** Trafikverket publishes the
departures but not where the routes go, so the routes come from OpenStreetMap.
Buses that cross by ferry are paired with a departure: they wait at the quay,
drive aboard and ride along on the deck.

**The server does the heavy lifting.** It downloads SL's timetable once a day,
builds the day's network and serves it in compact form. The browser loads trips
an hour at a time and animates them. Only the server talks to the traffic data
sources, so their API keys never reach the browser.

```
apps/
  server/   Node + TypeScript: timetable download, network builder, realtime
            feeds, train and ship positions, road ferries, HTTP API
  web/      Vite + TypeScript: the map, the 3D models and the interface
```

## Running locally

You need Node 22 or later, a free API key from
[Trafiklab](https://www.trafiklab.se) for **GTFS Regional Static** and a public
access token from [Mapbox](https://console.mapbox.com) for the map. A key for
**GTFS Regional Realtime** is optional; without it the map runs on the
timetable alone. So is a key for
[Trafikverket's open API](https://data.trafikverket.se), which adds regional
and long-distance trains and road ferries, and a key from
[AISStream](https://aisstream.io) adds ships.

```bash
cp .env.example .env    # add your keys
npm install
npm run dev
```

Open http://localhost:5173. The first start downloads SL's timetable (about
50 MB) and builds the day's network, which takes a minute or so. After that the
data is cached in `data/`.

Other commands:

| Command | What it does |
|---|---|
| `npm run typecheck` | Type checks both apps |
| `npm run build` | Builds the web app into `apps/web/dist` |
| `npm start` | Runs the server, which serves the API and the built site |

## Deploying

The repository includes a Docker setup with [Caddy](https://caddyserver.com)
in front for HTTPS:

```bash
cp .env.example .env    # add your keys, and SITE_ADDRESS once you have a domain
docker compose up -d --build
```

With `SITE_ADDRESS` empty, the site is served over plain HTTP on port 80.
Downloaded data lives in a Docker volume, so it survives restarts and updates.
The server needs about 500 MB of memory.

## API quotas

Trafiklab's free Bronze level allows 50 static downloads a month and about
1 000 realtime requests a day. The server downloads the timetable at most
once a day and only polls the realtime feeds while someone has the site open:
delays at most every 2 minutes and disruptions at most every 15 minutes.
Browsers never talk to Trafiklab directly.

## Data

Timetable and realtime data from SL via [Trafiklab](https://www.trafiklab.se).
Train positions and ferry departures from [Trafikverket](https://data.trafikverket.se);
streets, shorelines, ferry routes and the tracks of trains, metro and trams from OpenStreetMap; ship positions from
[AISStream](https://aisstream.io).
Elevation: Lantmäteriet (CC0) by way of [Mapterhorn](https://mapterhorn.com).
Building years, colors and roofs: [Bebyggelseregistret](https://www.raa.se), Riksantikvarieämbetet (CC0).
Depths of the metro stations: [Swedish Wikipedia](https://sv.wikipedia.org) (CC BY-SA).
Map © [Mapbox](https://www.mapbox.com/about/maps), map data ©
[OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.
