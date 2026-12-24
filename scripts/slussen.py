"""The ground at Slussen, which the elevation model still has as the pit it was when the new
Slussen was built: apps/web/src/data/slussen.bin has a height every 2.4 m, and slussen.json
the walls between its levels. Run it before streets.py, which takes the streets' heights from
it. Needs numpy, shapely and dwebp.

    python scripts/slussen.py tiles/ water-*.json

Places are in meters east and north of ORIGIN, after OpenStreetMap; the heights are worked
out from the streets around it, the stairs' steps in OpenStreetMap and the bridge's deck.
Every level is a zone of its own, evened out between the places in it whose height is known,
so that there is a sheer wall where two of them meet. `tiles/` is streets.py's folder.

The file is a list of whole numbers, each as a varint (7 bits a byte, lowest first): the first
column and row and the size of the grid, in samples of tiles at zoom 14 from the world's
northwest corner; then for every row how many samples lie outside it, inside it and so on by
turns; then the two ends of SEA as samples from that corner; then the heights inside, each as its step from the one before in STEP_M (zigzag).
"""
import json
import math
import sys

import numpy as np
import shapely
from shapely.geometry import LineString, Polygon

OUT = "apps/web/src/data/slussen"
ORIGIN = (18.0688, 59.3192)
M = (56_800, 111_320)
WORLD = 2**14 * 512
STEP_M = 0.05

REGION = Polygon([
    (50, 246), (50, 163), (72, 150), (74, 128), (140, 118), (150, 98), (212, 92), (212, 60), (222, 28), (233, 26),
    (241, 16), (252, 12), (282, -3), (312, -11), (338, -15), (347, 30), (345, 60), (352, 118), (352, 340), (318, 345), (300, 316), (270, 312), (232, 326),
    (205, 334), (186, 348), (140, 348),
])

# The metro's four tracks come out of the square's side here; the ground is taken away under the roof (stations.ts).
MOUTH = [(92.6, 173.7), (114, 190.9), (122, 181), (100.6, 163.8)]

# The water is the sea's east of this line, and Mälaren's west of it: the gates on Mälaren's side.
SEA = [(182, 240), (201, 293)]

# From the lowest to the highest; a later one lies on those before. Places not in any are the quays.
SQUARE = [
    (40, 0), (40, 163), (66.7, 163.8), (62.4, 180.9), (94.1, 174.8), (102, 181), (112.3, 189.3), (114.4, 191), (110, 203.4), (116, 204), (118, 199),
    (138, 190), (160, 181), (161, 173), (166, 137), (175, 137), (176, 169), (200, 160), (214, 151),
    (226.3, 148.8), (224.9, 145.9), (229.2, 143.9), (232, 142.3), (237, 140), (255, 131), (259, 129), (264, 127), (266.2, 125.8),
    (257.5, 117.8), (237.5, 109.2), (230.2, 104.9), (224, 101), (219.5, 92), (217, 90), (222, 62), (241, 58), (241, 30), (236, 0),
]
ZONES = {
    "slussplan": [(285.5, 272.8), (325.5, 255.3), (336, 294), (349, 345), (349, 420), (300, 420), (300, 300), (287, 292)],
    "terrace": [(116, 202), (124, 207.5), (138, 197.5), (162, 188), (167, 174), (175, 172), (183, 176), (220, 159), (226.3, 148.8), (214, 151), (200, 160),
                (176, 169), (175, 137), (166, 137), (161, 173), (160, 181), (138, 190), (118, 199)],
    "steps": [(167, 174), (162, 188), (163, 192.5), (178, 186.5), (183, 176), (175, 172)],
    "square": SQUARE,
    "mouth": MOUTH,
    # Under KF-huset, which stands against the rock: Mapbox levels the ground under it to what it is on average.
    "store": [(236, 49), (236, 25), (252, 12), (282, -3), (312, -11), (338, -15), (347, 30), (300, 38), (276, 43)],
}
QUAY = "quay"

# Where the elevation model is right, and for which heights.
KNOWN = {
    "square": [([(40, 100), (40, 143), (126, 143), (140, 123), (180, 114), (205, 110), (212, 95), (221, 95), (226, 60), (234, 28), (210, 0), (40, 0)], 11.8, 15.6)],
    QUAY: [
        ([(262, 45), (258, 112), (285, 112), (400, 60), (400, 25), (300, 35)], 1.8, 3.6),
        ([(30, 190), (30, 225), (108, 222), (108, 196)], 1.8, 3),
        ([(190, 303), (190, 350), (300, 350), (300, 306)], 1.5, 5.4),
    ],
    "slussplan": [([(303, 296), (303, 420), (328, 420), (326, 296)], 2.4, 5)],
}

