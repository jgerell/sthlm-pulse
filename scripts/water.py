"""Builds apps/web/src/data/water.bin: which of the ground's heights are at a water's
surface (see leveling.ts), from OpenStreetMap. Needs numpy.

    python scripts/water.py water-*.json

The JSON files are Overpass answers with `out geom` for BOX: the ways with
natural=coastline, and the ways and relations with natural=water.

The map draws water after the real shorelines. The ground has a height every 10 m, so
each one beside a cell that a shoreline goes through has to be as low as the water, or
the water would be pulled up the bank.

In the middle of the city there is a second grid, twice as fine, and a third one four times
as fine for the ground close up, or the quays get wavy.

The file is a list of whole numbers, each as a varint (7 bits a byte, lowest first): the
grid's first column and row and its size, in samples from the world's northwest corner,
then for every row the number of times it goes from land to water or back, and the
columns between those. Then the same for the finer grids.
"""
import json
import math
import sys

import numpy as np

OUT = "apps/web/src/data/water.bin"
BOX = (17.45, 58.95, 19.05, 59.75)
MIDDLE = (17.96, 59.29, 18.16, 59.355)
WORLD = 2**12 * 512  # LAND_ZOOM and the size of its tiles.
SAMPLE_M = 9.75
SMALLEST_M2 = 300
# Shorelines are drawn a little simplified, in meters.
SLACK_M = 2
CLOSE_SLACK_M = 0.3
SCANS = (0.08, 0.36, 0.64, 0.92)


def grid(points):
    """Places in samples of the coarser grid."""
    lon, lat = np.array([p["lon"] for p in points]), np.array([p["lat"] for p in points])
    return np.stack([(lon / 360 + 0.5) * WORLD, (0.5 - np.arcsinh(np.tan(np.radians(lat))) / (2 * np.pi)) * WORLD], axis=1)


def area(line):
    x, y = line[:, 0] - line[0, 0], line[:, 1] - line[0, 1]
    return abs(np.dot(x[:-1], y[1:]) - np.dot(x[1:], y[:-1])) / 2 * SAMPLE_M**2


def crossings(edges, owner, scan, top, rows):
    """Where the edges cross the rows' scan lines: row, owner, x and whether they go north."""
    y = edges[:, [1, 3]] - top - scan
    first, last = np.ceil(y.min(axis=1)), np.ceil(y.max(axis=1))
    first, last = np.clip(first, 0, rows).astype(int), np.clip(last, 0, rows).astype(int)
    count = last - first
    of = np.repeat(np.arange(len(edges)), count)
    row = np.arange(len(of)) - np.repeat(np.cumsum(count) - count, count) + first[of]
    share = (row - y[of, 0]) / (y[of, 1] - y[of, 0])
    x = edges[of, 0] + (edges[of, 2] - edges[of, 0]) * share
    return row, owner[of], x, y[of, 1] < y[of, 0]


def read(files):
    """The coastline, and the lakes as lists of the lines around them, as lon and lat."""
    coast, lakes, seen = [], [], set()
    for name in files:
        for element in json.load(open(name))["elements"]:
            key = (element["type"], element["id"])
            tags = element.get("tags", {})
            if key in seen or tags.get("natural") not in ("coastline", "water"):
                continue
            seen.add(key)
            if tags["natural"] == "coastline":
                coast.append(element["geometry"])
            elif tags.get("tunnel", "no") != "no" or tags.get("intermittent") == "yes" or tags.get("water") in ("wastewater", "fountain"):
                continue
            elif element["type"] == "way":
                if len(element["geometry"]) > 3 and area(grid(element["geometry"])) > SMALLEST_M2:
                    lakes.append([element["geometry"]])
            elif element["type"] == "relation":
                lakes.append([m["geometry"] for m in element["members"] if m["type"] == "way" and len(m.get("geometry", [])) > 1])
    return coast, lakes


