"""Builds apps/web/src/data/streets.bin: the streets that the ground is laid level under
(see leveling.ts), and the middle of the city's bridges in bridges.json (see bridges.py),
its quays (quays.py), and the floor of the metro's cuttings under streets (cuttings.json), from OpenStreetMap. Run rebuilt.py and tracks.py before it. Needs numpy, shapely
and dwebp.

    python scripts/streets.py tiles/ roads-*.json bridges.json water-*.json

The JSON files are the same Overpass answers as for roads.py, and one with all ways in the
middle with both `bridge` and `highway`, and everything with man_made=bridge, and those of water.py. Every street around the city
is kept, and in its middle the service roads too, further out only the larger ones; bridges
and tunnels never touch the ground.

In the middle the streets come with their heights, from finer elevation tiles than the map
uses (Lantmäteriet's by way of Mapterhorn, kept in the folder given): with a height every
10 m, one in a street at the foot of a cliff is half cliff already.

The file is a list of whole numbers, each as a varint (7 bits a byte, lowest first): for
every street four times its number of points, plus two for a walk or a service road and one
if it has heights, then lon, lat and height in steps from the point before (zigzag: 0, -1,
1, -2 as 0, 1, 2, 3), counted in STEP degrees and meters.
"""
import collections
import json
import math
import pathlib
import subprocess
import sys
import urllib.error
import urllib.request

import numpy as np
import shapely
from shapely.geometry import LineString, mapping
from shapely.ops import unary_union

import bridges
import quays
import rebuilt
import tracks
import water

OUT = "apps/web/src/data/streets.bin"
BRIDGES = "apps/web/src/data/bridges.json"
CUTTINGS = "apps/web/src/data/cuttings.json"
QUAYS = "apps/web/src/data/quays.json"
STEP = (0.00004, 0.00002, 0.25)  # About 2 m; also in ground.worker.ts
CITY = (17.65, 59.1, 18.45, 59.55)
MIDDLE = (17.9, 59.26, 18.2, 59.39)
LARGE = {"motorway", "trunk", "primary", "secondary", "tertiary", "busway"}
SMALL = {"unclassified", "residential", "living_street", "pedestrian"}
STRAIGHT_M = 2.5
EVEN_M = 0.2
M = (56_800, 111_320)

ZOOM, SIZE = 14, 512
TILES = "https://tiles.mapterhorn.com"
PIECE_M = 8
ROUNDS = 12
# Side by side closer than this, two streets are at one height: a road's two directions.
BESIDE_M = 14
BESIDE_UP_M = 3
# The elevation model has no bridges, and its ground can fall away right where one begins.
ABUTMENT_M = (12, 30)
# Where it falls this steeply and far towards the bridge, the road is on a bank the model has beside it: within
# so many meters, from which steepness and drop on, and how the road slopes instead.
BANK_M, BANK_FALL, BANK_DROP_M, BANK_SLOPE = 70, 0.12, 4, 0.03


def simplify(line):
    """Leaves out points less than STRAIGHT_M off the line, and EVEN_M off its height (Douglas-Peucker)."""
    keep, parts = {0, len(line) - 1}, [(0, len(line) - 1)]
    while parts:
        a, b = parts.pop()
        ax, ay = line[a][0] * M[0], line[a][1] * M[1]
        dx, dy = line[b][0] * M[0] - ax, line[b][1] * M[1] - ay
        length = math.hypot(dx, dy)
        most, at = 0, 0
        for i in range(a + 1, b):
            px, py = line[i][0] * M[0] - ax, line[i][1] * M[1] - ay
            off = (abs(px * dy - py * dx) / length if length else math.hypot(px, py)) / STRAIGHT_M
            if len(line[i]) == 3:
                share = min(1, max(0, (px * dx + py * dy) / length**2)) if length else 0
                off = max(off, abs(line[i][2] - line[a][2] - (line[b][2] - line[a][2]) * share) / EVEN_M)
            if off > most:
                most, at = off, i
        if most > 1:
            keep.add(at)
            parts += [(a, at), (at, b)]
    return [line[i] for i in sorted(keep)]


