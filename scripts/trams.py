"""Makes the real tracks of the light railways and trams (Tvärbanan, Nockebybanan, Lidingöbanan,
Saltsjöbanan, Roslagsbanan and Spårväg City), from OpenStreetMap.

    python scripts/trams.py tiles12/ tiles14/ tracks.json streets.json platforms.json

The JSON files are Overpass answers for the region (out tags geom):

    tracks.json     way[railway~"tram|light_rail|narrow_gauge"], and way[railway=rail] of Saltsjöbanan
    streets.json    the streets within some meters of them
    platforms.json  way[railway=platform] within some meters of them

The folders are rail.py's. It writes trams.json in apps/web/src/data, like rails.json but with `streets`
too: tracks laid in a street, which have no height of their own and lie wherever the street does. The
tunnels under `local` in tunnels.json are moved onto the real tracks, and the light railways' old decks
taken out of bridges.json: the new ones have their height. Run it after rail.py and before streets.py.
"""
import json
import math
import sys

import numpy as np
from shapely.geometry import LineString, Point, Polygon
from shapely.strtree import STRtree

import rail
import tracks
from tracks import DATA, STEP, meters, needed, row_points, runs

# Trams climb more than trains.
tracks.STEEPEST = 0.065
TRAM = 3
# A track this close to the middle of a street, going its way for some length, is laid in it.
IN_STREET_M, ALONG, SHORTEST_M = 4.5, 0.96, 45
# All of these are.
IN_STREET = {"Spårväg City"}
# Between the lanes, where OpenStreetMap has the street as two.
PAVED = [Polygon([meters(p) for p in ring]) for ring in (
    # Hammarby allé
    ((18.0885, 59.3030), (18.0885, 59.3052), (18.1075, 59.3052), (18.1075, 59.3030)),
)]
DECK_M, FADE_M = 9, 60
ROOM_M, DIP_M = 4.5, 90
PLATFORM_M = 0.35


def in_street(points, tags, tree, streets):
    out = []
    for i, (p, t) in enumerate(zip(points, tags)):
        if t.get("name") in IN_STREET or "highway" in t:
            out.append(True)
            continue
        if rail.kind_of(t) != "open":
            out.append(False)
            continue
        a, b = points[max(0, i - 1)], points[min(len(points) - 1, i + 1)]
        length = math.dist(a, b) or 1
        way, at = ((b[0] - a[0]) / length, (b[1] - a[1]) / length), Point(p)
        found = any(area.contains(at) for area in PAVED)
        for n in () if found else tree.query(at.buffer(IN_STREET_M)):
            line = streets[n]
            if line.distance(at) < IN_STREET_M:
                s = line.project(at)
                c, d = line.interpolate(max(0, s - 2)), line.interpolate(min(line.length, s + 2))
                far = c.distance(d) or 1
                found = found or abs(way[0] * (d.x - c.x) + way[1] * (d.y - c.y)) / far > ALONG
        out.append(found)
    # Neither a crossing nor a gap is a change.
    for value in (False, True):
        for on, a, b in list(runs(out)):
            if on == value and (b - a) * STEP < SHORTEST_M and 0 < a and b < len(out):
                out[a:b] = [not value] * (b - a)
    return out


def onto_decks(found, old):
    """Bridges that already had a height keep it, and the track beside them is eased to it."""
    for points, _, kinds, rails in found:
        off = np.full(len(points), np.nan)
        for i, p in enumerate(points):
            if kinds[i] == "bridge" and (near := min(old.near(p, DECK_M), key=lambda v: math.dist(v[:2], p), default=None)):
                off[i] = near[2] + tracks.BELOW_RAILS_M - rails[i]
        known = np.flatnonzero(~np.isnan(off))
        if not len(known):
            continue
        for i in range(len(points)):
            if np.isnan(rails[i]):
                continue
            k = known[np.abs(known - i).argmin()]
            # On the same bridge, or fading out beside it.
            f = 1 if kinds[i] == "bridge" and abs(k - i) * STEP < 40 else max(0, 1 - abs(k - i) * STEP / FADE_M)
            rails[i] += off[k] * f * f * (3 - 2 * f)


