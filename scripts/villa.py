"""Builds the villa at Olof Skötkonungs väg 18 in Aspudden as 3D models, after a photo of it.

    python3 scripts/villa.py

Writes public/models/villa-house.glb, villa-glass.glb and villa-lit.glb: the house, its windows,
and those that are lit when it's dark. city.ts draws them in place of the house in the tiles
(src/data/own-houses.json). The sides the photo doesn't show are made up in the same style.

Everything is in meters: u along the house from the gable by the street, v to the right of that
along the gable, and z up from where the plaster begins. The outline is OpenStreetMap's.
"""
import json
import math
import struct
from pathlib import Path

OUT = Path(__file__).parent.parent / "apps/web/public/models"
# The gable's northern corner from the house's middle (own-houses.json), east and north, and the way the house runs.
CORNER, ALONG = (-7.26, 1.14), (0.896, 0.444)
# The ground lies this far below the plaster.
PLINTH = 0.6
LENGTH, WIDTH, EAVE, RIDGE = 12, 8.5, 5.7, 7.6
COLORS = {
    "plaster": "#e3e2dd", "plinth": "#a6a8a8", "wood": "#7e4a34", "roof": "#4a4e57", "trim": "#efede5", "iron": "#26282c",
    "awning": "#2c6a50", "stone": "#9fa09e", "gate": "#5f2b2a", "flowers": "#c9709b", "leaves": "#5b7a45", "glass": "#ffffff", "lit": "#ffffff",
}
faces = {name: [] for name in COLORS}


def cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def world(p, turned=False):
    """From u, v, z to glTF's x east, y up, z south."""
    u, v, z = p
    east, north = ALONG[0] * u + ALONG[1] * v, ALONG[1] * u - ALONG[0] * v
    return (east, z, -north) if turned else (east + CORNER[0], z + PLINTH, -north - CORNER[1])


def face(kind, points, out):
    """A flat polygon, seen from the side that `out` points to."""
    pts, toward = [world(p) for p in points], world(out, turned=True)
    normal = cross(*[tuple(b - a for a, b in zip(pts[0], p)) for p in (pts[1], pts[2])])
    size = math.hypot(*normal)
    if size < 1e-9:
        return
    if sum(a * b for a, b in zip(normal, toward)) < 0:
        pts, size = pts[::-1], -size
    normal = tuple(n / size for n in normal)
    faces[kind].extend((pts[0], b, c, normal) for b, c in zip(pts[1:], pts[2:]))


def solid(kind, base, top):
    """Between two polygons with as many corners."""
    middle = [sum(p[i] for p in base + top) / len(base + top) for i in range(3)]
    sides = [base, top] + [[base[i - 1], base[i], top[i], top[i - 1]] for i in range(len(base))]
    for side in sides:
        face(kind, side, [sum(p[i] for p in side) / len(side) - middle[i] for i in range(3)])


def box(kind, u0, u1, v0, v1, z0, z1):
    solid(kind, [(u0, v0, z0), (u1, v0, z0), (u1, v1, z0), (u0, v1, z0)], [(u0, v0, z1), (u1, v0, z1), (u1, v1, z1), (u0, v1, z1)])