def heights_from(folder):
    """The height at a point, from tiles fetched once."""
    tiles = {}

    def tile(x, y):
        path = pathlib.Path(folder) / f"{ZOOM}-{x}-{y}.webp"
        if not path.exists():
            request = urllib.request.Request(f"{TILES}/{ZOOM}/{x}/{y}.webp", headers={"User-Agent": "map-script/1.0"})
            try:
                path.write_bytes(urllib.request.urlopen(request, timeout=30).read())
            except urllib.error.HTTPError as error:
                if error.code != 404:
                    raise
                path.write_bytes(b"")
        if not path.stat().st_size:
            return np.zeros((SIZE, SIZE))
        ppm = subprocess.run(["dwebp", "-quiet", "-ppm", str(path), "-o", "-"], capture_output=True, check=True).stdout
        rgb = np.frombuffer(ppm[-SIZE * SIZE * 3:], np.uint8).reshape(SIZE, SIZE, 3).astype(float)
        return rgb[..., 0] * 256 + rgb[..., 1] + rgb[..., 2] / 256 - 32768

    def pixel(x, y):
        key = (x // SIZE, y // SIZE)
        if key not in tiles:
            tiles[key] = tile(*key)
        return tiles[key][y % SIZE, x % SIZE]

    def height(lon, lat):
        world = 2**ZOOM * SIZE
        x = (lon / 360 + 0.5) * world
        y = (0.5 - math.asinh(math.tan(math.radians(lat))) / (2 * math.pi)) * world
        near = [pixel(int(x) + i, int(y) + j) for i in (-1, 0, 1) for j in (-1, 0, 1)]
        return max(0.0, sorted(near)[4])

    return height


def with_rebuilt(height):
    """The elevation model where the ground hasn't been rebuilt."""
    height_rebuilt = rebuilt.read()

    def right(lon, lat):
        up, share = height_rebuilt(lon, lat, 1)
        return up * share + height(lon, lat) * (1 - share) if share else height(lon, lat)

    return right


def with_heights(streets, height, bridge_ends):
    """Adds the ground's height along the streets, evened out along them and across their junctions."""
    points, index, lines = [], {}, []
    links = collections.defaultdict(set)
    for line in streets:
        numbers = []
        for i, (lon, lat) in enumerate(line):
            before = line[i - 1] if i else (lon, lat)
            pieces = max(1, math.ceil(math.hypot((lon - before[0]) * M[0], (lat - before[1]) * M[1]) / PIECE_M))
            for n in range(1, pieces + 1):
                point = (before[0] + (lon - before[0]) * n / pieces, before[1] + (lat - before[1]) * n / pieces)
                key = (round(point[0], 7), round(point[1], 7))
                if key not in index:
                    index[key] = len(points)
                    points.append(point)
                if not numbers or numbers[-1] != index[key]:
                    numbers.append(index[key])
        for a, b in zip(numbers, numbers[1:]):
            links[a].add(b)
            links[b].add(a)
        lines.append(numbers)
    found = np.array([height(*point) for point in points])
    for end in (index[k] for k in bridge_ends if k in index):
        away = {end: 0.0}
        for i in (queue := [end]):
            for j in links[i]:
                step = away[i] + math.hypot((points[i][0] - points[j][0]) * M[0], (points[i][1] - points[j][1]) * M[1])
                if j not in away and step < BANK_M:
                    away[j] = step
                    queue.append(j)
        steep = [(found[i], d) for i, d in away.items() if found[i] - found[end] > max(BANK_DROP_M, BANK_FALL * d)]
        if steep:
            top, far = max(steep)
            for i, d in away.items():
                if d < far:
                    found[i] = max(found[i], top - BANK_SLOPE * (far - d))
            continue
        further = sorted(found[i] for i, d in away.items() if ABUTMENT_M[0] <= d < ABUTMENT_M[1])
        if further:
            for i, d in away.items():
                if d < ABUTMENT_M[0]:
                    found[i] = max(found[i], further[len(further) // 2] - 0.5)

    cells = collections.defaultdict(list)
    meters = [(lon * M[0], lat * M[1]) for lon, lat in points]
    for i, (x, y) in enumerate(meters):
        cells[int(x // BESIDE_M), int(y // BESIDE_M)].append(i)
    for i, (x, y) in enumerate(meters):
        column, row = int(x // BESIDE_M), int(y // BESIDE_M)
        for j in (j for a in (-1, 0, 1) for b in (-1, 0, 1) for j in cells.get((column + a, row + b), ())):
            if j > i and math.dist(meters[i], meters[j]) < BESIDE_M and abs(found[i] - found[j]) < BESIDE_UP_M:
                links[i].add(j)
                links[j].add(i)

    ends = np.array([(a, b) for a, others in links.items() for b in others])
    count = np.bincount(ends[:, 0], minlength=len(points))
    even = found.copy()
    for _ in range(ROUNDS):
        around = np.bincount(ends[:, 0], even[ends[:, 1]], len(points)) / np.maximum(count, 1)
        even = np.where(count > 0, found * 0.15 + even * 0.25 + around * 0.6, found)
    # The rebuilt ground is even already.
    height_rebuilt = rebuilt.read()
    for i, point in enumerate(points):
        up, share = height_rebuilt(*point, 1)
        even[i] += (up - even[i]) * share
    return [[(*points[i], even[i]) for i in numbers] for numbers in lines]


def within(line, box):
    return box[0] < line[0][0] < box[2] and box[1] < line[0][1] < box[3]


def main(folder, *files):
    middle, streets, seen, elements, bridge_ends = [], [], set(), {}, set()
    height = with_rebuilt(heights_from(folder))
    with open(BRIDGES) as f:
        old = json.load(f)
    found = {(e["type"], e["id"]): e for name in files for e in json.load(open(name))["elements"]}
    ways, floors = tracks.streets_over([e for (kind, _), e in found.items() if kind == "way" and "geometry" in e], old, height)
    # Under those streets the map still draws them, on the floor of the cutting: this covers it.
    floor = unary_union([LineString(path).buffer(14, cap_style="flat") for path in floors]).buffer(-7).simplify(0.5)
    with open(CUTTINGS, "w") as f:
        json.dump({"type": "Feature", "properties": {}, "geometry": mapping(shapely.set_precision(shapely.transform(floor, lambda xy: xy / M), 1e-6))}, f, separators=(",", ":"))
        f.write("\n")
    # The streets that meet a bridge over the metro have to come up to it, wherever it is.
    is_over = bridges.over_tracks(old)
    up_to = set()
    for way in ways:
        line = [(p["lon"], p["lat"]) for p in way["geometry"]]
        if "highway" in way.get("tags", {}) and way["tags"].get("bridge", "no") != "no" and len(line) > 1 and is_over(line):
            up_to |= {bridges.key(line[0]), bridges.key(line[-1])}
    others = [e for (kind, _), e in found.items() if kind != "way" or "geometry" not in e]
    for part in (ways, others):
        for way in part:
            tags = way.get("tags", {})
            if tags.get("bridge", "no") != "no" or tags.get("man_made") == "bridge":
                if way["type"] == "way" or "members" in way:
                    elements[way["type"], way["id"]] = way
                if "highway" in tags and "geometry" in way:
                    bridge_ends |= {(round(way["geometry"][i]["lon"], 7), round(way["geometry"][i]["lat"], 7)) for i in (0, -1)}
            if way["id"] in seen or "geometry" not in way:
                continue
            seen.add(way["id"])
            kind = tags.get("highway", "").replace("_link", "")
            if tags.get("bridge", "no") != "no" or tags.get("tunnel", "no") != "no" or tags.get("area") == "yes":
                continue
            line = [(p["lon"], p["lat"]) for p in way["geometry"]]
            minor = kind in ("service", "pedestrian")
            serves = kind == "service" and tags.get("service") not in ("driveway", "parking_aisle")
            if (within(line, MIDDLE) or any(bridges.key(p) in up_to for p in line)) and (kind in LARGE or kind in SMALL or serves):
                middle.append((minor, line))
            elif kind in LARGE or kind in SMALL and within(line, CITY):
                streets.append((minor, line))
    raised = with_heights([line for _, line in middle], height, bridge_ends)
    decks, stubs = bridges.build(elements.values(), raised, old, height, MIDDLE)
    with open(BRIDGES, "w") as f:
        json.dump(decks, f, separators=(",", ":"))
        f.write("\n")
    with open(QUAYS, "w") as f:
        json.dump(quays.build(*water.shores(files), raised, water.MIDDLE, bridges.Near, bridges.meters, bridges.degrees, bridges.pieces), f, separators=(",", ":"))
        f.write("\n")
    middle += [(True, None)] * len(stubs)
    raised += [[(*a, up), (*b, up)] for a, b, up in stubs]
    streets += [(minor, line) for (minor, _), line in zip(middle, raised)]
    streets = [(minor, [tuple(round(v / s) for v, s in zip(point, STEP)) for point in simplify(line)]) for minor, line in streets]
    # Neighbors after each other: shorter steps, and the file packs better.
    streets.sort(key=lambda s: (s[1][0][1] // 500, s[1][0][0]))
    out, last = bytearray(), [0, 0, 0]

    def put(number):
        while number > 127:
            out.append(number & 127 | 128)
            number >>= 7
        out.append(number)

    for minor, street in streets:
        put(len(street) * 4 + minor * 2 + (len(street[0]) == 3))
        for point in street:
            for n, value in enumerate(point):
                step = value - last[n]
                put(step * 2 if step >= 0 else -step * 2 - 1)
                last[n] = value
    with open(OUT, "wb") as f:
        f.write(out)
    print(len(streets), "streets,", sum(len(street) for _, street in streets), "points,", len(out) // 1000, "kB")


if __name__ == "__main__":
    main(*sys.argv[1:])
