"""Makes the real tracks of the commuter trains and of all other trains, from OpenStreetMap.

    python scripts/rail.py tiles12/ tiles14/ rail.json relations.json stops.json

The JSON files are Overpass answers for the region:

    rail.json       way[railway=rail] (out tags geom)
    relations.json  relation[route=train][ref~"^4"] (out body)
    stops.json      node[railway~"station|halt|stop"] and way[railway=platform] (out tags geom)

The folders keep the elevation tiles: the zoom level the map's own ground is made of, and finer ones for the middle of the city.
It writes apps/server/src/schedule/rail.json, the commuter lines' tracks in both directions with
where the trains stop (as metro.json), and in apps/web/src/data:

    rails.json          every track in the open and the bridges below them. A track is ON_GROUND (-1) or
                        IN_AIR (0), then lon, lat and the rails' height in steps from the point before, in
                        millionths of a degree and centimeters; a bridge has its width in meters instead,
                        and a platform's outline a zero
    tunnels.json        the railways' tunnels, on their real tracks; their heights are kept
    regional-rail.json  the main lines that other trains than SL's use, drawn as lines on the map

It takes the railways' old decks out of bridges.json. Run it after tracks.py and before streets.py, which
lifts the bridges over the tracks, and cover.py, which lays gravel around them.
"""
import collections
import heapq
import json
import math
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np
from shapely.geometry import LineString, Point, Polygon
from shapely.strtree import STRtree

import tracks
from tracks import DATA, M, STEP, meters, needed, runs

SCHEDULE = Path("apps/server/src/schedule")
tracks.STEEPEST = 0.03
ON_GROUND, IN_AIR = -1, 0
MIDDLE = (17.95, 59.28, 18.12, 59.38)
# Stockholm's central station, where OpenStreetMap has tunnels for the tracks between the hall and the water: they
# are shown in the open there, up to Klarabergsviadukten.
CENTRAL = Polygon([meters(p) for p in ((18.0545, 59.3303), (18.0566, 59.3283), (18.0592, 59.3283), (18.0582, 59.3307), (18.0571, 59.33135), (18.0562, 59.33125))])
CENTRAL_M = 3.8
# From Stockholms södra over Söder Mälarstrand and down to Riddarholmen: the elevation model has only the water and
# the rock there. The rails' heights by latitude, west, south, east and north of it.
SODER = (18.0650, 59.3165, 18.0700, 59.32417)
SODER_M = ((59.3165, 7), (59.32046, 8.8), (59.3227, 2.6), (59.32417, 1.7))
# Two ways end to end are one track if it turns no more than this there.
TURN = math.cos(math.radians(25))
# How far a track that joins another takes to get to its height.
JOIN_M = 80
SMALLEST_M = 25
# A platform's top above the rails, and how far off its track is at most.
PLATFORM_M, TRACK_OFF_M = 0.55, 9