# Heights along lines, with half their width: streets, stairs and quays.
PINS = {
    "square": [
        (4, [(94, 84, 14.3), (115, 93, 14), (150, 101, 13.6), (177, 107, 13.2), (197, 111, 13), (214, 113, 12.6), (230, 114.5, 12), (247, 119.5, 11), (258, 128, 10)]),
        (3, [(197, 111, 13), (211, 119.5, 12.4), (230, 127, 11.2), (236, 135, 10.4), (237, 140, 10)]),
        (3, [(193, 115, 13), (213, 125, 12.2), (230, 133, 11), (236, 140, 10)]),
        (1, [(226, 147, 10), (232, 142, 10), (264, 126.5, 10)]),
        (2, [(145, 123, 13.6), (174, 131, 13.2), (201, 133, 12.6), (210, 137, 12), (222, 141, 10.7), (227, 145, 10)]),
        (2, [(140, 116, 13.8), (128, 168, 13.2), (115, 190, 13), (113, 199, 13)]),
        (1, [(64, 178, 13.4), (92, 172, 13.2), (110, 158, 13.4), (120, 176, 13.1)]),
        (1, [(160, 180, 13), (140, 188, 13), (119, 198, 13)]), (1, [(166, 138, 13.1), (174, 138, 13.1)]),
        (1, [(178, 166, 13), (212, 149, 12)]), (2, [(162, 140, 13.2), (155, 165, 13.1)]), (2, [(180, 138, 13.1), (200, 146, 12.8)]),
        (1, [(238, 111, 12), (256, 118.5, 10.8)]), (2, [(214, 108, 12.8), (222, 92, 12.8)]), (2, [(225, 54, 12.9), (239, 54, 12.9), (239, 32, 12.9)]),
    ],
    "terrace": [
        (3, [(120, 203.5, 2.6), (124, 202, 3), (138, 194, 7), (158, 186, 7), (163, 179, 7), (165, 172.5, 7), (186, 172, 7), (201, 162, 7)]),
        (1, [(163, 171, 7), (178, 171, 7)]), (1, [(163, 137.5, 13), (178, 137.5, 13)]), (1, [(163, 154, 10), (178, 154, 10)]),
        (2, [(215, 153, 10), (226, 147, 10)]),
    ],
    "steps": [(1, [(166, 174, 7), (171, 172.5, 7), (184, 177, 7)]), (1, [(162, 190, 2.5), (170, 191, 2.5), (180, 187, 2.5)])],
    "mouth": [(9, [(103, 182, 6.7), (111, 172, 6.7)])],
    QUAY: [
        (3, [(50, 224, 2.5), (92, 225, 2.4), (129, 215, 2.4), (167, 197, 2.4), (200, 182, 2.4), (277, 146, 2.3), (340, 115, 2.3)]),
        (3, [(72, 200, 2.4), (100, 197, 2.4)]), (2, [(60, 186, 2.6), (92, 181, 2.6)]), (2, [(126, 212, 2.4), (166, 193, 2.4), (186, 181, 2.4), (228, 157, 2.4)]),
        (4, [(262, 119, 2.5), (283, 118, 2.4), (304, 119, 2.4), (345, 101, 2.6)]),
        (3, [(167, 197, 2.4), (189, 242, 2.4), (212, 291, 2.4)]), (3, [(240, 175, 2.4), (264, 225, 2.4), (277, 258, 2.4)]),
        (3, [(296, 183, 2.3), (322, 240, 2.3), (333, 266, 2.2), (359, 331, 2.2)]),
        (3, [(212, 291, 2.4), (277, 261, 2.4), (322, 240, 2.3)]), (3, [(212, 291, 2.4), (199, 298, 2.4), (182, 318, 2.3), (165, 330, 2.2), (142, 344, 2)]),
        (3, [(285, 288, 4.9), (252, 301, 4.9), (219, 313, 4.9), (205, 322, 4.4)]), (2, [(283, 305, 4.5), (250, 317, 4.9)]),
        (2, [(233, 100, 2.4), (252, 108, 2.4)]), (3, [(246, 66, 2.4), (246, 88, 2.4), (262, 78, 2.4)]),
    ],
    "store": [(2, [(236, 47, 3), (275, 40, 3), (345, 28, 3), (320, 0, 3), (260, 20, 3)])],
    "slussplan": [
        (3, [(289, 271, 5.25), (293, 285, 5), (300, 286, 4.9), (303, 297, 4.4)]), (3, [(296, 268, 5.25), (300, 286, 4.9), (321, 283, 4.7)]),
        (3, [(314, 260, 5.25), (321, 283, 4.7), (326, 304, 4), (334, 332, 3)]), (2, [(288, 272, 5.25), (324, 256, 5.25)]), (2, [(324, 258, 5.2), (331, 290, 4.5)]),
    ],
}