class Wall:
    """An upright wall from one place to another, with its outside toward `out`."""

    def __init__(self, start, end, out):
        self.start, self.out = start, out
        self.length = math.dist(start, end)
        self.way = [(b - a) / self.length for a, b in zip(start, end)]
        self.holes = []

    def at(self, along, z, depth=0.0):
        return (self.start[0] + self.way[0] * along + self.out[0] * depth, self.start[1] + self.way[1] * along + self.out[1] * depth, z)

    def flat(self, kind, a, b, low, high, depth=0.0):
        face(kind, [self.at(a, low, depth), self.at(b, low, depth), self.at(b, high, depth), self.at(a, high, depth)], (*self.out, 0))

    def slab(self, kind, a, b, low, high, back, front):
        ring = [(a, low), (b, low), (b, high), (a, high)]
        solid(kind, [self.at(s, z, back) for s, z in ring], [self.at(s, z, front) for s, z in ring])

    def window(self, a, b, low, high, panes=1, lit=False):
        self.holes.append((a, b, low, high))
        for ring in ((a, a + 0.09, low, high), (b - 0.09, b, low, high), (a, b, low, low + 0.09), (a, b, high - 0.09, high)):
            self.slab("trim", *ring, -0.16, 0.03)
        for n in range(1, panes):
            middle = a + (b - a) * n / panes
            self.slab("trim", middle - 0.05, middle + 0.05, low, high, -0.12, 0.01)
        self.flat("lit" if lit else "glass", a, b, low, high, -0.08)
        self.slab("iron", a - 0.04, b + 0.04, low - 0.06, low, -0.05, 0.1)

    def boards(self, a, b, low, high):
        """Wood across, a board at a time."""
        self.holes.append((a, b, low, high))
        self.flat("iron", a, b, low, high, -0.02)
        count = max(1, round((high - low) / 0.2))
        for n in range(count):
            self.slab("wood", a, b, low + (high - low) * n / count, low + (high - low) * (n + 0.9) / count, -0.02, 0.02)

    def plaster(self, low, high):
        """The wall around its holes; `high` can differ from one end to the other."""
        ends = high if isinstance(high, tuple) else (high, high)
        along = sorted({0, self.length, *(s for hole in self.holes for s in hole[:2])})
        for a, b in zip(along, along[1:]):
            tops = [ends[0] + (ends[1] - ends[0]) * s / self.length for s in (a, b)]
            z = low
            for _, _, under, over in sorted((h for h in self.holes if h[0] < b and h[1] > a), key=lambda h: h[2]):
                if under > z:
                    self.flat("plaster", a, b, z, under)
                z = over
            face("plaster", [self.at(a, z), self.at(b, z), self.at(b, tops[1]), self.at(a, tops[0])], (*self.out, 0))


def rail(a, b, z0, z1):
    """An iron railing over the edge from a to b, its foot at those heights."""
    count = max(2, round(math.dist(a, b) / 0.16))
    at = lambda f, up: (a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, z0 + (z1 - z0) * f + up)
    side = (0.02, 0) if abs(b[1] - a[1]) > abs(b[0] - a[0]) else (0, 0.02)
    bar = lambda p, q, high: solid("iron", [(p[0] - side[0], p[1] - side[1], p[2]), (q[0] - side[0], q[1] - side[1], q[2]), (q[0] - side[0], q[1] - side[1], q[2] + high), (p[0] - side[0], p[1] - side[1], p[2] + high)],
                                   [(p[0] + side[0], p[1] + side[1], p[2]), (q[0] + side[0], q[1] + side[1], q[2]), (q[0] + side[0], q[1] + side[1], q[2] + high), (p[0] + side[0], p[1] + side[1], p[2] + high)])
    bar(at(0, 0.95), at(1, 0.95), 0.05)
    bar(at(0, 0.1), at(1, 0.1), 0.03)
    for n in range(count + 1):
        x, y, z = at(n / count, 0)
        half = 0.03 if n in (0, count) else 0.012
        box("iron", x - half, x + half, y - half, y + half, z, z + 0.95)


def lean_to(low_edge, high_edge, out):
    """A roof of dark metal: two points of the lower edge and two of the upper one, in the same order."""
    down = lambda ps, by: [(u, v, z - by) for u, v, z in ps]
    ring = [*low_edge, *high_edge[::-1]]
    solid("roof", down(ring, 0.05), down(ring, -0.1))
    solid("trim", down(ring, 0.17), down(ring, 0.05))
    # The gutter.
    a, b = low_edge
    solid("iron", [(p[0], p[1], p[2] - d) for p, d in ((a, 0.12), (b, 0.12), (b, 0), (a, 0))], [(p[0] + out[0] * 0.13, p[1] + out[1] * 0.13, p[2] - d) for p, d in ((a, 0.12), (b, 0.12), (b, 0), (a, 0))])


