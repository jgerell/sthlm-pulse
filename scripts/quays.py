"""The quays in the middle of the city, for apps/web/src/data/quays.json (streets.py runs
this): where a street goes along the water, the ground is level out to a wall at the shoreline.
The elevation model is too coarse for that edge.

Each quay is a list of lon, lat at the wall, then lon, lat on the land side, and the height
above the sea, for every few meters.
"""
import math

import rebuilt

STEP_M = 5
# A street this close makes the shore a quay, unless it's high above the water.
STREET_M = 18
LOWEST_M, HIGHEST_M = 0.9, 5
# Like the walls around Riksdagen: up to this high where the street runs right along the edge.
HIGH_WALL_M, HIGH_STREET_M = 9, 11
# Riksplan is as high as its streets all the way out to the wall along Stallkanalen, with only a footpath there.
RIKSPLAN, RIKSPLAN_REACH_M = (18.0672, 59.3270, 18.0711, 59.3280), 70
WIDE_M = 9
# What a street takes on each side.
STREET_HALF_M = 3.5
SHORTEST_M = 40
EVEN = 7


def build(shores, is_water, streets, box, Near, meters, degrees, pieces):
    ground, height_rebuilt = Near(), rebuilt.read()
    for line in streets:
        if box[0] < line[0][0] < box[2] and box[1] < line[0][1] < box[3]:
            for (x, y, z), _ in pieces([(*meters(p), p[2]) for p in line], 4):
                ground.add((x, y), z)
    out, seen = [], set()
    for shore in shores:
        line = [meters(p) for p in shore if box[0] < p[0] < box[2] and box[1] < p[1] < box[3]]
        if len(line) < 2:
            continue
        spots = []
        for a, b in zip(line, line[1:]):
            length = math.dist(a, b)
            if length > 400:
                spots.append(None)
                continue
            count = max(1, math.ceil(length / STEP_M))
            spots += [(a[0] + (b[0] - a[0]) * n / count, a[1] + (b[1] - a[1]) * n / count) for n in range(count)]
        spots.append(line[-1])
        rows = []
        for i, spot in enumerate(spots):
            before, after = spots[max(0, i - 1)], spots[min(len(spots) - 1, i + 1)]
            if not spot or not before or not after or before == after:
                rows.append(None)
                continue
            place = (round(spot[0] / 2), round(spot[1] / 2))
            length = math.dist(before, after) or 1
            n = ((after[1] - before[1]) / length, (before[0] - after[0]) / length)
            wet = [is_water(*degrees(spot[0] + n[0] * 11 * side, spot[1] + n[1] * 11 * side)) for side in (1, -1)]
            if wet[0] == wet[1]:
                rows.append(None)
                continue
            side = -1 if wet[0] else 1
            n = (n[0] * side, n[1] * side)
            street = ground.nearest((spot[0] + n[0] * 6, spot[1] + n[1] * 6), STREET_M)
            here = degrees(*spot)
            if RIKSPLAN[0] < here[0] < RIKSPLAN[2] and RIKSPLAN[1] < here[1] < RIKSPLAN[3] and n[1] > 0:
                far = ground.nearest((spot[0] + n[0] * 6, spot[1] + n[1] * 6), RIKSPLAN_REACH_M)
                street = far and (0, far[1])
            # Where the ground is rebuilt, they are made with it.
            if not street or not LOWEST_M < street[1] < (HIGH_WALL_M if street[0] < HIGH_STREET_M else HIGHEST_M) or place in seen or height_rebuilt(*degrees(*spot))[1]:
                rows.append(None)
                continue
            seen.add(place)
            close = ground.nearest(spot, STREET_M + 6)
            rows.append([spot, n, street[1], min(WIDE_M, max(1.5, (close[0] if close else 99) - STREET_HALF_M))])
        # Small gaps are closed, and heights and widths evened out along the wall.
        runs, run = [], []
        for row in rows + [None]:
            if row:
                run.append(row)
            elif run:
                runs.append(run)
                run = []
        for run in runs:
            if len(run) * STEP_M < SHORTEST_M:
                continue
            quay = []
            for i, (spot, n, _, _) in enumerate(run):
                near = run[max(0, i - EVEN):i + EVEN + 1]
                height = sorted(r[2] for r in near)[len(near) // 2]
                height = sum(min(height + 0.4, max(height - 0.4, r[2])) for r in near) / len(near)
                close = run[max(0, i - 2):i + 3]
                width = min(r[3] for r in close)
                inner = degrees(spot[0] + n[0] * width, spot[1] + n[1] * width)
                quay += [*(round(v, 6) for v in (*degrees(*spot), *inner)), round(height + 0.15, 2)]
            out.append(quay)
    print(f"{len(out)} quays, {sum(len(q) for q in out) // 5 * STEP_M / 1000:.0f} km")
    return out