def shores(files):
    """All shorelines as lon, lat pairs, and whether there is water at a place in the middle of the city."""
    coast, lakes = read(files)
    water, west, north = water_in(MIDDLE, 2, coast, lakes, bytearray())

    def is_water(lon, lat):
        x, y = grid([{"lon": lon, "lat": lat}])[0] * 2
        return bool(water[min(len(water) - 1, max(0, round(y) - north)), min(water.shape[1] - 1, max(0, round(x) - west))])

    return [[(p["lon"], p["lat"]) for p in line] for line in [*coast, *(line for lake in lakes for line in lake)]], is_water


def main(*files):
    coast, lakes = read(files)
    out = bytearray()
    for box, finer, slack in ((BOX, 1, SLACK_M), (MIDDLE, 2, SLACK_M), (MIDDLE, 4, CLOSE_SLACK_M)):
        water_in(box, finer, coast, lakes, out, slack)
    with open(OUT, "wb") as f:
        f.write(out)
    print(len(out) // 1000, "kB")


def water_in(box, finer, coast, lakes, out, slack=SLACK_M):
    """Which samples are as low as the water, on a grid so many times finer; adds them to the file."""
    coast = [grid(line) * finer for line in coast]
    lakes = [[grid(line) * finer for line in lines] for lines in lakes]
    slack *= finer / SAMPLE_M
    west, north = [int(v * finer) for v in grid([{"lon": box[0], "lat": box[3]}])[0]]
    east, south = [int(v * finer) for v in grid([{"lon": box[2], "lat": box[1]}])[0]]
    columns, rows = east - west, south - north
    change = np.zeros((rows + 2, columns + 2), np.int32)

    def fill(row, start, end):
        """The samples around the cells from start to end are low."""
        start = np.clip(np.floor(start - slack) - west, 0, columns).astype(int)
        end = np.clip(np.floor(end + slack) + 2 - west, 0, columns).astype(int)
        for below in (0, 1):
            np.add.at(change, (row + below, start), 1)
            np.add.at(change, (row + below, end), -1)

    def edges(lines):
        return np.concatenate([np.concatenate([line[:-1], line[1:]], axis=1) for line in lines])

    sea = edges(coast)
    inland = [edges(lines) for lines in lakes if lines]
    owner = np.repeat(np.arange(len(inland)), [len(e) for e in inland])
    inland = np.concatenate(inland)
    for scan in SCANS:
        row, _, x, up = crossings(sea, np.zeros(len(sea), int), scan, north, rows)
        order = np.lexsort((x, row))
        row, x, up = row[order], x[order], up[order]
        # The sea is on the right of a coastline: east of one that goes north.
        new = np.r_[True, row[1:] != row[:-1]]
        end = np.where(np.r_[new[1:], True], east, np.r_[x[1:], 0])
        fill(row[up], x[up], end[up])
        start = new & ~up
        fill(row[start], np.full(start.sum(), west), x[start])

        row, lake, x, _ = crossings(inland, owner, scan, north, rows)
        order = np.lexsort((x, lake, row))
        row, lake, x = row[order], lake[order], x[order]
        # In and out by turns. Where a lake goes on outside the answer, that row is left out.
        new = np.r_[True, (row[1:] != row[:-1]) | (lake[1:] != lake[:-1])]
        group = np.cumsum(new) - 1
        size = np.bincount(group)
        place = np.arange(len(x)) - np.flatnonzero(new)[group]
        enter = np.flatnonzero((place % 2 == 0) & (size[group] % 2 == 0))
        fill(row[enter], x[enter], x[enter + 1])

    water = np.cumsum(change, axis=1)[:rows, :columns] > 0

    def put(number):
        while number > 127:
            out.append(number & 127 | 128)
            number >>= 7
        out.append(number)

    for number in (west, north, columns, rows):
        put(number)
    turns = 0
    for line in water:
        at = np.flatnonzero(np.diff(np.r_[False, line].astype(np.int8)))
        turns += len(at)
        put(len(at))
        for step in np.diff(np.r_[0, at]):
            put(int(step))
    print(f"{columns} x {rows}, {water.mean():.0%} water, {turns} shores")
    return water, west, north


if __name__ == "__main__":
    main(*sys.argv[1:])
