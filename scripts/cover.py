"""Builds apps/web/src/data/cover.json: bare rock and paved ground in the middle of the city
that the map has nothing for, as GeoJSON. Needs numpy, shapely and dwebp.

    python scripts/cover.py tiles/ area.json water-*.json

Rock is where the ground is steeper than anything grows on (the elevation tiles of streets.py).
Yards are the gravel around the railway. A district has no yards to speak of, and is paved between its houses and parks. Paved are the quays along Stadsgården, from the water to Stadsgårdsleden, and the new Slussen:
area.json is an Overpass answer with the ways there and the outline of Nya Slussen.
"""
import json
import sys

import numpy as np
from shapely.geometry import LineString, Polygon, box, mapping
from shapely.ops import polygonize, unary_union

import bridges
import rebuilt
import slussen
import streets
import water

OUT = "apps/web/src/data/cover.json"
MIDDLE = (17.99, 59.300, 18.125, 59.342)
M = (56_800, 111_320)
CELL_M = 4
STEEP = 0.75  # Meters up for each meter
SMALLEST_M2 = 250
STADSGARDEN = (18.0728, 59.3165, 18.0905, 59.3206)
# From the shore to the street, at most.
QUAY_M = 110
NYA_SLUSSEN = 15763966
# Gamla stan with the islands beside it, and the offices and shops around Sergels torg.
DISTRICTS = [
    [(18.0600, 59.3212), (18.0600, 59.3262), (18.0640, 59.3284), (18.0700, 59.3296), (18.0730, 59.3290), (18.0760, 59.3272), (18.0790, 59.3240), (18.0745, 59.3203), (18.0690, 59.3203), (18.0660, 59.3222)],
    [(18.0622, 59.3292), (18.0560, 59.3338), (18.0660, 59.3372), (18.0702, 59.3335), (18.0695, 59.3298)],
    # The central station down to the water.
    [(18.0560, 59.3338), (18.0640, 59.3296), (18.0655, 59.3283), (18.0640, 59.3272), (18.0600, 59.3275), (18.0560, 59.3282), (18.0525, 59.3296), (18.0495, 59.3318)],
]
# Around the trains' tracks there is gravel, as one yard where they lie close.
YARDS = (17.96, 59.28, 18.13, 59.38)
GRAVEL_M, BETWEEN_M = 4, 5
# The rebuilt ground has walls and no rock, and at Slussen all of it is paved.
REBUILT = [Polygon([(lon * M[0], lat * M[1]) for lon, lat in rebuilt.outline(site).exterior.coords]) for site in rebuilt.SITES]
SLUSSEN = REBUILT[rebuilt.SITES.index(slussen)]


def meters_of(ring):
    return [(lon * M[0], lat * M[1]) for lon, lat in ring]


def meters(line):
    return [((p["lon"]) * M[0], (p["lat"]) * M[1]) for p in line]


def rocks(height, shores, lanes):
    west, south, east, north = (v * M[i % 2] for i, v in enumerate(MIDDLE))
    columns, rows = int((east - west) / CELL_M), int((north - south) / CELL_M)
    ground = np.array([[height((west + c * CELL_M) / M[0], (south + r * CELL_M) / M[1]) for c in range(columns)] for r in range(rows)])
    up, right = np.gradient(ground, CELL_M)
    steep = np.hypot(up, right) > STEEP
    cells = []
    for r, line in enumerate(steep):
        at = np.flatnonzero(np.diff(np.r_[0, line.astype(np.int8), 0]))
        cells += [box(west + (a - 0.5) * CELL_M, south + (r - 0.5) * CELL_M, west + (b - 0.5) * CELL_M, south + (r + 0.5) * CELL_M) for a, b in zip(at[::2], at[1::2])]
    # Closed over small gaps, without thin threads, and with round corners; down to the streets, but no quays.
    rock = unary_union(cells).buffer(5).buffer(-8).buffer(9)
    area = box(west, south, east, north)
    near = unary_union([line.intersection(area).buffer(5.5) for line in lanes if line.intersects(area)])
    return rock.difference(near).difference(lines(shores).intersection(area).buffer(16)).difference(unary_union(REBUILT).buffer(6)).buffer(-1).buffer(1).simplify(1.2)


def gravel():
    """The ground around the trains' tracks (rail.py)."""
    area = box(*(v * M[i % 2] for i, v in enumerate(YARDS)))
    tracks = [LineString([p[:2] for p in bridges.spots_of(row)]) for row in bridges.rails() if row[1] < 0]
    beds = unary_union([t.intersection(area).buffer(GRAVEL_M + BETWEEN_M, quad_segs=2) for t in tracks if t.intersects(area)])
    return beds.buffer(-BETWEEN_M, quad_segs=2).simplify(0.7)


def lines(shores):
    return unary_union([LineString([(x * M[0], y * M[1]) for x, y in line]) for line in shores if len(line) > 1])


def paved(elements, shores):
    left, bottom, right, top = (v * M[i % 2] for i, v in enumerate(STADSGARDEN))
    area = box(left, bottom, right, top)
    coast = lines(shores).intersection(area)
    streets_there = [LineString(meters(e["geometry"])) for e in elements if e.get("tags", {}).get("name") == "Stadsgårdsleden" and "geometry" in e and e["tags"].get("tunnel", "no") == "no"]
    # What the shore and the street have between them, in strips from south to north.
    street = unary_union(streets_there)
    quays = []
    for n in range(int((right - left) / CELL_M)):
        across = LineString([(left + n * CELL_M, bottom), (left + n * CELL_M, top)])
        inner, outer = across.intersection(street), across.intersection(coast)
        if not inner.is_empty and not outer.is_empty and 0 < outer.bounds[3] - inner.bounds[1] < QUAY_M:
            quays.append(box(left + (n - 0.5) * CELL_M, inner.bounds[1], left + (n + 0.5) * CELL_M, outer.bounds[3]))
    sites = [p for e in elements if e["id"] == NYA_SLUSSEN for p in polygonize(unary_union([LineString(meters(m["geometry"])) for m in e["members"] if m.get("role") == "outer" and "geometry" in m]))]
    return unary_union([*quays, *sites, street.buffer(9), SLUSSEN]).buffer(1).simplify(0.8)


def main(folder, area, *files):
    elements = json.load(open(area))["elements"]
    shores, _ = water.shores(files)
    lanes = [LineString(meters(e["geometry"])) for e in elements if e.get("tags", {}).get("highway") in streets.LARGE | streets.SMALL and "geometry" in e]
    features, yards = [], gravel()
    for kind, shape in (("rock", rocks(streets.heights_from(folder), shores, lanes).difference(yards.buffer(8))), ("yard", yards), ("paved", paved(elements, shores)), ("district", unary_union([Polygon(meters_of(ring)) for ring in DISTRICTS]))):
        for part in getattr(shape, "geoms", [shape]):
            if part.area < SMALLEST_M2:
                continue
            rings = [[[round(x / M[0], 6), round(y / M[1], 6)] for x, y in ring.coords] for ring in (part.exterior, *(i for i in part.interiors if Polygon(i).area > 60))]
            features.append({"type": "Feature", "properties": {"kind": kind}, "geometry": {"type": "Polygon", "coordinates": rings}})
    with open(OUT, "w") as f:
        json.dump({"type": "FeatureCollection", "features": features}, f, separators=(",", ":"))
        f.write("\n")
    print(len(features), "areas,", sum(f["properties"]["kind"] == "rock" for f in features), "of rock")


if __name__ == "__main__":
    main(*sys.argv[1:])
