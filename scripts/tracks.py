"""Gives the metro's tracks in the open their real height, along the whole network: every
crossing with a street is on two levels. Run it after metro.py and before streets.py, which
takes the streets over the tracks from it. Needs numpy, shapely and dwebp.

    python scripts/tracks.py tiles/ routes.json

`tiles/` is streets.py's folder and routes.json metro.py's file. The elevation model has the
tracks on banks and in cuttings, but no bridges: there the track runs straight from one end to
the other. Where OpenStreetMap has a tunnel that the model knows nothing of, the tracks lie in
a cutting with streets or a house on top, like south of Gullmarsplan.

In bridges.json a track is a row of its own: 2, then -1 where it lies on the ground, which is
laid level under it, or 0 where it doesn't, then lon, lat and height. The bridges under them are
rows of kind SPAN. In tunnels.json the tunnels end at the height the tracks have outside.
"""
import json
import math
import sys
from pathlib import Path

import numpy as np
from shapely.geometry import LineString, Point
from shapely.strtree import STRtree

DATA = Path("apps/web/src/data")
TRACKS = Path("apps/server/src/schedule/metro.json")
M = (56_800, 111_320)
METRO, SPAN = 2, 6
ON_GROUND, IN_AIR = -1, 0
STEP = 5
SPAN_WIDTH_M = 5
# The top of a bridge lies this far below the rails.
BELOW_RAILS_M = 0.4
# Beside a bridge the model already slopes down to what's under it.
BESIDE_M = 12
# A dip or bump shorter than this isn't the track's: what crosses it.
CROSSING_M = 45
CROSSING_UP_M = 0.9
EVEN_M = 25
STEEPEST = 0.045
# A tunnel in the model's sight: no steps, and never far from a straight line between its ends.
OPEN_STEP_M, OPEN_OFF_M, OPEN_LONGEST_M = 1.3, 2.3, 400
# Shorter tunnels than this aren't taken for one on the map (TUNNEL_MIN_M in trips.ts).
SHORT_M = 120
# Tunnels take this long to get from the height at their mouth to their own.
MOUTH_M = 220
# Gamla stan has its heights from metro.py.
GAMLA_STAN = (18.0645, 59.3195, 18.0725, 59.3255)
# In a cutting under Nynäsvägen the model has the road's side in places.
KNOWN_OPEN = [(18.0815, 59.2982, 260)]
# Bridges that don't run straight from one end to the other: down under Johanneshovsbron, and
# out of the rock at Ropsten, high enough for the streets below.
KNOWN_RAILS, KNOWN_NEAR_M = [(18.0799, 59.3016, 33.2), (18.1022, 59.3574, 10.5)], 15


def meters(p):
    return p[0] * M[0], p[1] * M[1]


def row_points(row):
    return [tuple(row[i:i + 3]) for i in range(2, len(row), 3)]


def runs(values):
    """Stretches of the same value, as value, first and the one after the last."""
    first = 0
    for i in range(1, len(values) + 1):
        if i == len(values) or values[i] != values[first]:
            yield values[first], first, i
            first = i


def slide(values, reach, pick):
    padded = np.pad(values, reach, mode="edge")
    return pick(np.lib.stride_tricks.sliding_window_view(padded, reach * 2 + 1), axis=1)


def even(values, reach):
    weights = 1 - np.abs(np.arange(-reach, reach + 1)) / (reach + 1)
    # Mirrored through the ends, so that a slope goes on.
    padded = np.pad(values, reach, mode="reflect", reflect_type="odd")
    return np.convolve(padded, weights / weights.sum(), "valid")


def climb(values):
    """No steeper than trains can take: halfway between what lies above and what lies below."""
    most, least = values.copy(), values.copy()
    step = STEEPEST * STEP
    for order in (range(1, len(values)), range(len(values) - 2, -1, -1)):
        for i in order:
            before = i - 1 if order.step > 0 else i + 1
            most[i] = min(most[i], most[before] + step)
            least[i] = max(least[i], least[before] - step)
    return (most + least) / 2


