"""Makes the metro's real tracks and stations from OpenStreetMap.

    python3 scripts/metro.py routes.json stations.json roofs.json

The files are Overpass answers (out tags geom), all of them within the region:

    routes.json      relation[route=subway], and the ways in them
    stations.json    node[station=subway], and nwr[railway=platform]
    roofs.json       way[building~"roof|train_station|transportation"] around the stations

It writes apps/server/src/schedule/metro.json, the track of every line in both
directions with where the trains stop, and apps/web/src/data/metro-stations.json,
the stations in the open as cross-sections of tracks and platforms. At Gamla stan it also gives the tracks their heights: it puts them in
the bridges and takes them out of the tunnels (apps/web/src/data/).
"""
import bisect
import functools
import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
KX, KY = 56_800, 111_320
# Trains are drawn 1.4 times their size: their half width, and what they need between tracks.
HALF_TRAIN = 2.05
BETWEEN_TRACKS = 4.7
STEP = 5
# The drawn trains are 195 m long.
HALF_LENGTH = 105
REACH = 180
# Their platforms are missing on the map, or only partly there.
UNMAPPED = {"Masmo", "Rågsved"}
# The open stretch at Gamla stan, in meters from the middle of its platforms toward
# Slussen, with the height of the rails above the sea. The mouths are at both ends.
OPEN = [(-140, 1.6), (-105, 2.4), (105, 2.4), (250, 6.2), (350, 7.1)]
NORTH_MOUTH = -140
UNDER_NORRSTROM = -11
AT_SLUSSEN = 8
TO_SLUSSEN = 170
# Tunnels start this far in from the mouths, as they're wider than their tracks.
INSIDE = 28

routes_file, stations_file, roofs_file = (json.load(open(p))["elements"] for p in sys.argv[1:4])


def points(way):
    return [(p["lon"], p["lat"]) for p in way["geometry"]]


def meters(a, b):
    return (b[0] - a[0]) * KX, (b[1] - a[1]) * KY


def lengths(line):
    out = [0.0]
    for a, b in zip(line, line[1:]):
        out.append(out[-1] + math.hypot(*meters(a, b)))
    return out


class Line:
    def __init__(self, line):
        self.points = line
        self.s = lengths(line)
        self.length = self.s[-1]

    def at(self, d):
        """The point at a distance; past the ends it goes straight on."""
        i = max(1, min(len(self.points) - 1, bisect.bisect_left(self.s, d)))
        a, b = self.points[i - 1], self.points[i]
        f = (d - self.s[i - 1]) / ((self.s[i] - self.s[i - 1]) or 1)
        return a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f

    def heading(self, d, reach=8):
        x, y = meters(self.at(d - reach), self.at(d + reach))
        length = math.hypot(x, y) or 1
        return x / length, y / length

    def project(self, p):
        """How far away a point is, and where along the line."""
        best = (math.inf, 0)
        for i in range(1, len(self.points)):
            a = self.points[i - 1]
            (dx, dy), (px, py) = meters(a, self.points[i]), meters(a, p)
            if abs(px) + abs(py) > 3000:
                continue
            square = dx * dx + dy * dy or 1
            f = max(0, min(1, (px * dx + py * dy) / square))
            best = min(best, (math.hypot(px - dx * f, py - dy * f), self.s[i - 1] + f * math.sqrt(square)))
        return best

    def crossings(self, d, other, most):
        """How far to the right another line or outline crosses the one square to this."""
        p, (east, north) = self.at(d), self.heading(d)
        q = [meters(p, o) for o in other]
        q = [(x * east + y * north, x * north - y * east) for x, y in q]
        found = [u + (v - u) * -a / (b - a) for (a, u), (b, v) in zip(q, q[1:]) if (a <= 0 < b) or (b <= 0 < a)]
        return sorted(o for o in found if abs(o) < most)

    def aside(self, d, right):
        (lon, lat), (east, north) = self.at(d), self.heading(d)
        return lon + north * right / KX, lat - east * right / KY


