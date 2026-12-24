"""The ground where the elevation model or the map's grid is too coarse for the levels there are:
Slussen (slussen.py), the palace and Riksdagen (slottet.py) and Sergels torg (sergel.py). In
apps/web/src/data, rebuilt.bin has a height every 2.4 m, and rebuilt.json the walls between the
levels, the stairs and the rest that stands there. Run it before streets.py, which takes the
streets' heights from it. Needs numpy, shapely and dwebp.

    python scripts/rebuilt.py tiles/ water-*.json

A place is a file with its measures, in meters east and north of its ORIGIN. Every level is a
zone of its own, evened out between the spots in it whose height is known, so that there is a
sheer wall where two of them meet:

    REGION     what is rebuilt
    ZONES      the levels, from the lowest to the highest; a later one lies on those before
    BASE       the zone of everything else
    KNOWN      where the elevation model is right in a zone, and for which heights
    MODEL      zones that are the model's own, for which heights, but not near their edges
    SKIP       where it's wrong all the same
    PADS       houses that stand on one level: their outlines, and the height
    PINS       heights along lines, with half their width: streets, stairs and quays
    WALLS      the line along each wall between two levels
    ABUTMENTS  those of them where a bridge's deck lies on top
    OPEN       those with stairs or a ramp up to them, and no railing
    FRONTS     those with shops behind glass
    WALL_OUT   how far out on the lower side the walls stand
    SEA        the water is the sea's east of this line, and Mälaren's west of it
    THIN       zones whose quays have only a coping of stone
    STEPS      stairs and ramps: a line from the foot up, half its width, steps, and the heights if known
    ROADS      streets that go on over a quay's paving: a line with heights and half the width at each point
    LANDINGS   level paving with walls around it, and its height
    FLOOR      a floor in black and white, and the direction of its rows
    FACADE     a glass front on a house: a line, its height and its floors

`tiles/` is streets.py's folder.

rebuilt.bin is a list of whole numbers, each as a varint (7 bits a byte, lowest first). For each
place: the first column and row and the size of its grid, in samples of tiles at zoom 14 from the
world's northwest corner; then for every row how many samples lie outside it, inside it and so on
by turns; then the two ends of SEA as samples from that corner, or zeros; then the heights inside,
each as its step from the one before in STEP_M (zigzag).
"""
import json
import math
import sys

import numpy as np
import shapely
from shapely.affinity import rotate
from shapely.geometry import LineString, Polygon

import sergel
import slottet
import slussen

SITES = (slussen, slottet, sergel)
OUT = "apps/web/src/data/rebuilt"
M = (56_800, 111_320)
WORLD = 2**14 * 512
STEP_M = 0.05

# This near a zone's edge or the water, the model's height is partly the other side's.
EDGE_M = 3.4
WATER_BELOW = 1.2
WALL_EVERY_M = 4
# Lower than this a wall is only a curb.
LOWEST_WALL_M = 0.7
# Walls stand this far out on the lower side and are this thick, or the slope between two samples would show.
WALL_OUT_M, WALL_THICK_M = 3.2, 5.8
# The same for the quays' edges, which stand at the shoreline.
QUAY_THICK_M, COPING_M = 5.5, 1.2
SHORTEST_QUAY_M = 6
# The level under a house reaches this far out from it, and the ground above goes down to it this steeply.
PAD_M, PAD_SLOPE = 2.4, 0.2
# Stairs take the height of what's this far beyond their top.
TOP_M = 5
# The triangles on the floor of Sergels torg, and how far over the ground they lie.
TRIANGLE_M, FLOOR_UP_M = 4.2, 0.15


def degrees(site, x, y):
    return site.ORIGIN[0] + x / M[0], site.ORIGIN[1] + y / M[1]


def meters(site, lon, lat):
    return (lon - site.ORIGIN[0]) * M[0], (lat - site.ORIGIN[1]) * M[1]


def sample_of(lon, lat):
    return (lon / 360 + 0.5) * WORLD, (0.5 - math.asinh(math.tan(math.radians(lat))) / (2 * math.pi)) * WORLD


def outline(site):
    """A place's region in degrees."""
    return Polygon([degrees(site, *p) for p in site.REGION.exterior.coords])


def houses(site):
    """The outline of the houses on each of the PADS, and its height."""
    return [(shapely.unary_union([Polygon(ring) for ring in rings]), height) for rings, height in getattr(site, "PADS", [])]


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


