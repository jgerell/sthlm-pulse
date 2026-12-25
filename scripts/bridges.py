"""The city's bridges for apps/web/src/data/bridges.json, made along with the streets they
meet (see streets.py, which runs this): a deck has the street's own height at both ends.

Each row is a deck: what it carries (0 road, 1 rail, 2 metro, 3 tram, 4 walk, 5 Slussen's
golden bridge, 6 under the metro, see tracks.py), its width in
meters, then lon, lat and height above the sea for each point. A road with a negative width
lies on a wider deck, and is only its surface. Large bridges and those outside the middle of
the city are kept as they are in the file, unless they go over the metro, but come down to
the street where they end.
"""
import collections
import json
import math

import numpy as np
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import polygonize, substring, unary_union
from shapely.strtree import STRtree

ROAD, METRO, WALK, GOLD, SPAN = 0, 2, 4, 5, 6
M = (56_800, 111_320)
LANES = {"motorway", "trunk", "primary", "secondary", "tertiary", "busway", "unclassified", "residential", "living_street", "service"}
WALKS = {"pedestrian", "footway", "cycleway", "path"}
PIECE_M = 6
# Networks of bridges larger than this keep their heights: they are known from elsewhere.
LARGE_M = 300
# The deck is this much above the street it meets, so that they don't flicker.
ABOVE_M = 0.12
BESIDE_M = 22
SMALLEST_M = 10
RAILS = "apps/web/src/data/rails.json"
TRAMS = "apps/web/src/data/trams.json"
NEAR_METRO_M, NEAR_TRAINS_M = 90, 12
# Streets pass at least this far above its rails.
OVER_METRO_M = 5.6
BESIDE_TRACKS_M = 10
# But not over the metro's bridge at Gamla stan, which is laid by hand (metro.py).
GAMLA_STAN = (18.063, 59.3185, 18.071, 59.3265)
# Up here nobody walks out onto the ground: the lift's bridge is level with Mosebacke.
LEVEL = {"Katarina Gångbro"}
# Part of a landmark's own model.
DRAWN = {"Katarinahissen"}

# Decks whose heights can't be told from the ground at their ends, as the heights along them. Centralbron and its
# ramps by Slussen go into Söderledstunneln below the rock and not up on it, with room for the street under them;
# the ramp at Karlberg lies beside the deck it leaves.
KNOWN_HEIGHTS = [
    [(18.067744, 59.321581, 5), (18.068025, 59.32114, 7.3), (18.06843, 59.320449, 11), (18.068483, 59.320359, 11.3)],
    [(18.067779, 59.321805, 5), (18.068043, 59.321347, 6.2), (18.068254, 59.320979, 8.2), (18.06843, 59.320736, 9.5), (18.068589, 59.320467, 11)],
    [(18.067744, 59.32159, 5), (18.067937, 59.32114, 7.3), (18.068254, 59.320476, 10.9), (18.068307, 59.320386, 11.2)],
    [(18.06887, 59.320538, 5.9), (18.068835, 59.320628, 6.3), (18.068782, 59.320709, 7), (18.068694, 59.320781, 7.6), (18.06836, 59.321086, 7.9), (18.068254, 59.321176, 7.3), (18.068043, 59.321347, 6.2)],
    [(18.028430, 59.345490, 19.9), (18.028095, 59.345256, 19.4), (18.027691, 59.345032, 20.6), (18.026969, 59.344708, 24.8)],
]


# Decks that went on as wide as they are where the road splits into ramps: their end, and where it does.
TOO_LONG = {(18.059709, 59.328782): (18.06046, 59.32796), (18.059814, 59.328851): (18.06064, 59.32801)}


def meters(p):
    return p[0] * M[0], p[1] * M[1]


def degrees(x, y):
    return x / M[0], y / M[1]


