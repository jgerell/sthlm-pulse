"""Builds apps/server/src/schedule/roads.json: the streets and tram tracks that SL's lines
are laid on (see roads.ts), from OpenStreetMap.

    python scripts/roads.py data/sl/shapes.txt roads-*.json

The JSON files are Overpass answers with the region's `highway` ways that buses can use
(without driveways and parking aisles) and its tracks, with tags and geometry
(`out tags geom`). Only what's near one of the lines in shapes.txt is kept.

Each row is a stretch between two crossings: 0 street or 1 track, direction, 1 if minor,
decimeters from the middle to the lane, then lon, lat in millionths, each as the step from
the one before.
"""
import csv
import json
import re
import sys
from collections import Counter

OUT = "apps/server/src/schedule/roads.json"
NEAR = (0.0007, 0.00036)  # About 40 m
LANE_M = 3.2
TWO_WAY_M = {"motorway": 7, "trunk": 7, "primary": 7, "secondary": 7, "tertiary": 6.5, "service": 4.5, "living_street": 5, "track": 3.5, "pedestrian": 5}
# The ways in and out of Slussen's bus terminal, inside the rock: OpenStreetMap doesn't have
# them, and SL's lines would be laid on Katarinavägen, on top of it. After SL's lines.
TERMINAL = [
    [(18.0823124, 59.3181943), (18.081115, 59.318255), (18.080534, 59.318336), (18.078932, 59.318534), (18.077365, 59.318695), (18.075235, 59.318947), (18.073632, 59.319279)],
    [(18.073632, 59.319279), (18.073527, 59.319396), (18.073703, 59.319468), (18.075358, 59.319405), (18.076502, 59.319225), (18.077787, 59.318929), (18.07902, 59.318722), (18.080326, 59.318466)],
]
CLOSED = {"track", "pedestrian", "construction"}


def number(text, otherwise):
    found = re.match(r"\d+(\.\d+)?", text or "")
    return float(found[0]) if found else otherwise


def direction(tags):
    """1 along the way only, -1 against it, 0 both ways."""
    if tags.get("oneway:bus") == "no" or tags.get("oneway:psv") == "no":
        return 0
    if "railway" in tags and "highway" not in tags:
        return {"forward": 1, "backward": -1}.get(tags.get("railway:preferred_direction"), 1 if tags.get("oneway") == "yes" else 0)
    if tags.get("oneway") == "-1":
        return -1
    return 1 if tags.get("oneway") == "yes" or tags.get("junction") in ("roundabout", "circular") or tags.get("highway") == "motorway" else 0


def aside(tags, way):
    """Decimeters from the middle to the lane a bus keeps to."""
    if "highway" not in tags:
        return 0
    kind = tags["highway"].replace("_link", "")
    if way:
        lanes = number(tags.get("lanes"), 1)
        return round(min(3.5, (lanes - 1) / 2 * LANE_M) * 10)
    lanes = number(tags.get("lanes"), 0)
    width = lanes * LANE_M if lanes else number(tags.get("width"), TWO_WAY_M.get(kind, 6))
    # In the outer lane, on its own side.
    return round(min(5, max(1, width / 2 - LANE_M / 2)) * 10)


def main(shapes, *files):
    cells = set()
    with open(shapes) as f:
        rows = csv.reader(f)
        next(rows)
        before = None
        for shape, lat, lon, *_ in rows:
            x, y = float(lon) / NEAR[0], float(lat) / NEAR[1]
            steps = 1
            if before and before[0] == shape:
                steps = max(1, int(max(abs(x - before[1]), abs(y - before[2]))) + 1)
            for n in range(steps):
                share = n / steps
                px, py = (x + (before[1] - x) * share, y + (before[2] - y) * share) if steps > 1 else (x, y)
                cells.add((int(px), int(py)))
            before = (shape, x, y)
    near = {(x + dx, y + dy) for x, y in cells for dx in (-1, 0, 1) for dy in (-1, 0, 1)}

    ways, seen, uses = [], set(), Counter()
    for name in files:
        for way in json.load(open(name))["elements"]:
            tags = way["tags"]
            if way["id"] in seen:
                continue
            seen.add(way["id"])
            road = tags.get("highway")
            if road in CLOSED and not {tags.get("bus"), tags.get("psv")} & {"yes", "designated"}:
                continue
            if road and tags.get("access") in ("private", "no") and not {tags.get("bus"), tags.get("psv")} & {"yes", "designated"} and road != "busway":
                access = 1
            else:
                access = 0
            if not road and tags.get("railway") not in ("tram", "light_rail", "narrow_gauge") and tags.get("name") != "Saltsjöbanan":
                continue
            points = [(p["lon"], p["lat"]) for p in way["geometry"]]
            if not any((int(x / NEAR[0]), int(y / NEAR[1])) in near for x, y in points):
                continue
            oneway = direction(tags)
            minor = 1 if road and (access or road in ("service", "living_street", "pedestrian", "track")) else 0
            points = [(round(lon * 1e6), round(lat * 1e6)) for lon, lat in points]
            for n, point in enumerate(points):
                uses[point] += 2 if n in (0, len(points) - 1) else 1
            ways.append(([0 if road else 1, oneway, minor, aside(tags, oneway)], points))
    for way in TERMINAL:
        points = [(round(lon * 1e6), round(lat * 1e6)) for lon, lat in way]
        for n, point in enumerate(points):
            uses[point] += 2 if n in (0, len(points) - 1) else 1
        ways.append(([0, 1, 0, 0], points))
    # Cut at the crossings, so every line goes from one to the next.
    streets = []
    for head, points in ways:
        flat, last = [], (0, 0)
        for n, (lon, lat) in enumerate(points):
            flat += [lon - last[0], lat - last[1]]
            last = (lon, lat)
            if 0 < n and uses[last] > 1:
                streets.append(head + flat)
                flat = [lon, lat]
    streets.sort(key=lambda w: (w[4], w[5]))
    with open(OUT, "w") as f:
        f.write("[\n" + ",\n".join(json.dumps(w, separators=(",", ":")) for w in streets) + "\n]\n")
    print(len(streets), "stretches,", sum(len(w) - 4 for w in streets) // 2, "points")


main(*sys.argv[1:])
