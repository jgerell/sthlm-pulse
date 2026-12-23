# sthlm pulse

An animated map of Stockholm's public transport. Every metro, commuter train,
tram, bus and ferry in SL's network is a moving dot, from the first departure
of the day to the last, together with the regional trains, ships and road
ferries around them.

**Live:** [http://9.205.248.168](http://9.205.248.168)

Built with TypeScript, Node, MapLibre GL and deck.gl, on open data from
Trafiklab, Trafikverket and AISStream. Deployed with Docker and Caddy.

![Morning rush hour in central Stockholm, played at 90 times real speed](docs/demo.gif)

## Features

- **The whole network, live.** Roughly 35 000 trips a day, drawn along their
  real routes with fading trails. Vehicles stop at every station for a dwell
  time based on SL's GPS data.
- **Regional and long-distance trains.** SJ, Mälartåg, Arlanda Express and
  other trains outside SL, placed by GPS from Trafikverket. They have no
  timetable here, so they appear in live mode only.
- **Ships.** Finland ferries, cruise ships and cargo ships from AIS, in live
  mode only. Smaller boats are left out, so SL's own boats aren't shown twice.
- **Road ferries.** Trafikverket's yellow ferries in the archipelago and on
  Mälaren (Vaxholmsleden, Ljusteröleden, Ekeröleden and more), from their
  timetable.
- **The day in 80 seconds.** Play the whole day from four in the morning, with
  captions from today's timetable: the first metro, the first boat, the peak.
- **Ride along.** Travel just behind any vehicle, over the rooftops, among
  3D models of the real fleet, from the C20 metro trains to the yellow road
  ferries. Drag to look around.
- **Film mode.** The interface steps aside and the camera cuts between vehicles
  and views of the city by itself. Made for a screen in the background.
- **Realtime delays.** Each trip is shifted by how late it is running, and
  canceled trips disappear.
- **Time travel.** Scrub to any time of day, pause, or play at 10×, 60× or
  300× speed. The activity curve behind the slider shows the rush hours.
- **Vehicles and stations.** Click a vehicle to see its line, next stops and
  delay, and follow it across the map. Click a station to see its next
  departures and how many vehicles pass it today, hour by hour.
- **Search and sharing.** Find a station or line by name. The view, time and
  station are kept in the address, so any moment can be shared as a link.
- **Disruptions.** Stations with active disruptions get a warning icon.
- **Today in figures.** Trips, distance driven, peak time, the busiest
  station and line, and how much of the traffic is on time right now. Click a
  figure to go to it on the map.
- **Keyboard and screen readers.** Everything but picking a single dot works
  without a mouse, and the interface respects reduced motion.
- **Themes.** Dark, light and neon, or follow the system setting.

![The map in the morning rush, with the day's figures and the time controls](docs/screenshot.png)

## How it works

Positions come from the **static timetable**, not from GPS. A trip's stop
times are spread along its route shape, so vehicles glide smoothly between
stops instead of jumping between GPS fixes. Realtime data then only adds a
delay per trip. This also covers the metro and trams, which have no GPS feed.

The server downloads SL's GTFS data once a day, builds the day's network and
serves it to the browser in compact form. The browser loads trips an hour at a
time and animates them with deck.gl on a MapLibre map.

Traffic outside SL comes from other sources:

- **Regional trains and ships** are placed by GPS (Trafikverket's train
  positions and AIS). Positions arrive every few seconds to minutes, so the map
  draws them 30 seconds behind real time and moves them between real fixes on
  curves that follow each fix's bearing. They have no timetable here, so they
  only show in live mode.
- **Road ferries** run to Trafikverket's timetable. Trafikverket publishes the
  departures but not where the routes go, so the routes come from
  OpenStreetMap.

```
apps/
  server/   Node + TypeScript: GTFS download, network builder, realtime feeds,
            train and ship positions, road ferries, HTTP API
  web/      Vite + TypeScript: the map, MapLibre + deck.gl
```

## Running locally

You need Node 22 or later and a free API key from
[Trafiklab](https://www.trafiklab.se) for **GTFS Regional Static**. A key for
**GTFS Regional Realtime** is optional; without it the map runs on the
timetable alone. So is a key for
[Trafikverket's open API](https://data.trafikverket.se), which adds regional
and long-distance trains and road ferries, and a key from
[AISStream](https://aisstream.io) adds ships.

```bash
cp .env.example .env    # add your Trafiklab keys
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
ferry routes and railway lines from OpenStreetMap; ship positions from
[AISStream](https://aisstream.io).
Map tiles © [CARTO](https://carto.com/attributions), map data ©
[OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.