def main_house():
    box("plinth", 0.05, LENGTH - 0.05, 0.05, WIDTH - 0.05, -2.4, 0)
    street = Wall((0, 0), (0, WIDTH), (-1, 0))
    street.window(2.1, 3.4, 4.0, 5.3, lit=True)
    street.window(5.0, 6.25, 4.0, 5.35)
    street.window(6.8, 8.15, 1.15, 2.6)
    front = Wall((0, 0), (LENGTH, 0), (0, -1))
    front.window(0.35, 2.3, 4.5, 5.2, panes=2)
    front.boards(2.3, 4.15, 4.5, 5.2)
    front.window(4.15, 5.2, 4.5, 5.2, lit=True)
    front.window(8.2, 9.3, 1.1, 2.5)
    front.window(10.3, 11.2, 4.1, 5.2)
    garden = Wall((0, WIDTH), (LENGTH, WIDTH), (0, 1))
    garden.window(1.0, 2.8, 0.3, 2.5, panes=2, lit=True)
    garden.window(4.4, 6.2, 1.1, 2.5, panes=2)
    garden.window(8.2, 9.8, 1.1, 2.5, panes=2)
    for a in (1.2, 4.6, 8.4):
        garden.window(a, a + 1.3, 4.0, 5.2, lit=a == 4.6)
    back = Wall((LENGTH, 0), (LENGTH, WIDTH), (1, 0))
    back.window(2.2, 3.4, 4.0, 5.3)
    back.window(5.1, 6.3, 4.0, 5.3)
    for wall in (street, front, garden, back):
        wall.plaster(0, EAVE)
    for u, out in ((0, -1), (LENGTH, 1)):
        face("plaster", [(u, 0, EAVE), (u, WIDTH, EAVE), (u, WIDTH / 2, RIDGE)], (out, 0, 0))
    # The basement's gate, in the plinth.
    street.slab("gate", 5.0, 6.9, -1.6, -0.08, -0.1, 0.0)
    for along, z in ((2.8, 6.2), (5.4, 6.2), (7.5, 2.9)):
        street.slab("trim", along - 0.09, along + 0.09, z - 0.1, z + 0.1, 0, 0.05)

    slope = (RIDGE - EAVE) / (WIDTH / 2)
    over, end = 0.5, 0.5
    for sign in (-1, 1):
        edge = WIDTH / 2 + sign * (WIDTH / 2 + over)
        low, high = EAVE - slope * over, RIDGE
        plane = lambda by: [(-end, edge, low + by), (LENGTH + end, edge, low + by), (LENGTH + end, WIDTH / 2, high + by), (-end, WIDTH / 2, high + by)]
        solid("trim", plane(0.02), plane(0.17))
        solid("roof", plane(0.17), plane(0.27))
        # The seams of the sheet metal.
        for n in range(1, 21):
            u = -end + (LENGTH + 2 * end) * n / 21
            strip = lambda by: [(u - 0.025, edge, low + by), (u + 0.025, edge, low + by), (u + 0.025, WIDTH / 2, high + by), (u - 0.025, WIDTH / 2, high + by)]
            solid("roof", strip(0.27), strip(0.32))
        out = edge + sign * 0.06
        box("iron", -end, LENGTH + end, min(edge, out + sign * 0.07), max(edge, out + sign * 0.07), low + 0.1, low + 0.23)
    box("roof", -end, LENGTH + end, WIDTH / 2 - 0.12, WIDTH / 2 + 0.12, RIDGE + 0.2, RIDGE + 0.36)
    box("iron", 6.4, 6.75, 3.0, 3.35, RIDGE - 0.4, RIDGE + 0.5)
    for u in (0.3, LENGTH - 0.25):
        box("iron", u - 0.06, u + 0.06, -0.2, -0.08, -0.5, 5.1)
        solid("iron", [(u - 0.06, -0.2, 5.1), (u + 0.06, -0.2, 5.1), (u + 0.06, -0.08, 5.1), (u - 0.06, -0.08, 5.1)], [(u - 0.06, -0.6, 5.55), (u + 0.06, -0.6, 5.55), (u + 0.06, -0.48, 5.55), (u - 0.06, -0.48, 5.55)])
    # The lamp by the door.
    box("iron", 1.05, 1.15, -0.45, 0, 3.3, 3.36)
    solid("iron", [(1.1 + dx, -0.4 + dy, 2.98) for dx, dy in ((-0.2, -0.2), (0.2, -0.2), (0.2, 0.2), (-0.2, 0.2))], [(1.1 + dx, -0.4 + dy, 3.31) for dx, dy in ((-0.05, -0.05), (0.05, -0.05), (0.05, 0.05), (-0.05, 0.05))])
    # A small balcony toward the garden.
    box("stone", 0.7, 3.1, WIDTH, WIDTH + 1.3, 0.1, 0.24)
    for a, b in (((0.75, WIDTH + 1.25), (3.05, WIDTH + 1.25)), ((0.75, WIDTH), (0.75, WIDTH + 1.25)), ((3.05, WIDTH), (3.05, WIDTH + 1.25))):
        rail(a, b, 0.24, 0.24)