def grown(mask, reach):
    """A mask with everything within so many samples of it."""
    out = mask.copy()
    for i in range(-math.ceil(reach), math.ceil(reach) + 1):
        for j in range(-math.ceil(reach), math.ceil(reach) + 1):
            if math.hypot(i, j) <= reach:
                out |= np.roll(mask, (i, j), (0, 1))
    return out


def build(site, dem):
    """The grid: its place, which samples are in the region, and their heights."""
    west, south, east, north = site.REGION.bounds
    left, top = (math.floor(v) for v in sample_of(*degrees(site, west, north)))
    right, bottom = (math.ceil(v) for v in sample_of(*degrees(site, east, south)))
    columns, rows = right - left, bottom - top
    lon = ((left + np.arange(columns)) / WORLD - 0.5) * 360
    lat = np.degrees(np.arctan(np.sinh((0.5 - (top + np.arange(rows)) / WORLD) * 2 * np.pi)))
    x, y = np.meshgrid((lon - site.ORIGIN[0]) * M[0], (lat - site.ORIGIN[1]) * M[1])
    inside = lambda ring: shapely.contains_xy(Polygon(ring), x, y)

    zone = np.full(x.shape, site.BASE, dtype=object)
    for name, ring in site.ZONES.items():
        zone[inside(ring)] = name
    own = getattr(site, "MODEL", {})
    if own:
        model = np.array([[dem(a, b) for a in lon] for b in lat])
        skipped = np.any([inside(ring) for ring in getattr(site, "SKIP", [])] or [np.zeros(x.shape, bool)], axis=0)
        near_water = grown(model < WATER_BELOW, EDGE_M / 2.4)
    heights = np.zeros(x.shape)
    for name in [site.BASE, *site.ZONES]:
        there = zone == name
        if not there.any():
            continue
        pinned, start = np.zeros(x.shape, bool), np.full(x.shape, np.nan)
        if name in own:
            low, high = own[name]
            pinned = there & ~grown(~there, EDGE_M / 2.4) & ~near_water & ~skipped & (model > low) & (model < high)
            start[pinned] = model[pinned]
        for ring, low, high in site.KNOWN.get(name, []) if hasattr(site, "KNOWN") else []:
            for i, j in zip(*np.nonzero(there & inside(ring))):
                up = dem(lon[j], lat[i])
                if low < up < high:
                    start[i, j], pinned[i, j] = up, True
        spots = shapely.points(x[there], y[there])
        for half, line in site.PINS.get(name, []):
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
    for shape, height in houses(site):
        away = shapely.distance(shape, shapely.points(x, y)) - PAD_M
        heights = np.where(away <= 0, height, np.minimum(heights, height + away * PAD_SLOPE))
    return (left, top), shapely.contains_xy(site.REGION, x, y), heights


def write(out, site, corner, region, heights):
    before = len(out)
    for number in (*corner, *region.shape[::-1]):
        varint(out, number)
    for row in region:
        turns = np.flatnonzero(np.diff(np.r_[False, row].astype(np.int8)))
        varint(out, len(turns))
        for step in np.diff(np.r_[0, turns]):
            varint(out, int(step))
    sea = getattr(site, "SEA", None)
    for place in sea or (None, None):
        for value, first in zip(sample_of(*degrees(site, *place)), corner) if place else ((0, 0), (0, 0)):
            varint(out, round(value) - first)
    last = 0
    for value in np.round(heights[region] / STEP_M).astype(int):
        step = int(value) - last
        varint(out, step * 2 if step >= 0 else -step * 2 - 1)
        last = int(value)
    print(f"{site.__name__}: {region.shape[1]} x {region.shape[0]}, {(len(out) - before) // 1000} kB, {heights[region].min():.1f} to {heights[region].max():.1f} m")


def read_sites():
    """For each place, the height at a spot and how much it counts, as read() gives them."""
    with open(f"{OUT}.bin", "rb") as f:
        data = iter(f.read())

    def number():
        value, shift = 0, 0
        while True:
            byte = next(data)
            value |= (byte & 127) << shift
            if byte < 128:
                return value
            shift += 7

    def grid(site):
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
            away = site.REGION.exterior.distance(shapely.Point(meters(site, lon, lat)))
            up = heights[row, column]
            near = heights[max(0, row - reach):row + reach + 1, max(0, column - reach):column + reach + 1]
            return min(near[near > up + 2], default=up), min(1, away / 8)

        return height

    return [grid(site) for site in SITES]


def read():
    """
    The height at a place and how much it counts, from 0 outside the regions to 1 well inside one.
    With a reach, it's that on top of a wall within that many samples: a street can end right at one.
    """
    found = read_sites()

    def height(lon, lat, reach=0):
        return max((one(lon, lat, reach) for one in found), key=lambda h: h[1])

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