class Near:
    """Lines by where they are, to skip those far away."""

    def __init__(self, lines):
        self.lines = [(line, min(x for x, _ in line), max(x for x, _ in line), min(y for _, y in line), max(y for _, y in line)) for line in lines]

    def around(self, p, most=60):
        dx, dy = most / KX, most / KY
        return [line for line, x0, x1, y0, y1 in self.lines if x0 - dx < p[0] < x1 + dx and y0 - dy < p[1] < y1 + dy]


ways = {e["id"]: e for e in routes_file if e["type"] == "way"}


def chain(relation):
    """A route's ways end to end, in the direction it runs."""
    parts = [points(ways[m["ref"]]) for m in relation["members"] if m["type"] == "way" and m["ref"] in ways and "platform" not in m["role"]]
    line = parts[0]
    if len(parts) > 1 and line[0] in (parts[1][0], parts[1][-1]):
        line = line[::-1]
    for part in parts[1:]:
        if part[-1] == line[-1]:
            part = part[::-1]
        assert part[0] == line[-1], "gap in a route"
        line = line + part[1:]
    return line


real_tracks = Near([points(w) for w in ways.values() if w["tags"].get("railway") == "subway" and not w["tags"].get("service")])


def even(values, spacing, reach):
    n = int(reach / spacing)
    out = []
    for i in range(len(values)):
        total = weights = 0
        for k in range(max(0, i - n), min(len(values), i + n + 1)):
            weight = 1 - abs(k - i) / (n + 1)
            total += values[k] * weight
            weights += weight
        out.append(total / weights)
    return out


def spread(line):
    """Moves a track aside where the next one is too close for trains to meet."""
    line = Line(line)
    count = max(1, round(line.length / STEP))
    spacing = line.length / count
    shifts = []
    for i in range(count + 1):
        shift = 0
        for other in real_tracks.around(line.at(i * spacing)):
            for right in line.crossings(i * spacing, other, BETWEEN_TRACKS):
                if abs(right) > 1.5:
                    shift -= math.copysign((BETWEEN_TRACKS - abs(right)) / 2, right)
        shifts.append(max(-1, min(1, shift)))
    return [line.aside(i * spacing, shift) for i, shift in enumerate(even(shifts, spacing, 40))]


def simplify(line, tolerance):
    keep = {0, len(line) - 1}
    stack = [(0, len(line) - 1)]
    while stack:
        first, last = stack.pop()
        dx, dy = meters(line[first], line[last])
        length = math.hypot(dx, dy) or 1
        far, at = 0, None
        for k in range(first + 1, last):
            px, py = meters(line[first], line[k])
            away = abs(px * dy - py * dx) / length
            if away > far:
                far, at = away, k
        if far > tolerance:
            keep.add(at)
            stack += [(first, at), (at, last)]
    return [line[i] for i in sorted(keep)]


# As SL writes it.
SL_NAMES = {"Sankt Eriksplan": "S:t Eriksplan", "St Eriksplan": "S:t Eriksplan", "St. Eriksplan": "S:t Eriksplan"}
stations = {}
for e in stations_file:
    if e["tags"].get("station") == "subway" and "tunnelbanestation" not in e["tags"]["name"]:
        stations.setdefault(SL_NAMES.get(e["tags"]["name"], e["tags"]["name"]), (e["lon"], e["lat"]))
platforms = []
for e in stations_file:
    if e["type"] == "node" or e["tags"].get("railway") != "platform":
        continue
    platforms += [points(e)] if e["type"] == "way" else [points(m) for m in e.get("members", []) if m.get("geometry") and m["role"] != "inner"]
platforms = [p for p in platforms if len(p) > 3 and p[0] == p[-1]]

routes = []
for relation in routes_file:
    if relation["type"] == "relation" and relation["tags"].get("ref"):
        routes.append((relation["tags"]["ref"], Line(spread(chain(relation)))))


@functools.cache
def stop_on(line, name):
    """Where the middle of a station's platform is along a line, or None."""
    away, middle = line.project(stations[name])
    if away > 90:
        return None
    best = None
    for platform in platforms:
        if math.hypot(*meters(platform[0], stations[name])) > 260:
            continue
        spots = [line.project(p) for p in platform]
        beside = min(a for a, _ in spots)
        if beside < 7 and max(a for a, _ in spots) < 32:
            first, last = min(s for _, s in spots), max(s for _, s in spots)
            if last - first > 80 and (best is None or beside < best[0]):
                best = (beside, (first + last) / 2)
    return best[1] if best else middle