def heights(folder, zoom, name):
    tiles, size = {}, 512

    def tile(x, y):
        path = Path(folder) / name.format(x, y)
        if not path.exists():
            request = urllib.request.Request(f"https://tiles.mapterhorn.com/{zoom}/{x}/{y}.webp", headers={"User-Agent": "map-script/1.0"})
            try:
                path.write_bytes(urllib.request.urlopen(request, timeout=30).read())
            except urllib.error.HTTPError as error:
                if error.code != 404:
                    raise
                path.write_bytes(b"")
        if not path.stat().st_size:
            return np.zeros((size, size))
        ppm = subprocess.run(["dwebp", "-quiet", "-ppm", str(path), "-o", "-"], capture_output=True, check=True).stdout
        rgb = np.frombuffer(ppm[-size * size * 3:], np.uint8).reshape(size, size, 3).astype(float)
        return rgb[..., 0] * 256 + rgb[..., 1] + rgb[..., 2] / 256 - 32768

    def height(lon, lat):
        world = 2**zoom * size
        x = (lon / 360 + 0.5) * world - 0.5
        y = (0.5 - math.asinh(math.tan(math.radians(lat))) / (2 * math.pi)) * world - 0.5
        up = 0
        for i, across in ((0, 1 - x % 1), (1, x % 1)):
            for j, down in ((0, 1 - y % 1), (1, y % 1)):
                c, r = int(x) + i, int(y) + j
                key = (c // size, r // size)
                if key not in tiles:
                    tiles[key] = tile(*key)
                up += tiles[key][r % size, c % size] * across * down
        return max(0.0, up)

    return height


def known_height(p):
    """The rails' height where it has to be told, or nothing."""
    lon, lat = p[0] / M[0], p[1] / M[1]
    if SODER[0] < lon < SODER[2] and SODER[1] < lat < SODER[3]:
        return float(np.interp(lat, *zip(*SODER_M)))
    return None


def kind_of(tags):
    if tags.get("tunnel") == "yes":
        return "tunnel"
    if tags.get("covered") == "yes" or tags.get("tunnel", "no") != "no":
        return "covered"
    return "bridge" if tags.get("bridge", "no") != "no" else "open"


def chains(ways):
    """Ways end to end as long tracks: at a switch the straighter one goes on."""
    ends = collections.defaultdict(list)
    for n, (line, _) in enumerate(ways):
        for end in (0, -1):
            (ax, ay), (bx, by) = line[end], line[1 if end == 0 else -2]
            length = math.dist((ax, ay), (bx, by)) or 1
            ends[line[end]].append((n, end, ((bx - ax) / length, (by - ay) / length)))
    onto = {}
    for there in ends.values():
        pairs = sorted((a[2][0] * b[2][0] + a[2][1] * b[2][1], i, j) for i, a in enumerate(there) for j, b in enumerate(there) if i < j)
        used = set()
        for straight, i, j in pairs:
            if straight < -TURN and not used & {i, j}:
                used |= {i, j}
                onto[there[i][:2]], onto[there[j][:2]] = there[j][:2], there[i][:2]
    done, out = set(), []
    for n in range(len(ways)):
        if n in done:
            continue
        # Back to where the track begins, or around to here.
        at, seen = (n, 0), {n}
        while (before := onto.get(at)) and before[0] not in seen:
            at = (before[0], -1 - before[1])
            seen.add(at[0])
        points, kinds = [], []
        while at and at[0] not in done:
            done.add(at[0])
            line, tags = ways[at[0]]
            line = line if at[1] == 0 else line[::-1]
            points += line[1:] if points else line
            kinds += [tags] * (len(line) - 1)
            at = onto.get((at[0], -1 - at[1]))
        out.append((points, kinds))
    return sorted(out, key=lambda c: -LineString(c[0]).length)


def fine(points, tags):
    """Points STEP apart, and what the track is there."""
    path = LineString(points)
    along = [0]
    for a, b in zip(points, points[1:]):
        along.append(along[-1] + math.dist(a, b))
    count = max(1, round(path.length / STEP))
    at = np.linspace(0, path.length, count + 1)
    where = np.clip(np.searchsorted(along, at, side="right") - 1, 0, len(tags) - 1)
    return np.column_stack([np.interp(at, along, [p[k] for p in points]) for k in (0, 1)]), [tags[i] for i in where]


class Cells:
    """Heights of tracks by where they are."""

    def __init__(self, size):
        self.size, self.cells = size, collections.defaultdict(list)

    def add(self, p, *values):
        self.cells[int(p[0] // self.size), int(p[1] // self.size)].append((p[0], p[1], *values))

    def near(self, p, reach):
        c, r = int(p[0] // self.size), int(p[1] // self.size)
        return [v for i in (-1, 0, 1) for j in (-1, 0, 1) for v in self.cells.get((c + i, r + j), ()) if math.dist(v[:2], p) < reach]


def raise_tracks(lines, height):
    """The rails' height along every track; not a number in tunnels."""
    found = []
    for points, tags in lines:
        # What's drawn is not what the elevation model saw: it has a deck over the central station.
        kinds = ["dug" if CENTRAL.contains(Point(p)) and "Citybanan" not in t.get("name", "") else kind_of(t) for p, t in zip(points, tags)]
        for kind, a, b in runs(kinds):
            if kind == "tunnel" and (b - a) * STEP < tracks.SHORT_M:
                kinds[a:b] = ["covered"] * (b - a)
        dug = [i for i, kind in enumerate(kinds) if kind == "dug"]
        ground = np.array([CENTRAL_M if kind == "dug" else height(*p) for p, kind in zip(points, kinds)])
        rails = tracks.Tracks.rails(kinds, ground, dug)
        for i, p in enumerate(points):
            if not np.isnan(rails[i]) and (up := known_height(p)) is not None:
                rails[i] = up
        found.append((points, tags, kinds, rails))
    # Tracks side by side lie at one height.
    cells = Cells(15)
    for points, _, _, rails in found:
        for p, up in zip(points, rails):
            if not np.isnan(up):
                cells.add(p, up)
    for points, _, _, rails in found:
        own = rails.copy()
        for i, p in enumerate(points):
            if not np.isnan(own[i]):
                near = [(v[2], 1 / (4 + math.dist(v[:2], p))) for v in cells.near(p, 15) if abs(v[2] - own[i]) < 2]
                rails[i] = sum(up * weight for up, weight in near) / sum(weight for _, weight in near)
        for is_nan, a, b in runs(list(np.isnan(rails))):
            if not is_nan and b - a > 12:
                rails[a:b] = tracks.even(rails[a:b], 5)
    # A track that begins or ends at another is as high there. The longest come first.
    done = Cells(6)
    for points, _, _, rails in found:
        for i, step in ((0, 1), (len(points) - 1, -1)):
            near = min(done.near(points[i], 4), key=lambda v: math.dist(v[:2], points[i]), default=None)
            if near is None or np.isnan(rails[i]) or abs(near[2] - rails[i]) > 5:
                continue
            off = near[2] - rails[i]
            reach = min(JOIN_M // STEP, len(points) - 1)
            for n in range(reach):
                if np.isnan(rails[i + n * step]):
                    break
                f = 1 - n / reach
                rails[i + n * step] += off * f * f * (3 - 2 * f)
        for p, up in zip(points, rails):
            if not np.isnan(up):
                done.add(p, up)
    return found


def steps(kind, line):
    out, before = [kind], (0, 0, 0)
    for x, y, z in line:
        now = (round(x / M[0] * 1e6), round(y / M[1] * 1e6), round(z * 100))
        out += [b - a for a, b in zip(before, now)]
        before = now
    return out


def platforms_of(stops, found, others=("subway", "tram", "bus", "light_rail"), above=PLATFORM_M):
    """The trains' platforms in the open, each corner as high as the track beside it."""
    rails = Cells(15)
    for points, _, _, up in found:
        for p, z in zip(points, up):
            if not np.isnan(z):
                rails.add(p, z)
    out = []
    for e in stops:
        tags = e["tags"]
        if e["type"] != "way" or any(tags.get(k) == "yes" for k in others):
            continue
        line = [meters((p["lon"], p["lat"])) for p in e["geometry"]]
        if len(line) < 2:
            continue
        shape = Polygon(line) if line[0] == line[-1] and len(line) > 3 else LineString(line).buffer(1.5, cap_style="flat")
        shape = shape.buffer(0).simplify(0.3)
        if shape.geom_type != "Polygon" or shape.area < 60:
            continue
        if tags.get("tunnel", "no") != "no" and not CENTRAL.contains(shape.centroid):
            continue
        ring = list(shape.exterior.segmentize(25).coords)[:-1]
        beside = [min(rails.near(p, 15), key=lambda v: math.dist(v[:2], p), default=None) for p in ring]
        close = [math.dist(v[:2], p) < TRACK_OFF_M for v, p in zip(beside, ring) if v]
        if sum(close) < 0.6 * len(ring):
            continue
        ups = sorted(v[2] for v in beside if v)
        middle = ups[len(ups) // 2]
        out.append([(*p, (v[2] if v and abs(v[2] - middle) < 3 else middle) + above) for p, v in zip(ring, beside)])
    return out


def write_rails(found, platforms, file="rails.json", **more):
    """`more` goes into the file as it is."""
    rows, spans = [], []
    for points, _, kinds, rails in found:
        for kind, a, b in runs([None if np.isnan(up) else "ground" if kind in ("open", "dug") else kind for kind, up in zip(kinds, rails)]):
            if not kind:
                continue
            end = b + 1 if b < len(points) and not np.isnan(rails[b]) else b
            line = [(*points[i], float(rails[i])) for i in range(a, end)]
            if len(line) < 2:
                continue
            rows.append(steps(ON_GROUND if kind == "ground" else IN_AIR, needed(line, 0.2, 0.08, 90)))
            if kind == "bridge":
                spans.append(steps(tracks.SPAN_WIDTH_M, needed([(x, y, z - tracks.BELOW_RAILS_M) for x, y, z in line], 0.12, 0.08, 60)))
    (DATA / file).write_text(json.dumps({"tracks": rows, "bridges": spans, "platforms": [steps(0, line) for line in platforms], **more}, separators=(",", ":")) + "\n")
    print(len(rows), "tracks,", sum(len(r) // 3 for r in rows), "points,", len(spans), "bridges,", len(platforms), "platforms,", (DATA / file).stat().st_size // 1000, "kB")


def write_tunnels(found, names=("rail", "city")):
    """The tunnels at the heights they had, but on the real tracks and with their mouths where the tracks outside are."""
    tunnels = json.loads((DATA / "tunnels.json").read_text())
    old = {kind: Cells(60) for kind in names}
    for kind, cells in old.items():
        for flat in tunnels[kind]:
            spots = [(*meters(flat[i:i + 2]), flat[i + 2]) for i in range(0, len(flat), 3)]
            for a, b in zip(spots, spots[1:]):
                pieces = max(1, math.ceil(math.dist(a[:2], b[:2]) / 10))
                for n in range(pieces + 1):
                    cells.add([a[k] + (b[k] - a[k]) * n / pieces for k in (0, 1)], a[2] + (b[2] - a[2]) * n / pieces)
    out, unknown = {name: [] for name in names}, 0
    for points, tags, kinds, rails in found:
        for kind, a, b in runs(kinds):
            if kind != "tunnel" or b - a < 3:
                continue
            count = collections.Counter()
            for p in points[a:b:4]:
                for name, cells in old.items():
                    near = cells.near(p, 25)
                    count[name] += min((math.dist(v[:2], p) for v in near), default=60)
            name = min(count, key=count.get)
            up = np.full(b - a, np.nan)
            for i in range(b - a):
                near = min(old[name].near(points[a + i], 45), key=lambda v: math.dist(v[:2], points[a + i]), default=None)
                if near:
                    up[i] = near[2]
            before = rails[a - 1] if a else np.nan
            after = rails[b] if b < len(rails) else np.nan
            if np.isnan(up).all():
                unknown += 1
                if np.isnan(before) and np.isnan(after):
                    continue
                first, last = (before if not np.isnan(before) else after), (after if not np.isnan(after) else before)
                up = np.linspace(first, last, b - a)
            else:
                known = np.flatnonzero(~np.isnan(up))
                up = np.interp(np.arange(b - a), known, up[known])
            # From its height at the mouths no steeper than trains climb, and without steps where two old tunnels met.
            away = np.arange(b - a) * STEP
            low, high = np.full(b - a, -np.inf), np.full(b - a, np.inf)
            for goal, along in ((before, away + STEP), (after, away[::-1] + STEP)):
                if not np.isnan(goal):
                    low, high = np.maximum(low, goal - tracks.STEEPEST * along), np.minimum(high, goal + tracks.STEEPEST * along)
            # Too steep for that between its mouths: straight from one to the other.
            straight = np.interp(away, [0, away[-1] or 1], [v if not np.isnan(v) else w for v, w in ((before, after), (after, before))]) if not (np.isnan(before) and np.isnan(after)) else up
            up = np.where(low > high, straight, np.clip(tracks.climb(up), low, high))
            if b - a > 24:
                up = tracks.even(up, 8)
                up = np.clip(up, low, high) if (low <= high).all() else up
            if name == "rail":
                up = [z if (told := known_height(points[a + i])) is None else told for i, z in enumerate(up)]
            line = [(*points[a + i], float(up[i])) for i in range(b - a)]
            # From the last point outside to the first one after it, so nothing is missing between them.
            if not np.isnan(before):
                line.insert(0, (*points[a - 1], float(before)))
            if not np.isnan(after):
                line.append((*points[b], float(after)))
            out[name].append([v for x, y, z in needed(line, 0.4, 0.15, 200) for v in (round(x / M[0], 6), round(y / M[1], 6), round(z, 1))])
    print({name: len(lines) for name, lines in out.items()}, "tunnels, before", {name: len(tunnels[name]) for name in out}, unknown, "without a known height")
    (DATA / "tunnels.json").write_text(json.dumps({**tunnels, **out}, separators=(",", ":")))


def write_lines(ways, relations, stops):
    """The commuter lines on their tracks, with where they stop."""
    # Ways in pieces, from one place where others meet them to the next.
    ends = {p for points, _ in ways.values() for p in (points[0], points[-1])}
    links = collections.defaultdict(list)
    for number, (points, _) in ways.items():
        first = 0
        for i in range(1, len(points)):
            if points[i] in ends:
                piece = points[first:i + 1]
                length = LineString(piece).length
                links[piece[0]].append((length, number, piece))
                links[piece[-1]].append((length, number, piece[::-1]))
                first = i

    def way_between(a, b, own):
        """The shortest way along the tracks, for gaps in a route: its own ways first."""
        queue, seen, count = [(0, 0, a, [a])], set(), 0
        while queue:
            cost, _, at, path = heapq.heappop(queue)
            if at == b:
                return cost, path
            if at in seen or cost > 20_000:
                continue
            seen.add(at)
            for length, number, piece in links[at]:
                count += 1
                heapq.heappush(queue, (cost + length * (1 if number in own else 3), count, piece[-1], path + piece[1:]))
        return None

    platforms = [LineString([meters((p["lon"], p["lat"])) for p in e["geometry"]]) for e in stops if e["type"] == "way" and len(e["geometry"]) > 1]
    tree = STRtree(platforms)
    named = collections.defaultdict(list)
    for e in stops:
        tags = e["tags"]
        if e["type"] == "node" and tags.get("station") not in ("subway", "light_rail") and tags.get("name"):
            named[NAMES.get(tags["name"], tags["name"])].append(Point(meters((e["lon"], e["lat"]))))
    out = []
    whole, broken = {}, []
    for relation in relations:
        if relation["tags"].get("network") != "SL":
            continue
        parts = [m["ref"] for m in relation["members"] if m["type"] == "way" and "platform" not in m["role"] and m["ref"] in ways]
        own, line = set(parts), list(ways[parts[0]][0])
        after = ways[parts[1]][0]
        if line[0] in (after[0], after[-1]):
            line.reverse()
        for number in parts[1:]:
            points = ways[number][0]
            if line[-1] not in (points[0], points[-1]):
                tries = [w for end in (points[0], points[-1]) if (w := way_between(line[-1], end, own)) is not None]
                if not tries:
                    line = None
                    break
                line += min(tries)[1][1:]
            line += points[1:] if points[0] == line[-1] else points[-2::-1]
        if line:
            whole[relation["tags"]["name"]] = (relation["tags"], line)
        else:
            broken.append(relation["tags"])
    # Where a route can't be followed, the trains take the other direction's track.
    for tags in broken:
        other = next(line for t, line in whole.values() if (t["ref"], t["from"].split()[0], t["to"].split()[0]) == (tags["ref"], tags["to"].split()[0], tags["from"].split()[0]))
        whole[tags["name"]] = (tags, other[::-1])
        print("The other track for", tags["name"])
    for tags, line in whole.values():
        path = LineString(line)
        called = []
        for name, spots in named.items():
            near = min(spots, key=path.distance)
            # Some routes end before the station's middle.
            if path.distance(near) > (200 if path.project(near) in (0, path.length) else 60):
                continue
            middle, best = path.project(near), 7
            for i in tree.query(near.buffer(260)):
                beside = platforms[i].distance(path)
                ends = [path.project(Point(p)) for p in platforms[i].coords]
                if beside < best and max(ends) - min(ends) > 80 and max(path.distance(Point(p)) for p in platforms[i].coords) < 40:
                    best, middle = beside, (min(ends) + max(ends)) / 2
            called.append((middle, name))
        called.sort()
        coords = path.simplify(0.15).coords
        out.append({"line": tags["ref"], "coords": [round(v, 6) for x, y in coords for v in (x / M[0], y / M[1])], "stops": [[name, round(s, 1)] for s, name in called]})
        print(tags["name"], round(path.length), "m,", len(called), "stops", "|", ", ".join(name for _, name in called))
    (SCHEDULE / "rail.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")) + "\n")


NAMES = {"Uppsala centralstation": "Uppsala C", "Uppsala": "Uppsala C", "Stockholms Odenplan": "Stockholm Odenplan", "Odenplan": "Stockholm Odenplan", "Stockholms södra station": "Stockholms södra", "Stockholm södra": "Stockholms södra", "Stockholms Södra": "Stockholms södra", "Arlanda C": "Arlanda central", "Arlanda Central": "Arlanda central", "Södertälje Syd": "Södertälje syd", "Södertälje Hamn": "Södertälje hamn", "Södertälje Centrum": "Södertälje centrum"}


def write_regional(lines):
    """One line for each railway, along the first of its tracks: only where it had one before, as SL's own are drawn already."""
    before = json.loads((DATA / "regional-rail.json").read_text())
    old = [LineString([meters(flat[i:i + 2]) for i in range(0, len(flat), 2)]) for flat in before]
    tree, drawn, out = STRtree(old), Cells(30), []
    for points, tags in lines:
        keep = []
        for p, t in zip(points, tags):
            at = Point(p)
            keep.append(t.get("usage") == "main" and "service" not in t and "Citybanan" not in t.get("name", "")
                        and any(old[i].distance(at) < 90 for i in tree.query(at.buffer(90))) and not drawn.near(p, 25))
        for i in range(1, len(keep) - 1):
            keep[i] = keep[i] or keep[i - 1] and any(keep[i + 1:i + 12])
        for on, a, b in runs(keep):
            if on and (b - a) * STEP > SMALLEST_M * 4:
                line = LineString(points[max(0, a - 1):b + 1]).simplify(1)
                out.append([round(v, 5) for x, y in line.coords for v in (x / M[0], y / M[1])])
                for p in points[a:b]:
                    drawn.add(p)
    (DATA / "regional-rail.json").write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(len(before), "lines before,", len(out), "now,", sum(map(len, out)) // 2, "points")


def main(coarse, close, rail_file, relations_file, stops_file):
    read = lambda name: json.load(open(name))["elements"]
    ways = {w["id"]: ([meters((p["lon"], p["lat"])) for p in w["geometry"]], w["tags"]) for w in read(rail_file) if len(w["geometry"]) > 1}
    write_lines(ways, read(relations_file), read(stops_file))
    lines = [fine(*chain) for chain in chains(list(ways.values())) if LineString(chain[0]).length > SMALLEST_M]
    print(len(ways), "ways,", len(lines), "tracks")
    wide, finer = heights(coarse, 12, "{}-{}.webp"), heights(close, 14, "14-{}-{}.webp")

    def height(x, y):
        lon, lat = x / M[0], y / M[1]
        return finer(lon, lat) if MIDDLE[0] < lon < MIDDLE[2] and MIDDLE[1] < lat < MIDDLE[3] else wide(lon, lat)

    found = raise_tracks(lines, height)
    write_rails(found, platforms_of(read(stops_file), found))
    write_tunnels(found)
    write_regional(lines)
    # The decks trains had before this.
    tree = STRtree(paths := [LineString(points) for points, _ in lines])
    bridges = json.loads((DATA / "bridges.json").read_text())
    is_old = lambda row: row[0] == 1 and min((paths[i].distance(at) for at in [Point(meters(row[len(row) // 6 * 3 - 1:][:2]))] for i in tree.query(at.buffer(30))), default=99) < 30
    kept = [row for row in bridges if not is_old(row)]
    (DATA / "bridges.json").write_text(json.dumps(kept, separators=(",", ":")) + "\n")
    print(len(bridges) - len(kept), "old decks gone,", sum(r[0] == 1 for r in kept), "left")


if __name__ == "__main__":
    main(*sys.argv[1:])