def porch():
    """The way in, on the long side."""
    door_at, far, deep, begin = 3.7, 7.2, 1.8, 1.9
    roof = lambda v: 3.7 + 0.5 * v
    box("plinth", door_at + 0.05, far - 0.05, -deep + 0.05, 0, -2.4, 0)
    front = Wall((door_at, -deep), (far, -deep), (0, -1))
    front.window(0.4, 1.85, 0.6, 2.5, panes=2, lit=True)
    front.boards(0.4, 1.85, 0.08, 0.52)
    front.plaster(0, roof(-deep))
    side = Wall((door_at, -deep), (door_at, 0), (-1, 0))
    side.boards(0.45, 1.5, 0.45, 2.45)
    side.plaster(0, (roof(-deep), roof(0)))
    for a, b, low, high in ((0.38, 0.45, 0.45, 2.52), (1.5, 1.57, 0.45, 2.52), (0.38, 1.57, 2.45, 2.52)):
        side.slab("trim", a, b, low, high, -0.02, 0.05)
    circle = lambda r, depth: [side.at(0.975 + r * math.cos(n * math.pi / 8), 1.85 + r * math.sin(n * math.pi / 8), depth) for n in range(16)]
    solid("trim", circle(0.27, 0), circle(0.27, 0.05))
    face("lit", circle(0.2, 0.07), (-1, 0, 0))
    Wall((far, -deep), (far, 0), (1, 0)).plaster(0, (roof(-deep), roof(0)))
    # Over the landing the roof is boxed in.
    ring = lambda u: [(u, -deep, 2.55), (u, 0, 2.55), (u, 0, roof(0)), (u, -deep, roof(-deep))]
    solid("plaster", ring(begin), ring(door_at))
    lean_to([(begin - 0.2, -deep - 0.4, roof(-deep - 0.4) + 0.12), (far + 0.25, -deep - 0.4, roof(-deep - 0.4) + 0.12)], [(begin - 0.2, 0, roof(0) + 0.12), (far + 0.25, 0, roof(0) + 0.12)], (0, -1))
    box("stone", begin, door_at, -2, 0, -1.4, 0.4)
    steps = 5
    for n in range(steps):
        box("stone", begin, door_at, -2 - 0.32 * (n + 1), -2 - 0.32 * n, -1.4, 0.4 - (n + 1) * 1.0 / (steps + 0.5))
    rail((begin + 0.06, -0.05), (begin + 0.06, -2), 0.4, 0.4)
    rail((begin + 0.06, -2), (begin + 0.06, -2 - 0.32 * steps), 0.4, -0.5)
    box("iron", begin - 0.16, begin + 0.02, -1.5, -0.6, 1.0, 1.2)
    for n in range(6):
        v = -1.43 + n * 0.15
        box("flowers" if n % 2 else "leaves", begin - 0.17, begin + 0.03, v - 0.08, v + 0.08, 1.18, 1.34 + 0.05 * (n % 3))


def bay():
    """The room that sticks out of the gable, with its awning."""
    left, right, deep = 0.9, 4.6, 1.2
    roof = lambda u: 3.7 + 0.55 * u
    box("plinth", -deep + 0.05, 0, left + 0.05, right - 0.05, -2.4, 0)
    front = Wall((-deep, left), (-deep, right), (-1, 0))
    front.window(0.2, 3.5, 1.25, 2.65, panes=4)
    front.boards(0.2, 3.5, 0.35, 1.18)
    front.plaster(0, roof(-deep))
    side = Wall((-deep, left), (0, left), (0, -1))
    side.window(0.2, 0.85, 1.2, 2.55)
    side.boards(0.2, 0.85, 0.3, 1.13)
    side.boards(0.2, 0.85, 2.57, 2.98)
    side.plaster(0, (roof(-deep), roof(0)))
    Wall((-deep, right), (0, right), (0, 1)).plaster(0, (roof(-deep), roof(0)))
    lean_to([(-deep - 0.35, left - 0.45, roof(-deep - 0.35) + 0.12), (-deep - 0.35, right + 0.4, roof(-deep - 0.35) + 0.12)], [(0, left - 0.45, roof(0) + 0.12), (0, right + 0.4, roof(0) + 0.12)], (-1, 0))
    box("iron", -deep - 0.2, -deep - 0.08, left - 0.1, left + 0.02, -0.5, 2.75)
    a, b, top, foot = left + 0.12, right - 0.1, 2.72, 1.75
    cloth = [(-deep - 0.05, a, top), (-deep - 0.05, b, top), (-deep - 1.0, b, foot), (-deep - 1.0, a, foot)]
    solid("awning", cloth, [(u, v, z + 0.03) for u, v, z in cloth])
    box("awning", -deep - 1.02, -deep - 0.98, a, b, foot - 0.2, foot + 0.02)
    for v in (a, b):
        solid("trim", [(-deep, v - 0.02, 1.95), (-deep, v + 0.02, 1.95), (-deep, v + 0.02, 1.99), (-deep, v - 0.02, 1.99)], [(-deep - 1, v - 0.02, foot - 0.04), (-deep - 1, v + 0.02, foot - 0.04), (-deep - 1, v + 0.02, foot), (-deep - 1, v - 0.02, foot)])