def under_decks(found, rows):
    """Lowers the tracks a little where a street's deck has too little room for the trains under it."""
    decks = [LineString([(*meters(p), p[2]) for p in row_points(row)]) for row in rows if row[0] in (0, 4) and row[1] > 0]
    tree = STRtree(decks)
    for points, _, _, rails in found:
        line, down = LineString(points), np.zeros(len(points))
        for n in tree.query(line):
            crossing = decks[n].intersection(line)
            for at in getattr(crossing, "geoms", [crossing]):
                if at.geom_type != "Point":
                    continue
                along = line.project(at) / STEP
                room = decks[n].interpolate(decks[n].project(at)).z - rails[min(len(rails) - 1, round(along))]
                if 0 < room < ROOM_M:
                    f = np.clip(1 - (np.abs(np.arange(len(points)) - along) * STEP - 10) / DIP_M, 0, 1)
                    down = np.maximum(down, (ROOM_M - room) * f * f * (3 - 2 * f))
        rails -= down


def main(coarse, close, tracks_file, streets_file, platforms_file):
    read = lambda name: [w for w in json.load(open(name))["elements"] if w["type"] == "way" and len(w["geometry"]) > 1]
    spots = lambda way: [meters((p["lon"], p["lat"])) for p in way["geometry"]]
    ways = [(spots(w), w["tags"]) for w in read(tracks_file) if w["tags"].get("usage") != "test"]
    lines = [rail.fine(*chain) for chain in rail.chains(ways) if LineString(chain[0]).length > rail.SMALLEST_M]
    streets = [LineString(spots(w)) for w in read(streets_file) if w["tags"].get("tunnel", "no") == "no" and w["tags"].get("highway") != "service"]
    tree = STRtree(streets)
    wide, finer = rail.heights(coarse, 12, "{}-{}.webp"), rail.heights(close, 14, "14-{}-{}.webp")
    west, south, east, north = rail.MIDDLE

    def height(x, y):
        lon, lat = x / tracks.M[0], y / tracks.M[1]
        return finer(lon, lat) if west < lon < east and south < lat < north else wide(lon, lat)

    found = rail.raise_tracks(lines, height)
    bridges, old = json.loads((DATA / "bridges.json").read_text()), rail.Cells(15)
    for row in bridges:
        if row[0] == TRAM:
            line = [(*meters(p), p[2]) for p in row_points(row)]
            for a, b in zip(line, line[1:]):
                pieces = max(1, math.ceil(math.dist(a[:2], b[:2]) / 3))
                for n in range(pieces + 1):
                    x, y, z = (a[k] + (b[k] - a[k]) * n / pieces for k in range(3))
                    old.add((x, y), z)
    onto_decks(found, old)
    under_decks(found, bridges)

    laid, own = [], []
    for points, tags, kinds, rails in found:
        paved = in_street(points, tags, tree, streets)
        for on, a, b in runs(paved):
            line = [(*p, 0) for p in points[a:min(b + 1, len(points))]]
            if on and len(line) > 1 and not all(k == "tunnel" for k in kinds[a:b]):
                laid.append(rail.steps(0, needed(line, 0.15, 1, 40)))
        # The first and last point in the street belong to both, so there is no gap.
        hidden = [on and (i == 0 or paved[i - 1]) for i, on in enumerate(paved)]
        own.append((points, tags, kinds, np.where(hidden, np.nan, rails)))
    platforms = rail.platforms_of(read(platforms_file), own, ("bus", "subway"), PLATFORM_M)
    rail.write_rails(own, platforms, "trams.json", streets=laid)
    print(len(laid), "stretches in streets")
    rail.write_tunnels(found, ("local",))
    kept = [row for row in bridges if row[0] != TRAM]
    (DATA / "bridges.json").write_text(json.dumps(kept, separators=(",", ":")) + "\n")
    print(len(bridges) - len(kept), "old decks gone")


if __name__ == "__main__":
    main(*sys.argv[1:])