# The walls between the levels: the line along each, with the lower ground on its left.
WALLS = [
    [(66.7, 163.8), (62.4, 180.9), (94.1, 174.8)],
    [(112.3, 189.3), (114.4, 191), (110, 203.4), (116, 204)],
    [(118, 199), (138, 190), (160, 181), (161, 173)],
    [(124, 207.5), (138, 197.5), (162, 188)],
    [(183, 176), (220, 159), (226.3, 148.8)],
    [(176, 169), (200, 160), (214, 151), (226.3, 148.8)],
    [(226.3, 148.8), (224.9, 145.9)],
    [(224.9, 145.9), (237, 140), (255, 131), (266.2, 125.8)],
    [(266.2, 125.8), (257.5, 117.8), (237.5, 109.2), (230.2, 104.9), (224, 101), (219.5, 92), (217, 90), (222, 62), (241, 58), (241, 47)],
    [(344, 330), (336, 294), (325.5, 255.3)],
    [(325.5, 255.3), (285.5, 272.8)],
    [(285.5, 272.8), (287, 292)],
]
# Where Guldbron's deck lies on them.
ABUTMENTS = LineString([(226.3, 148.8), (266.2, 125.8)]), LineString([(325.5, 255.3), (285.5, 272.8)])
WALL_EVERY_M = 4
# Lower than this a wall is only a curb.
LOWEST_WALL_M = 0.7
# Walls stand this far out on the lower side and are this thick, or the slope between two samples would show.
WALL_OUT_M, WALL_THICK_M = 3.2, 5.8
# The same for the quays' edges, which stand at the shoreline.
QUAY_THICK_M = 5.5
SHORTEST_QUAY_M = 6


def degrees(x, y):
    return ORIGIN[0] + x / M[0], ORIGIN[1] + y / M[1]


def meters(lon, lat):
    return (lon - ORIGIN[0]) * M[0], (lat - ORIGIN[1]) * M[1]


def sample_of(lon, lat):
    return (lon / 360 + 0.5) * WORLD, (0.5 - math.asinh(math.tan(math.radians(lat))) / (2 * math.pi)) * WORLD


def varint(out, number):
    while number > 127:
        out.append(number & 127 | 128)
        number >>= 7
    out.append(number)


def even_out(heights, zone, fixed, passes):
    """Every place that isn't fixed becomes the mean of its neighbors in the zone."""
    inside = zone.astype(float)
    count = np.zeros_like(heights)
    for axis, step in ((0, 1), (0, -1), (1, 1), (1, -1)):
        count += np.roll(inside, step, axis)
    free = zone & ~fixed & (count > 0)
    for _ in range(passes):
        around = np.zeros_like(heights)
        for axis, step in ((0, 1), (0, -1), (1, 1), (1, -1)):
            around += np.roll(heights * inside, step, axis)
        heights = np.where(free, around / np.maximum(count, 1), heights)
    return heights


