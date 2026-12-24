"""Builds apps/web/src/data/streets.bin: the streets that the ground is laid level under
(see leveling.ts), from OpenStreetMap.

    python scripts/streets.py roads-*.json

The JSON files are the same Overpass answers as for roads.py. Every street around the city
is kept, further out only the larger ones; bridges and tunnels never touch the ground.

The file is a list of whole numbers, each as a varint (7 bits a byte, lowest first): for
every street its number of points, then lon and lat in steps from the point before
(zigzag: 0, -1, 1, -2 as 0, 1, 2, 3), counted in STEP degrees.
"""
import json
import math
import sys

OUT = "apps/web/src/data/streets.bin"
STEP = (0.00004, 0.00002)  # About 2 m; also in ground.worker.ts
CITY = (17.65, 59.1, 18.45, 59.55)
LARGE = {"motorway", "trunk", "primary", "secondary", "tertiary", "busway"}
SMALL = {"unclassified", "residential", "living_street", "pedestrian"}
STRAIGHT_M = 2.5
M = (56_800, 111_320)


def simplify(line):
    """Leaves out points less than STRAIGHT_M off the line (Douglas-Peucker)."""
    keep, parts = {0, len(line) - 1}, [(0, len(line) - 1)]
    while parts:
        a, b = parts.pop()
        ax, ay = line[a][0] * M[0], line[a][1] * M[1]
        dx, dy = line[b][0] * M[0] - ax, line[b][1] * M[1] - ay
        length = math.hypot(dx, dy)
        most, at = 0, 0
        for i in range(a + 1, b):
            px, py = line[i][0] * M[0] - ax, line[i][1] * M[1] - ay
            off = abs(px * dy - py * dx) / length if length else math.hypot(px, py)
            if off > most:
                most, at = off, i
        if most > STRAIGHT_M:
            keep.add(at)
            parts += [(a, at), (at, b)]
    return [line[i] for i in sorted(keep)]


def main(*files):
    streets, seen = [], set()
    for name in files:
        for way in json.load(open(name))["elements"]:
            tags = way.get("tags", {})
            if way["id"] in seen or "geometry" not in way:
                continue
            seen.add(way["id"])
            kind = tags.get("highway", "").replace("_link", "")
            if tags.get("bridge", "no") != "no" or tags.get("tunnel", "no") != "no" or tags.get("area") == "yes":
                continue
            line = [(p["lon"], p["lat"]) for p in way["geometry"]]
            in_city = CITY[0] < line[0][0] < CITY[2] and CITY[1] < line[0][1] < CITY[3]
            if kind in LARGE or kind in SMALL and in_city:
                streets.append([(round(x / STEP[0]), round(y / STEP[1])) for x, y in simplify(line)])
    # Neighbors after each other: shorter steps, and the file packs better.
    streets.sort(key=lambda s: (s[0][1] // 500, s[0][0]))
    out, x, y = bytearray(), 0, 0

    def put(number):
        while number > 127:
            out.append(number & 127 | 128)
            number >>= 7
        out.append(number)

    for street in streets:
        put(len(street))
        for px, py in street:
            for step in (px - x, py - y):
                put(step * 2 if step >= 0 else -step * 2 - 1)
            x, y = px, py
    with open(OUT, "wb") as f:
        f.write(out)
    print(len(streets), "streets,", sum(map(len, streets)), "points,", len(out) // 1000, "kB")


main(*sys.argv[1:])