def flat(line, decimals=6):
    return [round(c, decimals) for p in line for c in p]


out = []
for ref, line in routes:
    stops = sorted((s, name) for name in stations if (s := stop_on(line, name)) is not None)
    out.append({"line": ref, "coords": flat(simplify(line.points, 0.12)), "stops": [[name, round(s, 1)] for s, name in stops]})
    print(ref, round(line.length), len(stops), stops[0], stops[-1])
(ROOT / "apps/server/src/schedule/metro.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")))

# --- Stations in the open ----------------------------------------------------

open_ways = Near([points(w) for w in ways.values() if w["tags"].get("railway") == "subway" and w["tags"].get("tunnel") not in ("yes",) and w["tags"].get("covered") != "yes"])
covered_ways = Near([points(w) for w in ways.values() if w["tags"].get("railway") == "subway" and w["tags"].get("tunnel") == "yes"])
drawn_tracks = Near([line.points for _, line in routes])
roofs = [points(w) for w in roofs_file if w["type"] == "way"]


def inside(p, ring):
    hit = False
    for a, b in zip(ring, ring[1:]):
        if (a[1] > p[1]) != (b[1] > p[1]) and p[0] < a[0] + (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]):
            hit = not hit
    return hit


def section(name, line, middle, in_open=False):
    """A station as it is square to a track, every few meters: other tracks, and platforms from left to right."""
    n = HALF_LENGTH // STEP
    here = line.at(middle)
    near = [p for p in platforms if math.hypot(*meters(p[0], here)) < 260]
    tracks_near = drawn_tracks.around(here, 300)
    if not in_open:
        def away(lines):
            return min((Line(w).project(here)[0] for w in lines.around(here, 200)), default=math.inf)
        if away(open_ways) > away(covered_ways):
            return None
    rows = []
    for i in range(-n, n + 1):
        d = middle + i * STEP
        tracks = [0.0]
        for other in tracks_near:
            for right in line.crossings(d, other, 34):
                if all(abs(right - t) > 1.5 for t in tracks):
                    tracks.append(right)
        found = []
        for platform in near:
            edges = line.crossings(d, platform, 40)
            if len(edges) >= 2 and edges[-1] - edges[0] < 24:
                found.append((edges[0], edges[-1]))
        if not near or name in UNMAPPED:
            # Not on the map: between the two tracks, where they part.
            beside = sorted(tracks)
            found = [(a + 2, b - 2) for a, b in zip(beside, beside[1:]) if b - a > 6.5]
        rows.append((sorted(tracks), found))
    # Tracks as lists of their offsets, followed from row to row.
    lanes = [{n: t} for t in rows[n][0]]
    for step in (1, -1):
        for i in range(n + step, len(rows) if step > 0 else -1, step):
            for lane in lanes:
                before = lane.get(i - step)
                if before is None:
                    continue
                nearest = min(rows[i][0], key=lambda t: abs(t - before))
                if abs(nearest - before) < 1.6:
                    lane[i] = nearest
    # Platforms by which of the tracks they lie between.
    islands = {}
    for i, (tracks, found) in enumerate(rows):
        here_now = sorted(lane[i] for lane in lanes if i in lane)
        for left, right in found:
            center = (left + right) / 2
            slot = tuple(k for k, lane in enumerate(lanes) if i in lane and lane[i] < center)
            old = islands.setdefault(slot, {}).get(i)
            islands[slot][i] = (min(left, old[0]), max(right, old[1])) if old else (left, right)
    result = []
    for slot, spans in islands.items():
        if len(spans) * STEP < 60:
            continue
        first, last = min(spans), max(spans)
        # The ends often taper off: their width there isn't the platform's.
        while last - first > 6 and spans.get(first, (0, 0))[1] - spans.get(first, (0, 0))[0] < 3:
            first += 1
        while last - first > 6 and spans.get(last, (0, 0))[1] - spans.get(last, (0, 0))[0] < 3:
            last -= 1
        row = []
        for i in range(len(rows)):
            k = min(max(i, first), last)
            while k not in spans:
                k -= 1
            left, right = spans[k]
            lefts = [lane[i] for j, lane in enumerate(lanes) if i in lane and j in slot]
            rights = [lane[i] for j, lane in enumerate(lanes) if i in lane and j not in slot]
            # Beside a track the edge follows it, clear of the trains.
            if lefts and left - max(lefts) < 4.5:
                left = max(lefts) + HALF_TRAIN + 0.25
            if rights and min(rights) - right < 4.5:
                right = min(rights) - HALF_TRAIN - 0.25
            width = right - left
            row.append((left, right) if width >= 1.6 else None)
        # From the middle out, until it gets too narrow.
        a = b = len(rows) // 2
        if row[a] is None:
            continue
        while a > 0 and row[a - 1]:
            a -= 1
        while b < len(row) - 1 and row[b + 1]:
            b += 1
        roofed = []
        for i in range(a, b + 1):
            center = line.aside(middle + (i - n) * STEP, sum(row[i]) / 2)
            roofed.append(int(any(inside(center, r) for r in roofs)))
        result.append({
            "from": a,
            "edges": [round(v * 10) for i in range(a, b + 1) for v in row[i]],
            "roof": "".join(map(str, roofed)),
        })
    if not result:
        return None
    track = [line.at(middle + d) for d in range(-REACH, REACH + 1, STEP)]
    return {
        "name": name,
        "track": deltas(track),
        "lanes": [[min(lane), *[round(lane[i] * 10) for i in range(min(lane), max(lane) + 1)]] for lane in lanes if len(lane) > 8],
        "platforms": result,
    }