def walls(site, height):
    """The walls between the levels by kind: lists of lon, lat in front, lon, lat behind, top and foot."""
    found = {"walls": [], "abutments": [], "fronts": []}
    at = lambda x, y: height(*degrees(site, x, y))[0]
    wall_out = getattr(site, "WALL_OUT", WALL_OUT_M)
    # Where the slope between the two levels is, seen from the wall.
    back = WALL_OUT_M - wall_out
    # Clockwise around the houses, so that the lower ground is on the left.
    plinths = [list(shapely.geometry.polygon.orient(shape.buffer(PAD_M + WALL_OUT_M).simplify(0.3), -1).exterior.coords) for shape, _ in houses(site)]
    kinds = [("walls", site.WALLS), ("abutments", [*getattr(site, "OPEN", []), *plinths]), ("fronts", getattr(site, "FRONTS", []))]
    for kind, line in ((kind, line) for kind, lines in kinds for line in lines):
        runs, run = [], []
        rows = list(along(line, WALL_EVERY_M))
        ups = [[(max if side < 0 else min)(at(x + out_x * d * side, y + out_y * d * side) for d in ds) for side, ds in ((-1, (2 + back, 3.5 + back)), (1, (3 - back, 4.5 - back)))]
               for (x, y), (out_x, out_y) in rows]
        for ((x, y), (out_x, out_y)), (high, low) in zip(rows, ups):
            # Nothing lower than that but outside the region.
            if high - low < LOWEST_WALL_M or low == 0:
                runs.append(run)
                run = []
                continue
            front = degrees(site, x + out_x * wall_out, y + out_y * wall_out)
            behind = degrees(site, x + out_x * (wall_out - WALL_THICK_M), y + out_y * (wall_out - WALL_THICK_M))
            run.append((*front, *behind, high + 0.1, low - 0.6))
        for run in [*runs, run]:
            if len(run) < 2:
                continue
            # In a narrow corner the ground behind is the lower level's.
            for before, row, after in zip(range(len(run)), range(1, len(run)), range(2, len(run))):
                if run[row][4] < min(run[before][4], run[after][4]) - LOWEST_WALL_M:
                    run[row] = (*run[row][:4], min(run[before][4], run[after][4]), run[row][5])
            if any(all(LineString(end).distance(shapely.Point(p)) < 6 for p in line) for end in getattr(site, "ABUTMENTS", [])):
                found["abutments"].append([(*row[:4], row[4] - 0.8, row[5]) for row in run])
            else:
                found[kind].append(run)
    return found


def shores(site, height, coast, lakes):
    """The quays' edges, from the shorelines, in the same way; a fountain has none."""
    if not hasattr(site, "SEA"):
        return []
    import water
    west, south, east, north = site.REGION.bounds
    (left, top), (right, bottom) = degrees(site, west, north), degrees(site, east, south)
    # Which side the water is on takes a finer look: the lock is only 10 m wide.
    finer = 4
    wet, column, row = water.water_in((left, bottom, right, top), 4 * finer, coast, lakes, bytearray(), slack=0)
    def is_water(x, y):
        u, v = sample_of(*degrees(site, x, y))
        i, j = round(v * finer) - row, round(u * finer) - column
        return 0 <= i < wet.shape[0] and 0 <= j < wet.shape[1] and bool(wet[i, j])
    thin = [Polygon(site.ZONES[name]) for name in getattr(site, "THIN", [])]
    lines = [LineString([meters(site, p["lon"], p["lat"]) for p in line]) for line in [*coast, *(line for lake in lakes for line in lake)] if len(line) > 1]
    shore = shapely.line_merge(shapely.unary_union([line for line in lines if line.intersects(site.REGION)]))
    out = []
    for part in shapely.get_parts(shore.intersection(site.REGION.buffer(-2))):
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
            most = COPING_M if any(ring.contains(shapely.Point(x + in_x * 2, y + in_y * 2)) for ring in thin) else QUAY_THICK_M
            # On a narrow pier only to its middle.
            wide = next((d / 2 for d in np.arange(2, 2 * most, 0.5) if is_water(x + in_x * d, y + in_y * d)), most)
            land = height(*degrees(site, x + in_x * min(3, wide), y + in_y * min(3, wide)))[0]
            run.append((*degrees(site, x, y), *degrees(site, x + in_x * wide, y + in_y * wide), land + 0.1, -1.0))
    return out