class Near:
    """Points with values, found by place."""

    def __init__(self, size=20):
        self.size, self.cells = size, collections.defaultdict(list)

    def add(self, xy, *values):
        self.cells[int(xy[0] // self.size), int(xy[1] // self.size)].append((xy, *values))

    def around(self, xy, reach):
        column, row, n = int(xy[0] // self.size), int(xy[1] // self.size), math.ceil(reach / self.size)
        for i in range(-n, n + 1):
            for j in range(-n, n + 1):
                for entry in self.cells.get((column + i, row + j), ()):
                    away = math.dist(xy, entry[0])
                    if away <= reach:
                        yield away, *entry[1:]

    def nearest(self, xy, reach):
        return min(self.around(xy, reach), key=lambda e: e[0], default=None)


def pieces(line, step):
    """Points along a line of meters, at most a step apart, with the direction there."""
    for a, b in zip(line, line[1:]):
        length = math.dist(a[:2], b[:2])
        if not length:
            continue
        count = max(1, math.ceil(length / step))
        way = ((b[0] - a[0]) / length, (b[1] - a[1]) / length)
        for n in range(count + 1):
            yield tuple(p + (q - p) * n / count for p, q in zip(a, b)), way


def key(p):
    return round(p[0], 7), round(p[1], 7)


def in_gamla_stan(row):
    return GAMLA_STAN[0] < row[2] < GAMLA_STAN[2] and GAMLA_STAN[1] < row[3] < GAMLA_STAN[3]


def rails():
    """The tracks of all but the metro in the open (rail.py and trams.py), like the metro's rows."""
    out, found = [], []
    for name in (RAILS, TRAMS):
        with open(name) as f:
            found += json.load(f)["tracks"]
    for width, *steps in found:
        spots = np.cumsum(np.array(steps).reshape(-1, 3), axis=0) / (1e6, 1e6, 100)
        out.append([METRO, width, *map(float, spots.ravel())])
    return out


def over_tracks(rows):
    """Tells whether a line goes over the metro where it lies on the ground."""
    tree = STRtree([LineString(spots_of(row)) for row in rows if row[0] == METRO and row[1] < 0])
    return lambda line: len(tree.query(LineString([meters(p) for p in line]), "dwithin", BESIDE_TRACKS_M)) > 0


def build(elements, streets, old, height, box):
    """The new rows, and stubs of street that hold the ground up where decks end without one."""
    inside = lambda p: box[0] < p[0] < box[2] and box[1] < p[1] < box[3]
    old = [cut(row) for row in old]
    is_over = over_tracks(old)
    ways, outlines = {}, {}
    for e in elements:
        tags, line = e.get("tags", {}), [(p["lon"], p["lat"]) for p in e.get("geometry", ())]
        if e["type"] == "relation" and tags.get("man_made") == "bridge":
            rings = polygonize(unary_union([LineString([(p["lon"], p["lat"]) for p in m["geometry"]]) for m in e.get("members", ()) if m.get("role") == "outer" and "geometry" in m]))
            line = max((list(r.exterior.coords) for r in rings), key=len, default=[])
        if len(line) < 2 or not inside(line[0]) and not ("bridge" in tags and "highway" in tags and is_over(line)):
            continue
        if tags.get("man_made") == "bridge" and len(line) > 3:
            outlines[e["id"]] = (tags, Polygon([meters(p) for p in line]).buffer(0))
            continue
        kind = tags.get("highway", "").replace("_link", "")
        if tags.get("bridge", "no") == "no" or tags.get("area") == "yes" or tags.get("indoor") == "yes" or tags.get("name") in DRAWN or kind not in LANES | WALKS:
            continue
        ways[e["id"]] = (kind in WALKS, tags, line)

    at_street = {}
    ground = Near()
    for line in streets:
        for p in line:
            at_street[key(p)] = p[2]
        for (x, y, z), way in pieces([(*meters(p), p[2]) for p in line], 4):
            ground.add((x, y), z, way)
    decks = Near()
    for n, row in enumerate(old):
        if row[0] == ROAD:
            for (x, y, z), way in pieces([(*meters(row[i:i + 2]), row[i + 2]) for i in range(2, len(row), 3)], 4):
                decks.add((x, y), z, way, n)

    metro = Near()
    for row in old:
        if row[0] == METRO and not in_gamla_stan(row):
            for (x, y, z), _ in pieces([(*meters(row[i:i + 2]), row[i + 2]) for i in range(2, len(row), 3)], 4):
                metro.add((x, y), z, row[1] < 0)
    trains = Near()
    for row in rails():
        for (x, y, z), _ in pieces(spots_of(row), 4):
            if inside(degrees(x, y)):
                trains.add((x, y), z)
    near_tracks = lambda run, points: any(metro.nearest(meters(points[p]), NEAR_METRO_M) or trains.nearest(meters(points[p]), NEAR_TRAINS_M) for p in run)

    # Every way as points, joined at the ends they share and to the ones right beside.
    points, node, lines, links = [], {}, {}, collections.defaultdict(dict)
    beside = Near()
    for number, (walk, tags, line) in ways.items():
        run = []
        for i, b in enumerate(line):
            a = line[i - 1] if i else b
            count = max(1, math.ceil(math.dist(meters(a), meters(b)) / PIECE_M))
            for n in range(1, count + 1):
                p = (a[0] + (b[0] - a[0]) * n / count, a[1] + (b[1] - a[1]) * n / count)
                k = key(p) if n == count else (number, i, n)
                if k not in node:
                    node[k] = len(points)
                    points.append(p)
                if not run or run[-1] != node[k]:
                    run.append(node[k])
        lines[number] = run
        for a, b in zip(run, run[1:]):
            length = max(0.5, math.dist(meters(points[a]), meters(points[b])))
            links[a][b] = links[b][a] = 1 / length
            way = [(q - p) / length for p, q in zip(meters(points[a]), meters(points[b]))]
            beside.add(meters(points[b]), b, way, number, tags.get("layer", "1"))
            for _, other, there, owner, layer in list(beside.around(meters(points[b]), BESIDE_M)):
                if owner != number and layer == tags.get("layer", "1") and abs(way[0] * there[0] + way[1] * there[1]) > 0.95:
                    links[b].setdefault(other, 0.2)
                    links[other].setdefault(b, 0.2)

    ends = collections.Counter(run[i] for run in lines.values() for i in (0, -1))
    middle = collections.Counter(p for run in lines.values() for p in run[1:-1])
    heights, stubs, found, large = {}, [], set(), set()
    owners = collections.defaultdict(set)
    for number, run in lines.items():
        for p in run:
            owners[p].add(number)

    def is_missing(run):
        """Whether no deck in the file goes along this way."""
        spots = list(pieces([meters(points[p]) for p in run], PIECE_M))
        along = sum(any(abs(way[0] * u + way[1] * v) > 0.95 for _, _, (u, v), _ in decks.around(p, 5)) for p, way in spots)
        return along < 0.5 * len(spots)

    for first in range(len(points)):
        if first in found or not links[first]:
            continue
        group = [first]
        found.add(first)
        for p in group:
            for q in links[p]:
                if q not in found:
                    found.add(q)
                    group.append(q)
        numbers = {n for p in group for n in owners[p]}
        xy = np.array([meters(points[p]) for p in group])
        extent = math.hypot(*(xy.max(axis=0) - xy.min(axis=0)))
        level = any(ways[n][1].get("name") in LEVEL for n in numbers)
        pins = {}
        if extent > LARGE_M and not all(ways[n][0] for n in numbers):
            # The walks along a large bridge are level with it.
            roads = {n for n in numbers if not ways[n][0]}
            # Parts that aren't in the file are made like the others, from where they cross the tracks and on.
            missing = {n for n in roads if is_missing(lines[n])}
            # But Centralbron runs beside and under the metro's roof at Gamla stan, not over its tracks.
            hidden = {n for n in missing if ways[n][1].get("name") == "Centralbron" and any(GAMLA_STAN[1] < points[p][1] < GAMLA_STAN[3] for p in lines[n])}
            missing -= hidden
            made = {n for n in missing if near_tracks(lines[n], points)}
            for n in (more := list(made)):
                near = {q for p in lines[n] for q in owners[p]} & missing - made
                made |= near
                more += near
            large |= roads - made
            for p in group:
                if owners[p] <= made:
                    continue
                deck = decks.nearest(meters(points[p]), 25)
                if deck:
                    pins[p] = deck[1]
        for n in numbers:
            run = lines[n]
            for p, inner in ((run[0], run[1]), (run[-1], run[-2])):
                if ends[p] + middle[p] > 1 or p in pins:
                    if key(points[p]) in at_street:
                        pins[p] = at_street[key(points[p])]
                    continue
                if key(points[p]) in at_street:
                    pins[p] = at_street[key(points[p])]
                    continue
                (x, y), (u, v) = meters(points[p]), meters(points[inner])
                length = math.hypot(x - u, y - v) or 1
                out = [degrees(x + (x - u) / length * d, y + (y - v) / length * d) for d in (0, 4, 8, 12)]
                street = ground.nearest((x, y), 10)
                pins[p] = street[1] if street else sorted(height(*q) for q in out)[2]
                stubs.append((p, n, out[0], out[2]))
        if level and pins:
            top = max(pins.values())
            pins = {p: z for p, z in pins.items() if z > top - 4}
        # A deck too steep to walk on: something is off with its lower end.
        elif len(pins) > 1:
            high = max(pins, key=pins.get)
            for p in [p for p in pins if pins[high] - pins[p] > 2 + 0.2 * math.dist(meters(points[high]), meters(points[p]))]:
                if all(ways[n][0] for n in owners[p]):
                    del pins[p]
        if not pins:
            pins = {group[0]: max(height(*points[p]) for p in group)}
        index = {p: i for i, p in enumerate(group)}
        for _ in range(2):
            matrix, right = np.zeros((len(group), len(group))), np.zeros(len(group))
            for p, i in index.items():
                if p in pins:
                    matrix[i, i], right[i] = 1, pins[p]
                    continue
                for q, weight in links[p].items():
                    matrix[i, i] += weight
                    matrix[i, index[q]] -= weight
            for p, z in zip(group, np.linalg.solve(matrix, right)):
                heights[p] = float(z)
            # Trains have to get through under it.
            low = {}
            for p in group if extent <= LARGE_M or not numbers <= large else ():
                track = metro.nearest(meters(points[p]), 3)
                if track and track[2] and heights[p] < track[1] + OVER_METRO_M - 0.01:
                    low[p] = track[1] + OVER_METRO_M
                track = trains.nearest(meters(points[p]), 3)
                # Not where the trains are the ones on a bridge.
                if track and -4 < heights[p] - track[1] < OVER_METRO_M - 0.01:
                    low[p] = max(low.get(p, -99), track[1] + OVER_METRO_M)
            if not low:
                break
            pins |= low
        if extent <= LARGE_M:
            reach = max(1, extent / 2)
            for p in group:
                away = min((math.dist(meters(points[p]), meters(points[q])) for q in pins), default=0)
                heights[p] += min(1.2, extent * 0.008) * math.sin(math.pi / 2 * min(1, away / reach))
    stubs = [(minor_from, to, heights[p]) for p, n, minor_from, to in stubs if n not in large]

    rows, covered = [], set()

    def put(track, width, line):
        """A row of points that are needed: bends, and at most 15 m between."""
        kept = [line[0]]
        for i in range(1, len(line) - 1):
            a, b, c = kept[-1], line[i], line[i + 1]
            turn = abs(math.atan2((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]), (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])))
            if turn > 0.04 or math.dist(b[:2], a[:2]) + math.dist(b[:2], c[:2]) > 15:
                kept.append(b)
        kept.append(line[-1])
        rows.append([track, width, *(v for x, y, z in kept for v in (*(round(d, 6) for d in degrees(x, y)), round(z + ABOVE_M, 2)))])

    def width_of(tags, xy):
        if tags.get("width", "").replace(".", "").isdigit():
            return min(16, float(tags["width"]))
        deck = decks.nearest(xy, 8)
        if deck:
            return abs(old[deck[3]][1])
        lanes = tags.get("lanes", "")
        return round(3.3 * int(lanes) + 1, 1) if lanes.isdigit() else 5.5 if tags.get("oneway") == "yes" else 7.5

    lying = {}
    in_air = [LineString(spots_of(row)) for row in rails() if row[1] == 0]
    for named, shape in outlines.values():
        rect = shape.minimum_rotated_rectangle
        if rect.is_empty or shape.area < 0.72 * rect.area or shape.geom_type != "Polygon":
            continue
        corners = list(rect.exterior.coords)[:4]
        sides = [(math.dist(corners[i], corners[i + 1]), i) for i in (0, 1)]
        (across, short), (along, _) = sorted(sides)
        if along > LARGE_M or along < SMALLEST_M:
            continue
        # A railway bridge: the walk on it is only at the side of the tracks.
        if any(line.intersection(shape).length > 0.5 * along for line in in_air if line.intersects(shape)):
            continue
        on = {n for n, run in lines.items() if n not in large and sum(shape.buffer(2).contains(Point(meters(points[p]))) for p in run) > 0.7 * len(run)}
        if not on:
            continue
        a, b, c, d = (corners[(short + i) % 4] for i in range(4))
        start, stop = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2), ((c[0] + d[0]) / 2, (c[1] + d[1]) / 2)
        axis = LineString([start, stop])
        roads = [n for n in on if not ways[n][0]] or list(on)
        known = sorted((axis.project(Point(meters(points[p]))), heights[p]) for n in roads for p in lines[n])
        if any(not ways[n][0] for n in on):
            # The streets go on from the ends of its roads.
            axis = LineString([axis.interpolate(known[0][0]), axis.interpolate(known[-1][0])])
            known = [(t - known[0][0], z) for t, z in known]
            along = axis.length
        line = []
        for n in range(math.ceil(along / PIECE_M) + 1):
            s = along * n / math.ceil(along / PIECE_M)
            close = [z for t, z in known if abs(t - s) < 7] or [min(known, key=lambda k: abs(k[0] - s))[1]]
            spot = axis.interpolate(s)
            line.append((spot.x, spot.y, sum(close) / len(close)))
        # Its ends are the streets', not what the deck is on average there.
        for end, s in ((0, 0), (-1, along)):
            there = [z for t, z in known if abs(t - s) < 1.5] or [line[end][2]]
            line[end] = (*line[end][:2], sum(there) / len(there))
        for _ in range(8):
            line = [line[0], *((x, y, (a[2] + z * 2 + b[2]) / 4) for a, (x, y, z), b in zip(line, line[1:], line[2:])), line[-1]]
        covered |= {n for n in on if ways[n][0]}
        golden = named.get("loc_name") == "Guldbron"
        lying |= {n: (axis, line, golden, shape.buffer(1.5)) for n in on if not ways[n][0]}
        if golden:
            line = onto_land(line, lambda x, y: height(*degrees(x, y)))
        put(GOLD if golden else WALK, round(min(across, shape.area / along), 1), line)

    rebuilt = set()
    standing = {n for number in large for p in lines[number] for deck in [decks.nearest(meters(points[p]), 8)] if deck for n in [deck[3]]}
    for number, run in lines.items():
        if number in large or number in covered:
            continue
        walk, tags, _ = ways[number]
        line = [(*meters(points[p]), heights[p]) for p in run]
        joined = any(len(owners[p]) > 1 for p in (run[0], run[-1]))
        if not joined and sum(math.dist(a[:2], b[:2]) for a, b in zip(line, line[1:])) < SMALLEST_M:
            continue
        # On a large bridge the walk is part of the deck already.
        close = [decks.nearest(p[:2], 14) for p in line]
        if walk and sum(bool(d) and d[0] < abs(old[d[3]][1]) / 2 + 2.5 and d[3] in standing for d in close) > len(line) / 2:
            continue
        if walk:
            width = float(tags["width"]) if tags.get("width", "").replace(".", "").isdigit() else 7 if tags["highway"] == "pedestrian" else 3.5
            put(WALK, width, line)
            continue
        rebuilt.add(number)
        width = width_of(tags, line[len(line) // 2][:2])
        if number in lying:
            axis, deck, golden, shape = lying[number]
            step = axis.length / (len(deck) - 1)
            # Where it has left the deck it goes its own way.
            line = [(x, y, float(np.interp(axis.project(Point(x, y)) / step, range(len(deck)), [p[2] for p in deck])) if shape.contains(Point(x, y)) else z) for x, y, z in line]
            if not golden:
                line = ease(line)
            else:
                # As high as the deck is there.
                ends = onto_land(deck, lambda x, y: height(*degrees(x, y)))
                line = onto_land(line, lambda x, y: ends[0 if axis.project(Point(x, y)) < axis.length / 2 else -1][2])
        else:
            line = ease(line)
        put(ROAD, -min(width, 9) if number in lying else width, line)

    new = Near()
    for number in rebuilt:
        for spot, way in pieces([meters(p) for p in ways[number][2]], 4):
            new.add(spot, way)

    def replaced(row):
        spots = list(pieces([(*meters(row[i:i + 2]), row[i + 2]) for i in range(2, len(row), 3)], 6))
        there = sum(any(abs(w[0] * way[0] + w[1] * way[1]) > 0.9 for _, w in new.around(p[:2], 9)) for p, way in spots)
        return there > 0.5 * len(spots)

    kept = [row if row[0] else meet(row, ground, old, decks) for row in old if row[0] in (METRO, SPAN) or row[0] < WALK and not (row[0] == ROAD and row[1] > 0 and replaced(row)) and row[1] >= 0]
    print(f"{len(rows)} bridges made, {len(kept)} kept of {len(old)}, {len(stubs)} without a street")
    return beside_rails(over_metro(join(kept + rows, len(kept), ground, ways))), stubs


# A road or walk along the trains on their bridge is this close to them, and leaves this to a track's middle.
ALONG_M, CLEAR_OF_TRACK_M = 9, 2.2


def beside_rails(rows):
    """Årstabron has a road and a walk beside its tracks: they are as high as these, and not in their way."""
    tracks = Near()
    for row in rails():
        if row[1] == 0:
            for (x, y, z), way in pieces(spots_of(row), 4):
                tracks.add((x, y), z, way)
    out = []
    for row in rows:
        if row[0] not in (ROAD, WALK) or row[1] < 0 or row[0] == ROAD and in_gamla_stan(row):
            out.append(row)
            continue
        found = []
        for spot, way in pieces(spots_of(row), 6):
            near = min((t for t in tracks.around(spot[:2], ALONG_M) if abs(t[2][0] * way[0] + t[2][1] * way[1]) > 0.97), key=lambda t: t[0], default=None)
            found.append((spot, near))
        beside = [near for _, near in found if near]
        if len(found) < 20 or len(beside) < 0.6 * len(found):
            out.append(row)
            continue
        width = min(row[1], round(2 * (sorted(near[0] for near in beside)[len(beside) // 4] - CLEAR_OF_TRACK_M), 1))
        # Eased to the height the deck has where it leaves the tracks.
        line, off = [], [near[1] - spot[2] if near else None for spot, near in found]
        known = [i for i, up in enumerate(off) if up is not None]
        smooth = np.interp(range(len(off)), [0, *known, len(off) - 1] if known[0] and known[-1] < len(off) - 1 else known, [0, *(off[i] for i in known), 0] if known[0] and known[-1] < len(off) - 1 else [off[i] for i in known])
        for (spot, _), up in zip(found, smooth):
            if not line or math.dist(line[-1][:2], spot[:2]) > 1:
                line.append((*spot[:2], spot[2] + float(up)))
        print("beside the trains:", row[0], round(line[0][2], 1), "to", round(line[-1][2], 1), "m up,", row[1], "wide, now", width)
        if width > 1.5:
            out.append(row_of(row[0], width, line))
    return out


# A deck this much too low over a track, or right in it, is lifted, and those around with it.
LIFT_BELOW_M, LIFT_ABOVE_M, LIFT_FADE_M = 4.6, -2.5, 85


def over_metro(rows):
    """Lifts large bridges where trains go under them, and everything that is part of them there."""
    tracks = [LineString(spots_of(row)) for row in [*(r for r in rows if r[0] == METRO), *rails()] if not in_gamla_stan(row)]
    tree, spots = STRtree(tracks), []
    for row in rows:
        if row[0] != ROAD or row[1] < 0:
            continue
        deck = LineString(spots_of(row))
        for n in tree.query(deck):
            if deck.crosses(tracks[n]):
                met = deck.intersection(tracks[n])
                for p in getattr(met, "geoms", [met]):
                    p = Point(p.x, p.y)
                    above = deck.interpolate(deck.project(p)).z - tracks[n].interpolate(tracks[n].project(p)).z
                    if LIFT_ABOVE_M < above < LIFT_BELOW_M:
                        spots.append((p.x, p.y, OVER_METRO_M - above))
    if not spots:
        return rows
    print(len(spots), "crossings with trains lifted")

    def lift(x, y, z):
        most = 0
        for u, v, up in spots:
            f = max(0, 1 - math.dist((x, y), (u, v)) / LIFT_FADE_M)
            most = max(most, up * f * f * (3 - 2 * f))
        return x, y, z + most

    out = []
    for row in rows:
        line = spots_of(row)
        if row[0] == ROAD and any(math.dist(p[:2], s[:2]) < 1500 for p in line for s in spots):
            fine = [line[0]]
            for a, b in zip(line, line[1:]):
                count = max(1, math.ceil(math.dist(a[:2], b[:2]) / 12))
                fine += [tuple(u + (v - u) * n / count for u, v in zip(a, b)) for n in range(1, count + 1)]
            lifted = [lift(*p) for p in fine]
            if any(b[2] - a[2] > 0.01 for a, b in zip(fine, lifted)):
                row = row_of(*row[:2], lifted)
        out.append(row)
    return out


ONTO_LAND_M = 3.5


EASY = 0.06


def ease(line):
    """No steeper than EASY towards a deck's ends, or than it has to be between them."""
    along = [0]
    for a, b in zip(line, line[1:]):
        along.append(along[-1] + math.dist(a[:2], b[:2]))
    first, last, length = line[0][2], line[-1][2], along[-1] or 1
    grade = max(EASY, 1.2 * abs(first - last) / length)
    out = []
    for (x, y, z), s in zip(line, along):
        for end, away in ((first, s), (last, length - s)):
            z = min(max(z, end - grade * away), end + grade * away)
        out.append((x, y, z))
    return out


def onto_land(line, height):
    """A deck that ends right at a wall goes on over its edge, as the ground slopes there."""
    for end, other in ((0, 1), (-1, -2)):
        (x, y, z), (u, v, _) = line[end], line[other]
        length = math.dist((x, y), (u, v)) or 1
        x, y = x + (x - u) / length * ONTO_LAND_M, y + (y - v) / length * ONTO_LAND_M
        spot = (x, y, max(z, height(x, y)))
        line = [spot, *line] if end == 0 else [*line, spot]
    return line


FADE_M = 70
# As steep as a deck gets on its way to a street that is higher or lower than it was.
STEEPEST = 0.045
# A deck and its street are never further apart than this, or it's the wrong street.
FAR_M = 9
SMALLEST_GAP_M, LONGEST_GAP_M = 6, 200


def spots_of(row):
    return [(*meters(row[i:i + 2]), row[i + 2]) for i in range(2, len(row), 3)]


def row_of(track, width, line):
    return [track, width, *(v for x, y, z in line for v in (*(round(d, 6) for d in degrees(x, y)), round(z, 2)))]


def cut(row):
    """A deck without what's too long of it."""
    split = TOO_LONG.get(tuple(row[-3:-1]))
    if not split:
        return row
    line = spots_of(row)
    path = LineString(line)
    return row_of(*row[:2], substring(path, 0, path.project(Point(meters(split)))).coords)


def way_out(line, end):
    """The direction a deck goes on in from one of its ends."""
    (x, y, _), (u, v, _) = (line[0], line[1]) if end == 0 else (line[-1], line[-2])
    length = math.hypot(x - u, y - v) or 1
    return (x - u) / length, (y - v) / length


def street_at(line, end, ground, width):
    """The height of the street that goes on from an end of a deck."""
    # A wide deck carries both sides of a street.
    own = width / 2 + 1 if width > 12 else 2.6
    (x, y, z), way = line[end], way_out(line, end)
    best = None
    for ahead in (3, 10):
        for away, up, there in ground.around((x + way[0] * ahead, y + way[1] * ahead), 9):
            # Right on the line even a street far above or below is its own.
            if abs(way[0] * there[0] + way[1] * there[1]) > 0.9 and abs(up - z) < (FAR_M if away < own else 5):
                best = min(best or (99, 0), (away + abs(up - z) / 5, up))
        if best:
            return best[1]
    return None


def right(row):
    """A deck with the heights of the one it is in KNOWN_HEIGHTS."""
    line = spots_of(row)
    for known in KNOWN_HEIGHTS:
        path = LineString([meters(p) for p in known])
        along = [path.project(Point(meters(p))) for p in known]
        on = [path.distance(Point(p[:2])) < 2 for p in line]
        if sum(on) > 2:
            return row_of(*row[:2], [(x, y, float(np.interp(path.project(Point(x, y)), along, [p[2] for p in known])) if here else z) for (x, y, z), here in zip(line, on)])
    return row


def meet(row, ground, old, decks):
    """Brings the ends of a deck to the street that goes on from there."""
    line = [list(p) for p in spots_of(row)]
    along = [0]
    for a, b in zip(line, line[1:]):
        along.append(along[-1] + math.dist(a[:2], b[:2]))
    if along[-1] < 5:
        return row
    was = [p[2] for p in line]
    for end in (0, -1):
        up = street_at(line, end, ground, row[1])
        if up is None:
            continue
        step = up + ABOVE_M - was[end]
        # A street so far below is another one if the bridge goes on in the next deck.
        if abs(step) > 5 and any(old[m] is not row and abs(z - was[end]) < 0.6 and away < abs(old[m][1]) / 2 + 3 for away, z, _, m in decks.around(line[end][:2], 12)):
            continue
        fade = min(max(FADE_M, abs(step) / STEEPEST), along[-1])
        for i, s in enumerate(along):
            away = s if end == 0 else along[-1] - s
            if away < fade:
                line[i][2] += step * (1 - away / fade)
    return row_of(*row[:2], line)


def join(rows, known, ground, ways):
    """Closes the gaps between the first decks, those `known` from elsewhere, where they are one bridge and don't go on as a street."""
    rows = [*map(right, rows[:known]), *rows[known:]]
    lines = [spots_of(row) for row in rows]
    decks, bridges = Near(), Near()
    for n, line in enumerate(lines):
        if rows[n][0] == ROAD:
            for spot, way in pieces(line, 4):
                decks.add(spot[:2], spot[2], way, n, spot[:2])
    paths = {number: [meters(p) for p in line] for number, (walk, _, line) in ways.items() if not walk}
    for number, path in paths.items():
        for spot, way in pieces(path, 4):
            bridges.add(spot, way, number)
    loose, steep = [], []
    for n, line in enumerate(lines):
        if n >= known or rows[n][0] != ROAD or len(line) < 2:
            continue
        for end in (0, -1):
            (x, y, z), way = line[end], way_out(line, end)
            if street_at(line, end, ground, rows[n][1]) is None and not any(
                    m != n and abs(up - z) < 0.5 and away < abs(rows[m][1]) / 2 + 3 and (u - x) * way[0] + (v - y) * way[1] > 1 for away, up, _, m, (u, v) in decks.around((x, y), 12)):
                on = min(((away, number) for away, there, number in bridges.around((x, y), 5) if abs(way[0] * there[0] + way[1] * there[1]) > 0.9), default=None)
                if not on:
                    # It ends in a tunnel's mouth, not on the rock above it.
                    if abs(z - line[(1, -2)[end]][2]) > 0.1 * math.dist(line[end][:2], line[(1, -2)[end]][:2]):
                        steep.append((n, end))
                    continue
                path = LineString(paths[on[1]])
                start = path.project(Point(x, y))
                ahead, behind = path.interpolate(min(path.length, start + 2)), path.interpolate(max(0, start - 2))
                sign = 1 if (ahead.x - behind.x) * way[0] + (ahead.y - behind.y) * way[1] > 0 else -1
                # The bridge has to go on.
                if (path.length - start if sign > 0 else start) > SMALLEST_GAP_M:
                    loose.append((n, end, way, path, start, sign))
    # Such an end was let down to the ground, where there is none: it stays level with the rest.
    for n, end, *_ in [*loose, *steep]:
        line, (first, second, third) = lines[n], (0, 1, 2) if end == 0 else (-1, -2, -3)
        if len(line) < 3:
            continue
        run = math.dist(line[second][:2], line[third][:2]) or 1
        slope = max(-STEEPEST, min(STEEPEST, (line[second][2] - line[third][2]) / run))
        line[first] = (*line[first][:2], line[second][2] + slope * math.dist(line[first][:2], line[second][:2]))
    made, done = [], set()
    for n, end, way, path, start, sign in loose:
        x, y, z = lines[n][end]
        if (n, end) in done:
            continue
        gap, goal = [(x, y)], None
        for s in range(4, LONGEST_GAP_M, 4):
            t = start + sign * s
            spot = path.interpolate(max(0, min(path.length, t)))
            gap.append((spot.x, spot.y))
            there = [(away, m) for away, up, other, m, _ in decks.around((spot.x, spot.y), 3) if m != n and abs(way[0] * other[0] + way[1] * other[1]) > 0.8]
            if there:
                other = lines[min(there)[1]]
                last = min((0, -1), key=lambda e: math.dist(other[e][:2], (spot.x, spot.y)))
                if math.dist(other[last][:2], (spot.x, spot.y)) < 12:
                    gap[-1], goal = other[last][:2], other[last][2]
                    done.add((min(there)[1], last))
                break
            if not 0 < t < path.length:
                street = ground.nearest((spot.x, spot.y), 6)
                goal = street[1] + ABOVE_M if street and abs(street[1] - z) < FAR_M else None
                break
        if goal is None:
            continue
        done.add((n, end))
        length = LineString(gap).length or 1
        far = [0]
        for a, b in zip(gap, gap[1:]):
            far.append(far[-1] + math.dist(a, b))
        made.append(row_of(ROAD, rows[n][1], [(u, v, z + (goal - z) * f / length) for (u, v), f in zip(gap, far)]))
    print(f"{len(loose)} loose ends, {len(steep)} steep, {len(made)} gaps closed")
    return [row_of(*row[:2], line) if any(n == k for k, *_ in [*loose, *steep]) else row for n, (row, line) in enumerate(zip(rows, lines))] + made