def deltas(line):
    out, before = [], (0, 0)
    for lon, lat in line:
        now = round(lon * 1e6), round(lat * 1e6)
        out += [now[0] - before[0], now[1] - before[1]]
        before = now
    return out


in_open = []
for name in sorted(stations):
    if name == "Gamla stan":
        continue
    for ref, line in routes:
        middle = stop_on(line, name)
        if middle is None:
            continue
        found = section(name, line, middle)
        if found:
            in_open.append(found)
            print(name, ref, "tracks", len(found["lanes"]), "platforms", [(p["from"], round((p["edges"][len(p["edges"]) // 4 * 2 + 1] - p["edges"][len(p["edges"]) // 4 * 2]) / 10, 1), p["roof"]) for p in found["platforms"]])
        break

# --- Gamla stan ----------------------------------------------------------------

red_south = next(line for ref, line in routes if ref == "14" and stop_on(line, "Slussen") > stop_on(line, "Gamla stan"))
middle = stop_on(red_south, "Gamla stan")
gamla_stan = section("Gamla stan", red_south, middle, in_open=True)
SOUTH_MOUTH = OPEN[-1][0]
print("Gamla stan", len(gamla_stan["lanes"]), [(p["from"], len(p["edges"]) // 2, p["edges"][40:42]) for p in gamla_stan["platforms"]], "Slussen at", stop_on(red_south, "Slussen") - middle)


def height_at(d):
    d = max(OPEN[0][0], min(OPEN[-1][0], d))
    for (a, low), (b, high) in zip(OPEN, OPEN[1:]):
        if d <= b:
            f = (d - a) / (b - a)
            return low + (high - low) * f * f * (3 - 2 * f)


open_rows = []
crossing_lines = []
for d in range(NORTH_MOUTH, SOUTH_MOUTH + 1, STEP):
    offsets = []
    for other in drawn_tracks.around(red_south.at(middle + d), 300):
        for right in red_south.crossings(middle + d, other, 34):
            if all(abs(right - o) > 1.5 for o in offsets):
                offsets.append(right)
    offsets.sort()
    assert len(offsets) == 4, (d, offsets)
    open_rows.append((d, offsets))
crossing = {
    "from": NORTH_MOUTH,
    "track": deltas([red_south.at(middle + d) for d, _ in open_rows]),
    "heights": [round(height_at(d) * 100) for d, _ in open_rows],
    "lanes": [[round(o[k] * 10) for _, o in open_rows] for k in range(4)],
}

data = ROOT / "apps/web/src/data"
bridges = json.loads((data / "bridges.json").read_text())
box = lambda lon, lat: 18.0655 < lon < 18.0715 and 59.3203 < lat < 59.3246
METRO = 2
bridges = [b for b in bridges if not (b[0] == METRO and all(box(b[i], b[i + 1]) for i in (2, len(b) - 3)))]
for k in range(4):
    line = [red_south.aside(middle + d, o[k]) for d, o in open_rows]
    # Width 0: drawn with the station instead.
    bridges.append([METRO, 0, *[c for (lon, lat), (d, _) in zip(line, open_rows) for c in (round(lon, 6), round(lat, 6), round(height_at(d), 2))]])
# Centralbron goes in under a roof west of the station: its two decks end there, and come down on the way.
ROAD_ENDS, ROAD_UP = 66, 1.3
for bridge in bridges:
    if bridge[0] != 0 or not (18.0683 < bridge[2] < 18.0687 and 59.3203 < bridge[3] < 59.3206):
        continue
    spots = [tuple(bridge[i:i + 3]) for i in range(2, len(bridge), 3)]
    # The parts already done, if this has run before, lie on the same straight line.
    deck = Line([p[:2] for p in spots])
    end = next(d for d in range(0, 500) if red_south.project(deck.at(d))[1] - middle < ROAD_ENDS)
    out = [p for p, s in zip(spots, deck.s) if s < end - 110]
    start = out[-1][2]
    for back in range(100, -1, -20):
        f = 1 - back / 110
        out.append((*(round(c, 6) for c in deck.at(end - back)), round(start + (ROAD_UP - start) * f * f * (3 - 2 * f), 2)))
    bridge[2:] = [c for p in out for c in p]
(data / "bridges.json").write_text(json.dumps(bridges, separators=(",", ":")))

tunnels = json.loads((data / "tunnels.json").read_text())
kept = []
for line in tunnels["metro"]:
    spots = [tuple(line[i:i + 3]) for i in range(0, len(line), 3)]
    if not any(18.062 < p[0] < 18.0735 and 59.3190 < p[1] < 59.3270 for p in spots):
        kept.append(line)
        continue
    # Points every few meters, so it can be cut where the mouths are.
    fine = [spots[0]]
    for a, b in zip(spots, spots[1:]):
        pieces = max(1, math.ceil(math.hypot(*meters(a, b)) / 8))
        fine += [tuple(a[i] + (b[i] - a[i]) * n / pieces for i in range(3)) for n in range(1, pieces + 1)]
    run = []
    for lon, lat, up in fine:
        away, s = red_south.project((lon, lat))
        d = s - middle
        # The track has to get from the mouths' height to the tunnel's own.
        if away < 40 and NORTH_MOUTH - 260 < d < NORTH_MOUTH:
            up = OPEN[0][1] + (UNDER_NORRSTROM - OPEN[0][1]) * (NORTH_MOUTH - d) / 260
        elif away < 40 and SOUTH_MOUTH < d < SOUTH_MOUTH + TO_SLUSSEN:
            up = OPEN[-1][1] + (AT_SLUSSEN - OPEN[-1][1]) * (d - SOUTH_MOUTH) / TO_SLUSSEN
        if away < 40 and NORTH_MOUTH - INSIDE < d < SOUTH_MOUTH + INSIDE:
            if len(run) > 1:
                kept.append(run)
            run = []
            continue
        run.append((lon, lat, up))
    if len(run) > 1:
        kept.append(run)
tunnels["metro"] = [line if not isinstance(line[0], tuple) else [v for lon, lat, up in line for v in (round(lon, 5), round(lat, 5), round(up, 1))] for line in kept]
(data / "tunnels.json").write_text(json.dumps(tunnels, separators=(",", ":")))

(data / "metro-stations.json").write_text(json.dumps(
    {"open": in_open, "gamlaStan": {**gamla_stan, "crossing": crossing}}, ensure_ascii=False, separators=(",", ":")))