def annex():
    """The lower part at the far end, which only the map knows of."""
    near, far, left, right = LENGTH, 16.0, 2.0, 7.2
    box("plinth", near, far - 0.05, left + 0.05, right - 0.05, -2.4, 0)
    end = Wall((far, left), (far, right), (1, 0))
    end.window(1.6, 3.6, 1.0, 2.3, panes=2)
    end.plaster(0, 2.7)
    for v, out in ((left, -1), (right, 1)):
        wall = Wall((near, v), (far, v), (0, out))
        wall.window(1.4, 2.6, 1.1, 2.3)
        wall.plaster(0, (3.4, 2.7))
    slope = 0.7 / (far - near)
    lean_to([(far + 0.4, left - 0.35, 2.82 - slope * 0.4), (far + 0.4, right + 0.35, 2.82 - slope * 0.4)], [(near, left - 0.35, 3.52), (near, right + 0.35, 3.52)], (1, 0))


def linear(color):
    return [round(((int(color[i:i + 2], 16) / 255 + 0.055) / 1.055) ** 2.4, 4) for i in (1, 3, 5)]


def write(name, kinds):
    blob, views, accessors, primitives, materials = b"", [], [], [], []

    def add(rows, form, count, kind, component, **extra):
        nonlocal blob
        data = b"".join(struct.pack(form, *row) for row in rows)
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(data)})
        blob += data + b"\0" * (-len(data) % 4)
        accessors.append({"bufferView": len(views) - 1, "componentType": component, "count": count, "type": kind, **extra})
        return len(accessors) - 1

    for kind in kinds:
        triangles = faces[kind]
        corners = [(p, t[3]) for t in triangles for p in t[:3]]
        index = {}
        order = [index.setdefault((tuple(round(x, 4) for x in p), tuple(round(x, 4) for x in n)), len(index)) for p, n in corners]
        points = [p for p, _ in index]
        assert len(points) < 65_536
        primitives.append({
            "attributes": {
                "POSITION": add(points, "<3f", len(points), "VEC3", 5126, min=[min(p[i] for p in points) for i in range(3)], max=[max(p[i] for p in points) for i in range(3)]),
                "NORMAL": add([n for _, n in index], "<3f", len(points), "VEC3", 5126),
            },
            "indices": add([(i,) for i in order], "<H", len(order), "SCALAR", 5123),
            "material": len(materials),
        })
        materials.append({"name": kind, "pbrMetallicRoughness": {"baseColorFactor": [*linear(COLORS[kind]), 1], "metallicFactor": 0, "roughnessFactor": 0.9}})
    text = json.dumps({
        "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}], "meshes": [{"primitives": primitives}],
        "materials": materials, "accessors": accessors, "bufferViews": views, "buffers": [{"byteLength": len(blob)}],
    }, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    size = 12 + 8 + len(text) + 8 + len(blob)
    OUT.mkdir(exist_ok=True)
    (OUT / f"{name}.glb").write_bytes(struct.pack("<4sII", b"glTF", 2, size) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(blob), b"BIN\0") + blob)
    print(name, sum(len(faces[k]) for k in kinds), "triangles", size // 1000, "kB")


if __name__ == "__main__":
    for part in (main_house, porch, bay, annex):
        part()
    write("villa-house", [k for k in COLORS if k not in ("glass", "lit")])
    write("villa-glass", ["glass"])
    write("villa-lit", ["lit"])