class Tracks:
    """Every line's track with the kind of way it's on: open, bridge or tunnel."""

    def __init__(self, routes, height):
        ways = [e for e in routes if e["type"] == "way" and e["tags"].get("railway") == "subway" and not e["tags"].get("service")]
        self.ways = [(LineString([meters((p["lon"], p["lat"])) for p in w["geometry"]]), w["tags"]) for w in ways]
        self.tree = STRtree([line for line, _ in self.ways])
        self.height = height

    def kind(self, point):
        near = min(self.tree.query(point.buffer(12)), key=lambda i: self.ways[i][0].distance(point), default=None)
        tags = self.ways[near][1] if near is not None else {}
        return "tunnel" if tags.get("tunnel") in ("yes", "building_passage") else "bridge" if tags.get("bridge", "no") != "no" else "open"

    def line(self, coords):
        path = LineString([meters(coords[i:i + 2]) for i in range(0, len(coords), 2)])
        count = round(path.length / STEP)
        points = [path.interpolate(n / count, normalized=True) for n in range(count + 1)]
        kinds = [self.kind(p) for p in points]
        ground = np.array([self.height(p.x / M[0], p.y / M[1]) for p in points])
        for kind, a, b in list(runs(kinds)):
            if kind != "tunnel":
                continue
            before, after = ground[max(0, a - 1)], ground[min(b, count)]
            off = ground[a:b] - np.interp(np.arange(a, b), [a - 1, b], [before, after])
            middle = points[(a + b) // 2]
            known = any(math.dist((middle.x, middle.y), meters(k)) < k[2] for k in KNOWN_OPEN)
            steps = np.abs(np.diff(ground[max(0, a - 1):b + 1])).max()
            if (b - a) * STEP < OPEN_LONGEST_M and 0 < a and b <= count and (known or steps < OPEN_STEP_M and np.abs(off).max() < OPEN_OFF_M):
                kinds[a:b] = ["cutting"] * (b - a)
            elif (b - a) * STEP < SHORT_M and 0 < a and b <= count:
                kinds[a:b] = ["covered"] * (b - a)
        known = {}
        for lon, lat, up in KNOWN_RAILS:
            spot = Point(meters((lon, lat)))
            i = min(range(len(points)), key=lambda i: points[i].distance(spot))
            if points[i].distance(spot) < KNOWN_NEAR_M:
                known[i] = up
                ground[i] = up
        return points, kinds, self.rails(kinds, ground, known)

    @staticmethod
    def rails(kinds, ground, known):
        """The rails' height all along; in tunnels it means nothing."""
        rails = np.full(len(kinds), np.nan)
        outside = [k != "tunnel" for k in kinds]
        for is_out, a, b in runs(outside):
            if not is_out:
                continue
            seen = np.array([k in ("open", "cutting") for k in kinds[a:b]])
            beside = BESIDE_M // STEP
            hidden = slide((~seen).astype(float), beside, np.max) > 0
            hidden[[i - a for i in known if a <= i < b]] = False
            where = np.flatnonzero(~hidden)
            if not len(where):
                where = np.flatnonzero(seen)
            if not len(where):
                continue
            along = np.arange(b - a)
            up = np.interp(along, where, ground[a:b][where])
            reach = CROSSING_M // STEP // 2
            closed = slide(slide(up, reach, np.max), reach, np.min)
            opened = slide(slide(up, reach, np.min), reach, np.max)
            wrong = (np.abs(closed - up) > CROSSING_UP_M) | (np.abs(opened - up) > CROSSING_UP_M)
            wrong = slide(wrong.astype(float), 2, np.max) > 0
            if wrong.any() and not wrong.all():
                up = np.interp(along, along[~wrong], up[~wrong])
            if b - a > 2 * (EVEN_M // STEP) + 2:
                up = even(climb(even(up, EVEN_M // STEP)), EVEN_M // STEP)
            rails[a:b] = up
        return rails


def needed(line, off=0.3, up=0.08, longest=60):
    """Leaves out points that a straight line would have in place and height."""
    kept, first = [line[0]], 0
    for i in range(2, len(line) + 1):
        if i < len(line):
            (ax, ay, az), (bx, by, bz) = line[first], line[i]
            length = math.dist((ax, ay), (bx, by)) or 1
            straight = length < longest and all(
                abs((x - ax) * (by - ay) - (y - ay) * (bx - ax)) / length < off
                and abs(z - az - (bz - az) * math.dist((x, y), (ax, ay)) / length) < up
                for x, y, z in line[first + 1:i])
            if straight:
                continue
        kept.append(line[i - 1])
        first = i - 1
    return kept


def row(kind, width, line):
    return [kind, width, *(v for x, y, z in needed(line, 0.12 if kind == SPAN else 0.3) for v in (round(x / M[0], 6), round(y / M[1], 6), round(z, 2)))]


def in_gamla_stan(p):
    west, south, east, north = GAMLA_STAN
    return west < p.x / M[0] < east and south < p.y / M[1] < north


# A street over the tracks goes from where the ground is this much higher than they are, and no further than this.
OVER_UP_M, OVER_FAR_M, OVER_STEP_M = 3, 75, 4
OVER = {"motorway", "trunk", "primary", "secondary", "tertiary", "busway", "unclassified", "residential", "living_street", "service", "pedestrian"}


def streets_over(ways, rows, height):
    """The streets that cross the tracks where these lie in a cutting: OpenStreetMap has a tunnel for the
    trains there, and no bridge for the street. Gives the ways with that part as a bridge of its own."""
    lines = [LineString([(*meters(p), p[2]) for p in row_points(r)]) for r in rows if r[0] == METRO and r[1] == ON_GROUND]
    tree = STRtree(lines)
    paths, joints, start = {}, {}, []
    for way in ways:
        tags = way.get("tags", {})
        if tags.get("highway", "").replace("_link", "") not in OVER or any(tags.get(k, "no") != "no" for k in ("bridge", "tunnel", "indoor", "area")):
            continue
        spots = [meters((p["lon"], p["lat"])) for p in way["geometry"]]
        if len(spots) < 2 or not len(tree.query(LineString(spots).buffer(OVER_FAR_M))):
            continue
        path = [spots[0]]
        for a, b in zip(spots, spots[1:]):
            pieces = max(1, math.ceil(math.dist(a, b) / OVER_STEP_M))
            path += [(a[0] + (b[0] - a[0]) * n / pieces, a[1] + (b[1] - a[1]) * n / pieces) for n in range(1, pieces + 1)]
        paths[way["id"]] = path
        for i, p in enumerate(path):
            joints.setdefault((round(p[0], 1), round(p[1], 1)), []).append((way["id"], i))
        whole = LineString(path)
        for n in tree.query(whole):
            if lines[n].intersects(whole):
                for i, (a, b) in enumerate(zip(path, path[1:])):
                    if (piece := LineString([a, b])).intersects(lines[n]):
                        start.append((way["id"], i, lines[n].interpolate(lines[n].project(piece.centroid)).z))
    over, seen = {}, set()
    for number, i, rail in start:
        if (number, i) in seen:
            continue
        # From the crossing on, over all streets, as long as the ground is as low as the tracks.
        group, away, rises = [(number, i)], {(number, i): 0}, False
        for way, k in group:
            x, y = paths[way][k]
            if height(x / M[0], y / M[1]) > rail + OVER_UP_M:
                rises = True
                continue
            if away[way, k] > OVER_FAR_M:
                continue
            others = [(way, n) for n in (k - 1, k + 1) if 0 <= n < len(paths[way])] + joints[round(x, 1), round(y, 1)]
            for other in others:
                if other not in away:
                    away[other] = away[way, k] + (0 if other[0] != way else math.dist((x, y), paths[way][other[1]]))
                    group.append(other)
        seen |= set(group)
        if rises:
            for way, k in group:
                over.setdefault(way, set()).add(k)
    out, floors = [], []
    for way in ways:
        there = over.get(way["id"], ())
        path = paths.get(way["id"])
        parts = [(up, a, b) for up, a, b in runs([k in there and k + 1 in there for k in range(len(path) - 1)])] if there else []
        if not any(up for up, _, _ in parts):
            out.append(way)
            continue
        for n, (up, a, b) in enumerate(parts):
            geometry = [{"lon": x / M[0], "lat": y / M[1]} for x, y in path[a:b + 1]]
            out.append({**way, "id": way["id"] * 100 + n, "geometry": geometry, "tags": {**way["tags"], **({"bridge": "yes", "layer": "1"} if up else {})}})
            if up:
                floors.append(path[a:b + 1])
    print(sum(map(len, over.values())), "points of", len(over), "streets over the tracks")
    return out, floors


def main(folder, routes_file):
    from streets import heights_from

    tracks = Tracks(json.load(open(routes_file))["elements"], heights_from(folder))
    lines = [tracks.line(line["coords"]) for line in json.loads(TRACKS.read_text())]

    # Tracks beside each other in a station lie at one height.
    cells = {}
    for n, (points, kinds, rails) in enumerate(lines):
        for i, p in enumerate(points):
            if not np.isnan(rails[i]):
                cells.setdefault((int(p.x // 15), int(p.y // 15)), []).append((p.x, p.y, rails[i]))
    for points, kinds, rails in lines:
        found = rails.copy()
        for i, p in enumerate(points):
            if np.isnan(found[i]):
                continue
            c, r = int(p.x // 15), int(p.y // 15)
            near = {(round(x), round(y)): z for u in (-1, 0, 1) for v in (-1, 0, 1) for x, y, z in cells.get((c + u, r + v), ()) if math.dist((x, y), (p.x, p.y)) < 14 and abs(z - found[i]) < 1.5}
            rails[i] = sum(near.values()) / len(near)
        for is_nan, a, b in runs(list(np.isnan(rails))):
            if not is_nan and b - a > 12:
                rails[a:b] = even(rails[a:b], 5)

    rows, taken = [], {}

    def taken_by(p, way):
        """Lines share tracks: each is written once. Those that only cross don't."""
        c, r = int(p.x // 4), int(p.y // 4)
        return any(math.dist((x, y), (p.x, p.y)) < 2 and abs(way[0] * u + way[1] * v) > 0.95
                   for i in (-1, 0, 1) for j in (-1, 0, 1) for x, y, u, v in taken.get((c + i, r + j), ()))

    mouths, steepest = [], 0
    for points, kinds, rails in lines:
        ways = []
        for i in range(len(points)):
            a, b = points[max(0, i - 1)], points[min(len(points) - 1, i + 1)]
            length = a.distance(b) or 1
            ways.append(((b.x - a.x) / length, (b.y - a.y) / length))
        state = []
        for i, p in enumerate(points):
            if np.isnan(rails[i]) or in_gamla_stan(p) or taken_by(p, ways[i]):
                state.append(None)
            else:
                state.append(kinds[i])
        for i, kind in enumerate(state):
            if kind:
                p = points[i]
                taken.setdefault((int(p.x // 4), int(p.y // 4)), []).append((p.x, p.y, *ways[i]))
        for kind, a, b in runs([k and ("ground" if k in ("open", "cutting") else k) for k in state]):
            if not kind:
                continue
            # On to the next one, so there is no gap between them.
            end = min(b + 1, len(points)) if b < len(points) and not np.isnan(rails[min(b, len(points) - 1)]) else b
            line = [(points[i].x, points[i].y, float(rails[i])) for i in range(a, end)]
            if len(line) < 2:
                continue
            steepest = max(steepest, max(abs(q[2] - p[2]) / math.dist(p[:2], q[:2]) for p, q in zip(line, line[1:])))
            rows.append(row(METRO, ON_GROUND if kind == "ground" else IN_AIR, line))
            if kind == "bridge":
                rows.append(row(SPAN, SPAN_WIDTH_M, [(x, y, z - BELOW_RAILS_M) for x, y, z in line]))
        for kind, a, b in runs(kinds):
            if kind != "tunnel":
                continue
            path = LineString([(p.x, p.y) for p in points[a:b]]) if b - a > 1 else None
            for mouth, inside in ((a - 1, 0), (b, 1)):
                if path and 0 <= mouth < len(points) and not in_gamla_stan(points[mouth]) and not np.isnan(rails[mouth]):
                    mouths.append((path if inside == 0 else path.reverse(), float(rails[mouth])))

    bridges = json.loads((DATA / "bridges.json").read_text())
    kept = [r for r in bridges if r[0] != SPAN and (r[0] != METRO or r[1] == 0 and all(in_gamla_stan(Point(meters(p))) for p in row_points(r)))]
    (DATA / "bridges.json").write_text(json.dumps(kept + rows, separators=(",", ":")) + "\n")
    print(len(bridges), "rows,", len(kept), "kept,", sum(r[0] == METRO for r in rows), "tracks,", sum(r[0] == SPAN for r in rows), "bridges, steepest", round(steepest, 3))

    tunnels = json.loads((DATA / "tunnels.json").read_text())
    outside = STRtree(open_lines := [LineString([(points[i].x, points[i].y) for i in range(a, b)]) for points, kinds, rails in lines
                                     for out, a, b in runs([k != "tunnel" for k in kinds]) if out and b - a > 1])
    inside = STRtree(deep_lines := [LineString([(points[i].x, points[i].y) for i in range(a, b)]) for points, kinds, rails in lines
                                    for deep, a, b in runs([k == "tunnel" for k in kinds]) if deep and b - a > 1])
    result, dropped = [], 0

    # Mouths where the tunnel begins at another height than the track outside has.
    begins = [(Point(meters(line[i:i + 2])), line[i + 2]) for line in tunnels["metro"] for i in range(0, len(line), 3)]
    ends = STRtree([p for p, _ in begins])
    off = []
    for path, goal in mouths:
        near = min(ends.query(Point(path.coords[0]).buffer(25)), key=lambda i: begins[i][0].distance(Point(path.coords[0])), default=None)
        if near is None or abs(begins[near][1] - goal) > 0.25:
            off.append((path, goal))
    print(len(off), "of", len(mouths), "mouths at another height")

    def away(tree, them, p):
        return min((them[i].distance(p) for i in tree.query(p.buffer(30))), default=99)

    for flat in tunnels["metro"]:
        spots = [tuple(flat[i:i + 3]) for i in range(0, len(flat), 3)]
        if any(in_gamla_stan(Point(meters(p))) for p in spots):
            result.append(flat)
            continue
        fine = [spots[0]]
        for a, b in zip(spots, spots[1:]):
            pieces = max(1, math.ceil(math.dist(meters(a), meters(b)) / 20))
            fine += [tuple(a[k] + (b[k] - a[k]) * n / pieces for k in range(3)) for n in range(1, pieces + 1)]
        run = []
        for lon, lat, up in [*fine, (None, None, None)]:
            p = Point(meters((lon, lat))) if lon else None
            if p is None or away(outside, open_lines, p) + 1 < away(inside, deep_lines, p):
                if len(run) > 1:
                    result.append([v for x, y, z in needed(run, 1, 0.15, 400) for v in (round(x / M[0], 5), round(y / M[1], 5), round(z, 1))])
                dropped += p is not None
                run = []
                continue
            for path, goal in off:
                if path.distance(p) < 4 and (far := path.project(p)) < MOUTH_M:
                    f = far / min(MOUTH_M, path.length)
                    up = goal + (up - goal) * f * f * (3 - 2 * f) if f < 1 else up
            run.append((p.x, p.y, up))
    tunnels["metro"] = result
    (DATA / "tunnels.json").write_text(json.dumps(tunnels, separators=(",", ":")))
    print(len(result), "tunnels,", dropped, "points of them in the open")


if __name__ == "__main__":
    main(*sys.argv[1:])