def build(folder):
    """The grid: its place, which samples are in the region, and their heights."""
    import streets
    dem = streets.heights_from(folder)
    west, south, east, north = REGION.bounds
    left, top = (math.floor(v) for v in sample_of(*degrees(west, north)))
    right, bottom = (math.ceil(v) for v in sample_of(*degrees(east, south)))
    columns, rows = right - left, bottom - top
    lon = ((left + np.arange(columns)) / WORLD - 0.5) * 360
    lat = np.degrees(np.arctan(np.sinh((0.5 - (top + np.arange(rows)) / WORLD) * 2 * np.pi)))
    x, y = np.meshgrid((lon - ORIGIN[0]) * M[0], (lat - ORIGIN[1]) * M[1])
    inside = lambda ring: shapely.contains_xy(Polygon(ring), x, y)

    zone = np.full(x.shape, QUAY, dtype=object)
    for name, ring in ZONES.items():
        zone[inside(ring)] = name
    heights = np.zeros(x.shape)
    for name in [QUAY, *ZONES]:
        there = zone == name
        pinned, start = np.zeros(x.shape, bool), np.full(x.shape, np.nan)
        for ring, low, high in KNOWN.get(name, []):
            for i, j in zip(*np.nonzero(there & inside(ring))):
                up = dem(lon[j], lat[i])
                if low < up < high:
                    start[i, j], pinned[i, j] = up, True
        spots = shapely.points(x[there], y[there])
        for half, line in PINS.get(name, []):
            path = LineString([p[:2] for p in line])
            along = [path.project(shapely.Point(p[:2])) for p in line]
            on = shapely.line_locate_point(path, spots)
            close = shapely.distance(path, spots) <= half
            places = np.argwhere(there)[close]
            start[places[:, 0], places[:, 1]] = np.interp(on[close], along, [p[2] for p in line])
            pinned[places[:, 0], places[:, 1]] = True
        # Everything else begins as high as the nearest place that's known.
        known = np.argwhere(pinned)
        for i, j in np.argwhere(there & ~pinned):
            near = known[np.argmin(((known - (i, j)) ** 2).sum(axis=1))]
            start[i, j] = start[near[0], near[1]]
        start = even_out(np.nan_to_num(start), there, pinned, 600)
        # Streets and quays have no edges either.
        start = even_out(start, there, np.zeros_like(there), 2)
        heights[there] = start[there]
    return (left, top), shapely.contains_xy(REGION, x, y), heights


def write(corner, region, heights):
    out = bytearray()
    for number in (*corner, *region.shape[::-1]):
        varint(out, number)
    for row in region:
        turns = np.flatnonzero(np.diff(np.r_[False, row].astype(np.int8)))
        varint(out, len(turns))
        for step in np.diff(np.r_[0, turns]):
            varint(out, int(step))
    for place in SEA:
        for value, first in zip(sample_of(*degrees(*place)), corner):
            varint(out, round(value) - first)
    last = 0
    for value in np.round(heights[region] / STEP_M).astype(int):
        step = int(value) - last
        varint(out, step * 2 if step >= 0 else -step * 2 - 1)
        last = int(value)
    with open(f"{OUT}.bin", "wb") as f:
        f.write(out)
    print(f"{region.shape[1]} x {region.shape[0]}, {len(out) // 1000} kB, {heights[region].min():.1f} to {heights[region].max():.1f} m")


def read():
    """
    The height at a place and how much it counts, from 0 outside the region to 1 well inside it.
    With a reach, it's that on top of a wall within that many samples: a street can end right at one.
    """
    data = iter(open(f"{OUT}.bin", "rb").read())

    def number():
        value, shift = 0, 0
        while True:
            byte = next(data)
            value |= (byte & 127) << shift
            if byte < 128:
                return value
            shift += 7

    left, top, columns, rows = (number() for _ in range(4))
    region = np.zeros((rows, columns), bool)
    for row in region:
        turns = np.cumsum([number() for _ in range(number())]).tolist()
        for start, end in zip(turns[::2], [*turns[1::2], columns]):
            row[start:end] = True
    for _ in range(4):
        number()
    steps = [number() for _ in range(int(region.sum()))]
    heights = np.zeros(region.shape)
    heights[region] = np.cumsum([(n >> 1) ^ -(n & 1) for n in steps]) * STEP_M

    def height(lon, lat, reach=0):
        x, y = sample_of(lon, lat)
        column, row = round(x - left), round(y - top)
        if not (0 <= row < rows and 0 <= column < columns and region[row, column]):
            return 0, 0
        away = REGION.exterior.distance(shapely.Point(meters(lon, lat)))
        up = heights[row, column]
        near = heights[max(0, row - reach):row + reach + 1, max(0, column - reach):column + reach + 1]
        return min(near[near > up + 2], default=up), min(1, away / 8)

    return height