def steps(site, height):
    """Stairs and ramps: lon, lat of the foot's left and right end and its height, the same for the top, and the number of steps."""
    out = []
    for line, half, count, *ups in getattr(site, "STEPS", []):
        (ax, ay), (bx, by) = line
        length = math.hypot(bx - ax, by - ay)
        side = ((ay - by) / length * half, (bx - ax) / length * half)
        # The level above begins behind its wall.
        behind = 1 + TOP_M / length
        low, high = ups or (height(*degrees(site, ax, ay))[0] + 0.1, height(*degrees(site, ax + (bx - ax) * behind, ay + (by - ay) * behind))[0] + 0.1)
        out.append([(*degrees(site, ax + side[0], ay + side[1]), *degrees(site, ax - side[0], ay - side[1]), low,
                     *degrees(site, bx + side[0], by + side[1]), *degrees(site, bx - side[0], by - side[1]), high, count)])
    return out


def roads(site):
    """The streets' surface over the quays as lon, lat, height for each corner."""
    out = []
    for line in getattr(site, "ROADS", []):
        path = LineString([p[:2] for p in line])
        places = [path.project(shapely.Point(p[:2])) for p in line]
        rows, ups = [], []
        for (x, y), (out_x, out_y) in along([p[:2] for p in line], 2):
            on = path.project(shapely.Point(x, y))
            up, half = (np.interp(on, places, [p[n] for p in line]) for n in (2, 3))
            rows.append([(x + out_x * side, y + out_y * side) for side in (half, -half)])
            ups.append(up)
        for (a, b), (c, d), up, to in zip(rows, rows[1:], ups, ups[1:]):
            out.append([(*degrees(site, *a), up), (*degrees(site, *b), up), (*degrees(site, *d), to), (*degrees(site, *c), to)])
    return out


def floor(site, height):
    """The floor's triangles, cut off at its edge: black ones and white ones as lon, lat, height for each corner."""
    if not hasattr(site, "FLOOR"):
        return [], []
    ring, angle = site.FLOOR
    area = rotate(Polygon(ring), -angle, origin=(0, 0))
    west, south, east, north = area.bounds
    black, white, side = [], [], TRIANGLE_M
    for row in range(math.floor(south / side), math.ceil(north / side)):
        for column in range(math.floor(west / side) - 1, math.ceil(east / side) + 1):
            x, y = column * side, row * side
            for into, triangle in ((black, [(x, y), (x + side, y), (x + side / 2, y + side)]), (white, [(x + side, y), (x + side * 1.5, y + side), (x + side / 2, y + side)])):
                for part in shapely.get_parts(area.intersection(Polygon(triangle))):
                    if part.geom_type == "Polygon" and part.area > 0.2:
                        corners = rotate(part, angle, origin=(0, 0)).exterior.coords[:-1]
                        into.append([(*degrees(site, *p), height(*degrees(site, *p))[0] + FLOOR_UP_M) for p in corners])
    return black, white


def main(folder, *files):
    import streets
    import water
    dem = streets.heights_from(folder)
    out = bytearray()
    for site in SITES:
        write(out, site, *build(site, dem))
    with open(f"{OUT}.bin", "wb") as f:
        f.write(out)
    coast, lakes = water.read(files)
    rounded = lambda runs, ups: [[round(v, 2 if n in ups else 6) for row in run for n, v in enumerate(row)] for run in runs]
    found = {"walls": [], "abutments": [], "fronts": [], "quays": [], "steps": [], "street": [], "landings": [], "black": [], "white": [], "facades": []}
    for site, height in zip(SITES, read_sites()):
        for kind, runs in walls(site, height).items():
            found[kind] += rounded(runs, (4, 5))
        found["quays"] += rounded(shores(site, height, coast, lakes), (4, 5))
        found["steps"] += rounded(steps(site, height), (4, 9, 10))
        found["street"] += rounded(roads(site), (2,))
        found["landings"] += rounded([[(*degrees(site, *p), up) for p in ring] for ring, up in getattr(site, "LANDINGS", [])], (2,))
        for kind, triangles in zip(("black", "white"), floor(site, height)):
            found[kind] += rounded(triangles, (2,))
        for line, high, floors in getattr(site, "FACADE", []):
            points = [degrees(site, *p) for p in line]
            feet = [height(*p)[0] or dem(*p) for p in points]
            found["facades"].append({"line": [round(v, 6) for p, foot in zip(points, feet) for v in (*p, foot)], "top": round(sum(feet) / len(feet) + high, 1), "floors": floors})
    with open(f"{OUT}.json", "w") as f:
        json.dump(found, f, separators=(",", ":"))
        f.write("\n")
    print({name: len(runs) for name, runs in found.items()})


if __name__ == "__main__":
    main(*sys.argv[1:])