def along(line, step):
    """Points along a line, with the direction to its left there."""
    path = LineString(line)
    count = max(1, math.ceil(path.length / step))
    places = sorted({*(path.length * n / count for n in range(count + 1)), *(path.project(shapely.Point(p)) for p in line)})
    for s in places:
        a, b = path.interpolate(max(0, s - 0.6)), path.interpolate(min(path.length, s + 0.6))
        length = math.hypot(b.x - a.x, b.y - a.y) or 1
        spot = path.interpolate(s)
        yield (spot.x, spot.y), ((a.y - b.y) / length, (b.x - a.x) / length)


def walls(height):
    """The walls between the levels, and those under a bridge's end: lists of lon, lat in front, lon, lat behind, top and foot."""
    out, under = [], []
    at = lambda x, y: height(*degrees(x, y))[0]
    for line in WALLS:
        run = []
        for (x, y), (out_x, out_y) in along(line, WALL_EVERY_M):
            high = max(at(x - out_x * d, y - out_y * d) for d in (2, 3.5))
            low = min(at(x + out_x * d, y + out_y * d) for d in (3, 4.5))
            if high - low < LOWEST_WALL_M:
                if len(run) > 1:
                    out.append(run)
                run = []
                continue
            front = degrees(x + out_x * WALL_OUT_M, y + out_y * WALL_OUT_M)
            back = degrees(x + out_x * (WALL_OUT_M - WALL_THICK_M), y + out_y * (WALL_OUT_M - WALL_THICK_M))
            run.append((*front, *back, high + 0.1, low - 0.6))
        if len(run) < 2:
            continue
        if any(all(end.distance(shapely.Point(p)) < 6 for p in line) for end in ABUTMENTS):
            under.append([(*row[:4], row[4] - 0.8, row[5]) for row in run])
        else:
            out.append(run)
    return out, under


def shores(height, files):
    """The quays' edges, from the shorelines, in the same way."""
    import water
    coast, lakes = water.read(files)
    west, south, east, north = REGION.bounds
    (left, top), (right, bottom) = degrees(west, north), degrees(east, south)
    # Which side the water is on takes a finer look: the lock is only 10 m wide.
    finer = 4
    wet, column, row = water.water_in((left, bottom, right, top), 4 * finer, coast, lakes, bytearray(), slack=0)
    def is_water(x, y):
        u, v = sample_of(*degrees(x, y))
        i, j = round(v * finer) - row, round(u * finer) - column
        return 0 <= i < wet.shape[0] and 0 <= j < wet.shape[1] and bool(wet[i, j])
    lines = [LineString([meters(p["lon"], p["lat"]) for p in line]) for line in [*coast, *(line for lake in lakes for line in lake)] if len(line) > 1]
    shore = shapely.line_merge(shapely.unary_union([line for line in lines if line.intersects(REGION)]))
    out = []
    for part in shapely.get_parts(shore.intersection(REGION.buffer(-2))):
        if part.geom_type != "LineString" or part.length < SHORTEST_QUAY_M:
            continue
        run = []
        for (x, y), (out_x, out_y) in [*along(part.simplify(0.4).coords, 3), ((0, 0), (0, 0))]:
            sides = [is_water(x + out_x * d, y + out_y * d) for d in (1.5, -1.5)]
            if sides[0] == sides[1]:
                if len(run) > 1:
                    out.append(run)
                run = []
                continue
            in_x, in_y = (-out_x, -out_y) if sides[0] else (out_x, out_y)
            # On a narrow pier only to its middle.
            wide = next((d / 2 for d in np.arange(2, 2 * QUAY_THICK_M, 0.5) if is_water(x + in_x * d, y + in_y * d)), QUAY_THICK_M)
            land = height(*degrees(x + in_x * min(3, wide), y + in_y * min(3, wide)))[0]
            run.append((*degrees(x, y), *degrees(x + in_x * wide, y + in_y * wide), land + 0.1, -1.0))
    return out


def main(folder, *files):
    write(*build(folder))
    height = read()
    rounded = lambda runs: [[round(v, 2 if n > 3 else 6) for row in run for n, v in enumerate(row)] for run in runs]
    between, under = walls(height)
    found = {"walls": rounded(between), "abutments": rounded(under), "quays": rounded(shores(height, files))}
    with open(f"{OUT}.json", "w") as f:
        json.dump(found, f, separators=(",", ":"))
        f.write("\n")
    print({name: (len(runs), sum(len(run) // 6 for run in runs)) for name, runs in found.items()})


if __name__ == "__main__":
    main(*sys.argv[1:])
