"""
Builds vector tiles of the inner city's houses from Overpass JSON and Bebyggelseregistret, the
National Heritage Board's register of buildings (CC0): python3 scripts/house_tiles.py
<register directory> <overpass.json>...  (needs shapely)
The app makes the rest of the region's houses itself, see apps/web/src/houses.provider.ts.

A house has the color, material and roof the map or the register has for it. What neither knows
is in the style of its time (src/data/house-styles.json), by the year the register says it's from
or, failing that, that of the houses around it. For the rest of the region, house-years.json has
the style most houses have, per 300 m.

The register's files are pages of its API's answers: https://kulturarvsdata.se/ksamsok/api?
method=search&version=1.1&hitsPerPage=250&startRecord=1&query=itemType=Byggnad AND
boundingBox=/WGS84 "17.98 59.265 18.15 59.37", and for the years "17.5 59.0 18.7 59.75" with
recordSchema=presentation, in the subdirectory years.

Mapbox's "building" layer draws windows only on walls that are given as lines of their own,
skips houses with courtyards, and skips houses reaching more than 12 m outside their tile.
So every wall towards the open is written as a line, and such houses are cut in pieces.
"""
import collections, glob, html, json, math, os, re, statistics, struct, sys
from shapely import STRtree, box, make_valid
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import split, polygonize, unary_union

# How far a house may reach outside its tile: Mapbox allows 163, in units half this size.
Z, EXTENT, PADDING = 15, 4096, 80
# The tiles made, west, north, east and south: the city between the tolls, and around Globen.
AREAS = [(18023, 9632, 18032, 9640), (18025, 9642, 18032, 9645)]
WEB = os.path.join(os.path.dirname(__file__), "../apps/web")
STYLES = json.load(open(f"{WEB}/src/data/house-styles.json"))
OFFICES = len(STYLES) - 1
MATERIALS = {"brick": "#b9705a", "plaster": None, "wood": "#c4604a", "concrete": "#cfcac0", "stone": "#cdc3b0", "glass": "#a9bcc8", "metal": "#b4bcc2"}
ROOF_MATERIALS = {"roof_tiles": "#b97a64", "copper": "#7fae9b", "metal": "#7c8184", "tar_paper": "#77757a", "slate": "#6f7479", "grass": "#93a878"}
NAMES = {"white": "#ffffff", "black": "#2c2c2e", "grey": "#9a9a9a", "gray": "#9a9a9a", "red": "#b5533f", "brown": "#8a5a40", "yellow": "#e6c25c", "beige": "#e5d9bd",
         "orange": "#d98a4b", "green": "#7c9a72", "blue": "#7192b5", "pink": "#e0a9a0", "darkred": "#8a3b30", "lightgrey": "#c9c9c9", "lightgray": "#c9c9c9", "cream": "#efe5c8",
         "maroon": "#7c3a34", "silver": "#bcc0c4", "tan": "#cdb38b", "lightyellow": "#f0e6b8", "darkgrey": "#6b6b6b", "darkgray": "#6b6b6b"}
SHAPES = {"gabled": "gabled", "hipped": "hipped", "half-hipped": "hipped", "mansard": "mansard", "gambrel": "mansard", "pyramidal": "pyramidal", "skillion": "skillion", "flat": "flat"}
BLOCKY = {"office", "commercial", "retail", "industrial", "warehouse", "hotel", "hospital", "parking", "garage", "garages", "supermarket", "school", "university", "sports_hall", "train_station", "transportation", "roof", "service"}
SMALL = {"ship": 5, "boat": 4, "houseboat": 4, "garage": 3, "garages": 3, "shed": 3, "hut": 3, "carport": 3, "roof": 4, "kiosk": 3.5, "service": 4, "house": 6.5, "detached": 6.5, "terrace": 6.5, "semidetached_house": 6.5, "church": 15}

# What OpenStreetMap doesn't say: Mälarterrassen at Slussen is two low glass houses with plants on the roof,
# and at Sergels torg Kulturhuset is of concrete, with its glass front in sergel.py, and the way to the metro a low pavilion.
GLASS_HOUSE = {"height": "4.6", "building:levels": "1", "building:colour": "#9db4c0", "roof:shape": "flat", "roof:material": "grass"}
TOLD = {1391913204: GLASS_HOUSE, 1391913205: GLASS_HOUSE,
        40859302: {"height": "23", "building:levels": "5", "building:colour": "#c9c5bb", "roof:shape": "flat", "roof:material": "tar_paper"},
        40859304: {"height": "4.2", "building:levels": "1", "building:colour": "#9db4c0", "roof:shape": "flat", "roof:material": "metal"}}

# The register's words, for plaster; brick and wood have their own reds and browns.
SPOKEN = {"Gul": ["#e8c67c", "#e3b968", "#ecd598"], "Röd": ["#c47a62", "#b96c56"], "Beige": ["#e4d3b0", "#dcc8a2", "#e9dcc0"], "Brun": ["#b08a6a", "#a37a5c", "#bd9a78"],
          "Vit": ["#f3f0e8", "#ece8de"], "Grå": ["#c3c1bc", "#b3b2af", "#cfccc4"], "Grön": ["#b5c0a0", "#a5b494", "#c3cbb0"], "Rosa": ["#e6bdaa", "#dfae9c"],
          "Orange": ["#dc9c68", "#d58e5a"], "Blå": ["#a9bcc8", "#98afbf"], "Svart": ["#5d5c5e"], "Lila": ["#b9a9bd"], "Turkos": ["#9cc0ba"]}
BRICK = {"Gul": ["#d9bb82", "#d1b078"], "Röd": ["#ad6450", "#a35a47", "#b66f59"], "Brun": ["#8f6450", "#835a49"]}
WOOD = {"Röd": ["#a04c3e", "#a85445"], "Brun": ["#8a6248", "#94694c"]}
# In order: the first word found in the register's roofing decides.
ROOFING = [("Koppar", ["#7fae9b", "#89b3a2"]), ("Lertegel", ["#b0654d", "#a85c46", "#ba7259"]), ("Betong", ["#a5624e", "#8d5a4b", "#7a7678"]), ("Takpannor", ["#ad6751", "#a05d49"]),
           ("Papp", ["#6a696d", "#757478"]), ("Skiffer", ["#666c72"]), ("Plåt", ["#6a6e72", "#74787b", "#6b4f47", "#83888a"])]
TOPS = [("Mansard", "mansard"), ("Valm", "hipped"), ("Tält", "pyramidal"), ("Sadel", "gabled"), ("Plan", "flat"), ("Pulpet", "skillion"), ("Motfall", "flat"), ("Säteri", "mansard")]

LAT = 59.32
MX, MY = 111320 * math.cos(math.radians(LAT)), 111320.0


def number(value):
    found = re.match(r"\s*(\d+(?:[.,]\d+)?)", value or "")
    return float(found[1].replace(",", ".")) if found else None


def color(value):
    value = (value or "").strip().lower().replace(" ", "").replace("_", "").split(";")[0]
    value = NAMES.get(value, value)
    if re.fullmatch(r"#[0-9a-f]{3}", value):
        value = "#" + "".join(c * 2 for c in value[1:])
    if not re.fullmatch(r"#[0-9a-f]{6}", value):
        return None
    # Lighter and calmer, to sit with the drawn map: "black" and "orange" are never quite that.
    rgb = [int(value[i:i + 2], 16) * 0.62 + 218 * 0.38 for i in (1, 3, 5)]
    gray = sum(rgb) / 3
    calm = min(1, 45 / max(1, max(rgb) - gray))
    return "#" + "".join(f"{round(gray + (c - gray) * calm):02x}" for c in rgb)


def polygons_of(element):
    ring = lambda points: [((p["lon"]) * MX, p["lat"] * MY) for p in points]
    if element["type"] == "way":
        points = element.get("geometry") or []
        shapes = [Polygon(ring(points))] if len(points) >= 4 else []
    else:
        lines = {"outer": [], "inner": []}
        for member in element.get("members", []):
            if member.get("geometry") and len(member["geometry"]) > 1:
                lines["inner" if member.get("role") == "inner" else "outer"].append(LineString(ring(member["geometry"])))
        area = unary_union(list(polygonize(unary_union(lines["outer"])))) if lines["outer"] else Polygon()
        holes = unary_union(list(polygonize(unary_union(lines["inner"])))) if lines["inner"] else Polygon()
        shapes = [area.difference(holes)]
    for shape in shapes:
        shape = shape if shape.is_valid else make_valid(shape)
        for part in getattr(shape, "geoms", [shape]):
            if part.geom_type == "Polygon" and part.area > 8:
                yield part.simplify(0.15)


def without_holes(shape):
    """Cuts a house across its courtyards, the short way, until no piece goes round one."""
    if not shape.interiors:
        return [shape]
    hole = max(shape.interiors, key=lambda r: Polygon(r).area)
    center = Polygon(hole).centroid
    west, south, east, north = shape.bounds
    reach = (east - west) + (north - south)
    best = None
    for angle in range(0, 180, 15):
        dx, dy = math.cos(math.radians(angle)) * reach, math.sin(math.radians(angle)) * reach
        line = LineString([(center.x - dx, center.y - dy), (center.x + dx, center.y + dy)])
        length = line.intersection(shape).length
        if best is None or length < best[0]:
            best = (length, line)
    return [piece for half in split(shape, best[1]).geoms if half.geom_type == "Polygon" and half.area > 4 for piece in without_holes(half)]


def tile_xy(x, y):
    lon, lat, n = x / MX, math.radians(y / MY), 2 ** Z
    return (lon + 180) / 360 * n, (1 - math.asinh(math.tan(lat)) / math.pi) / 2 * n


def tile_line(tile, vertical):
    n = 2 ** Z
    if vertical:
        x = (tile / n * 360 - 180) * MX
        return LineString([(x, 50 * MY), (x, 70 * MY)])
    y = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * tile / n)))) * MY
    return LineString([(0, y), (40 * MX, y)])


def in_tiles(shape):
    """The pieces with the tile each belongs to; cut at the border only where it reaches too far."""
    c = shape.representative_point()
    x, y = tile_xy(c.x, c.y)
    tx, ty = int(x), int(y)
    points = [tile_xy(px, py) for px, py in shape.exterior.coords]
    room = PADDING / EXTENT
    for vertical, at, values in ((True, tx, [p[0] for p in points]), (False, ty, [p[1] for p in points])):
        for border, over in ((at, min(values) < at - room), (at + 1, max(values) > at + 1 + room)):
            if over:
                pieces = [g for g in split(shape, tile_line(border, vertical)).geoms if g.geom_type == "Polygon" and g.area > 2]
                if len(pieces) > 1:
                    return [p for piece in pieces for p in in_tiles(piece)]
    return [((tx, ty), shape)]


def shared_spot(shape, tiles):
    """Where the pieces of a cut house all take the ground's height: on the border between two of its
    tiles, as each tile knows only its own ground."""
    (ax, ay), *others = sorted(tiles)
    if others:
        bx, by = others[-1]
        met = shape.intersection(tile_line(bx, True) if bx != ax else tile_line(by, False))
        if not met.is_empty: return met.centroid
    return shape.centroid


# --- The register of buildings ---
def register(directory):
    """Every building in it: where, the year it was finished, facade, roofing and roof."""
    for name in glob.glob(f"{directory}/*.xml"):
        for record in re.findall(r"<rdf:RDF.*?</rdf:RDF>", open(name, encoding="utf8").read(), re.S):
            points = re.findall(r"(1[78]\.\d+),(59\.\d+)", " ".join(re.findall(r"<gml:coordinates[^>]*>([^<]*)<", record)))
            if not points: continue
            said = lambda tag, kind: " ".join(html.unescape(x) for x in re.findall(rf"<ns5:type>{kind}</ns5:type>\s*<ns5:{tag}>([^<]*)<", record))
            x, y = (statistics.mean(float(p[i]) for p in points) for i in (0, 1))
            colors = re.search(r"<ns5:itemColor>([^<]*)<", record)
            yield {"at": Point(x * MX, y * MY), "year": built(record), "color": colors[1].split(",")[0].split(" ")[0] if colors else None,
                   "facade": said("material", "Fasadmaterial"), "roofing": said("material", "Taktäckningsmaterial"), "top": said("desc", "Takform")}


def built(record):
    year = re.search(r"Nybyggnadsår: (\d{4})(?: - (\d{4}))?", record)
    return int(year[2] or year[1]) if year else None


style_of = lambda year: next(i for i, style in enumerate(STYLES) if year <= style["until"])


def write_years(directory):
    """The most usual style per quarter of a tile, for the houses the app makes itself."""
    squares = collections.defaultdict(collections.Counter)
    for name in glob.glob(f"{directory}/years/*.xml"):
        for record in re.findall(r"<pres:item .*?</pres:item>", open(name, encoding="utf8").read(), re.S):
            at, year = re.search(r">(1[78]\.\d+),(59\.\d+)", record), built(record)
            if not at or not year: continue
            x, y = tile_xy(float(at[1]) * MX, float(at[2]) * MY)
            squares[f"{int(x * 2)}/{int(y * 2)}"][style_of(year)] += 1
    with open(f"{WEB}/src/data/house-years.json", "w") as file:
        json.dump({key: count.most_common(1)[0][0] for key, count in sorted(squares.items())}, file, separators=(",", ":"))
    return len(squares)


def facade_color(entry, pick):
    """What the register says of a facade, as a color."""
    told, material = entry["color"], entry["facade"]
    if "Tegel" in material and "Puts" not in material:
        # Brick without a color is red, and mostly yellow or brown from the fifties on.
        return pick(BRICK.get(told) or SPOKEN.get(told) or BRICK["Röd" if (entry["year"] or 0) < 1950 else ("Gul", "Röd", "Brun")[hash_of(entry) % 3]])
    if told in SPOKEN: return pick(WOOD.get(told, SPOKEN[told]) if "Trä" in material else SPOKEN[told])
    if "Betong" in material: return pick(["#cfcac0", "#c4bfb5"])
    if "Glas" in material: return "#a9bcc8"
    return None


hash_of = lambda entry: int(entry["at"].x * 7 + entry["at"].y * 13)


def shaded(value, step):
    """A shade lighter or darker, so houses in a row differ."""
    return "#" + "".join(f"{max(0, min(255, round(int(value[i:i + 2], 16) * (1 + step * 0.035)))):02x}" for i in (1, 3, 5))


def chimneys(shape, height, style, roof):
    """Where a tall house has chimneys, or its lift and fans: small boxes along the middle."""
    if height < 9 or shape.area < 160 or roof == "pyramidal": return []
    old = style <= 5
    box_ = shape.minimum_rotated_rectangle
    if box_.geom_type != "Polygon": return []
    a, b, c = (box_.exterior.coords[i] for i in range(3))
    if math.dist(a, b) < math.dist(b, c): a, b, c = b, c, box_.exterior.coords[3]
    length, width = math.dist(a, b), math.dist(b, c)
    ux, uy, vx, vy = (b[0] - a[0]) / length, (b[1] - a[1]) / length, (c[0] - b[0]) / width, (c[1] - b[1]) / width
    size = (1.7, 0.9) if old else (4.2, 2.8)
    count = min(5 if old else 2, max(1, round(length / (11 if old else 26))))
    found = []
    for i in range(count):
        for across in (0.5, 0.3, 0.7):
            along = (i + 0.5) / count * length
            x, y = a[0] + ux * along + vx * across * width, a[1] + uy * along + vy * across * width
            corners = [(x + ux * p * size[0] / 2 + vx * q * size[1] / 2, y + uy * p * size[0] / 2 + vy * q * size[1] / 2) for p, q in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
            piece = Polygon(corners)
            if shape.buffer(-2.2).contains(piece):
                found.append(piece); break
    return found


# --- Vector tile encoding ---
def varint(n):
    out = bytearray()
    while n > 127:
        out.append(n & 127 | 128); n >>= 7
    out.append(n)
    return bytes(out)
field = lambda number, data: varint(number << 3 | 2) + varint(len(data)) + data
integer = lambda number, value: varint(number << 3) + varint(value)
zigzag = lambda n: (n << 1) ^ (n >> 31)


class Layer:
    def __init__(self):
        self.keys, self.values, self.features = {}, {}, []

    def add(self, fid, kind, rings, props):
        tags = []
        for key, value in props.items():
            tags += [self.keys.setdefault(key, len(self.keys)), self.values.setdefault((type(value).__name__, value), len(self.values))]
        geometry, x, y = [], 0, 0
        for ring in rings:
            points = ring[:-1] if kind == 3 else ring
            for i, (px, py) in enumerate(points):
                if i == 0: geometry.append(1 << 3 | 1)
                if i == 1: geometry.append(len(points) - 1 << 3 | 2)
                geometry += [zigzag(px - x) & 0xFFFFFFFF, zigzag(py - y) & 0xFFFFFFFF]; x, y = px, py
            if kind == 3: geometry.append(15)
        self.features.append(field(2, integer(1, fid) + field(2, b"".join(map(varint, tags))) + integer(3, kind) + field(4, b"".join(map(varint, geometry)))))

    def encode(self):
        def value(kind, v):
            if kind == "str": return field(1, v.encode())
            if kind == "int": return integer(4, v % 2 ** 64)  # int64: negative as its complement
            return varint(3 << 3 | 1) + struct.pack("<d", v)
        body = integer(15, 2) + field(1, b"houses") + b"".join(self.features)
        body += b"".join(field(3, k.encode()) for k in self.keys) + b"".join(field(4, value(*v)) for v in self.values) + integer(5, EXTENT)
        return field(3, body)


def main(directory, files):
    squares = write_years(directory)
    houses, seen = [], set()
    for name in files:
        for element in json.load(open(name))["elements"]:
            key = (element["type"], element["id"])
            tags = {**element.get("tags", {}), **TOLD.get(element["id"], {})}
            if key in seen or tags.get("location") == "underground" or (number(tags.get("layer")) is not None and tags["layer"].startswith("-")): continue
            seen.add(key)
            for shape in polygons_of(element): houses.append((element["id"], tags, shape))
    shapes = [shape for _, _, shape in houses]
    tree = STRtree(shapes)
    known = []
    for _, tags, _ in houses:
        levels, height = number(tags.get("building:levels")), number(tags.get("height"))
        known.append(height or (levels * 3.3 + (number(tags.get("roof:levels")) or 0) * 2.8 + 1.5 if levels else None))
    # Each house's entry in the register: the one on it, or else beside it.
    entries = [None] * len(houses)
    beside = []
    for entry in register(directory):
        on = [i for i in tree.query(entry["at"], predicate="within")]
        if on:
            if not entries[on[0]] or entry["color"]: entries[on[0]] = entry
        else: beside.append(entry)
    for entry in beside:
        near = min(tree.query(entry["at"].buffer(12)), key=lambda i: shapes[i].distance(entry["at"]), default=None)
        if near is not None and not entries[near] and shapes[near].area > 40: entries[near] = entry
    years = [number((tags.get("start_date") or "")[:4]) or (entries[i] or {}).get("year") for i, (_, tags, _) in enumerate(houses)]
    dated = [i for i, year in enumerate(years) if year]
    dates = STRtree([shapes[i] for i in dated])
    layers, nid, real_color, real_roof, cut, extras = {}, 1, 0, 0, 0, 0
    for i, (osm, tags, shape) in enumerate(houses):
        kind = tags.get("building", "yes")
        afloat = kind in ("ship", "boat", "houseboat")
        height = known[i] or SMALL.get(kind)
        if not height:
            around = [known[j] for j in tree.query(shape.buffer(90)) if known[j] and shapes[j].area > 120]
            height = 4 if shape.area < 45 else statistics.median(around) if around else 9
            if shape.area < 120: height = min(height, 7)
        base = number(tags.get("min_height")) or (number(tags.get("building:min_level")) or 0) * 3.3
        height = max(height, base + 2.5)
        entry = entries[i]
        year = years[i]
        if not year:
            around = [years[dated[j]] for j in dates.query(shape.buffer(60))] or [years[dated[j]] for j in dates.query(shape.buffer(200))]
            year = statistics.median_low(around) if around else 1965
        levels = number(tags.get("building:levels"))
        office = kind in ("office", "commercial", "retail") and year > 1935 and height > 8
        style_id = OFFICES if office else style_of(year)
        style = STYLES[style_id]
        pick = lambda colors, salt=7919: colors[osm * salt % len(colors)]
        small = height < 9 and shape.area < 350 and not afloat and kind not in BLOCKY
        wall = color(tags.get("building:colour")) or (facade_color(entry, pick) if entry else None) or MATERIALS.get(tags.get("building:material"))
        real_color += bool(wall)
        wall = wall or ("#e8e6e0" if afloat else pick(style["villas"] if small and style["villas"] else style["walls"]))
        roof_color = color(tags.get("roof:colour")) or ROOF_MATERIALS.get(tags.get("roof:material")) or (next((pick(colors, 104729) for word, colors in ROOFING if word in entry["roofing"]), None) if entry else None)
        roof = SHAPES.get(tags.get("roof:shape")) or (next((top for word, top in TOPS if word in entry["top"]), None) if entry else None)
        real_roof += bool(roof)
        if not roof:
            roof = "flat" if afloat or kind in BLOCKY or height > 30 else "gabled" if small else style["roof"] if height >= 9 else "flat"
        roof_color = roof_color or pick(style["roofs"], 104729)
        wall, roof_color = shaded(wall, osm % 5 - 2), shaded(roof_color, osm // 5 % 3 - 1)
        floors = max(1, round(levels or (height - base) / style["floor"]))
        pieces = [placed for piece in without_holes(shape) for placed in in_tiles(piece)]
        cut += len(pieces) > 1
        outline = shape.boundary
        spot = tile_xy(*shared_spot(shape, {tile for tile, _ in pieces}).coords[0]) if len(pieces) > 1 else None
        # Roofs that slope would leave a valley where a house has been cut, and a parapet a line.
        if spot: roof = "flat"
        near = [shapes[j] for j in tree.query(shape.buffer(1)) if j != i]
        standing = []
        for (tx, ty), piece in pieces:
            to_tile = lambda p: (lambda q: (round((q[0] - tx) * EXTENT), round((q[1] - ty) * EXTENT)))(tile_xy(*p))
            ring = []
            for point in map(to_tile, piece.exterior.coords):
                if not ring or ring[-1] != point: ring.append(point)
            if len(ring) < 4 or ring[0] != ring[-1]: continue
            area = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:]))
            if area == 0: continue
            if area < 0: ring.reverse()
            layer = layers.setdefault((tx, ty), Layer())
            nid += 1
            layer.add(nid, 3, [ring], {"source_id": nid, "height": round(float(height), 1), "min_height": round(float(base), 1), "roof": roof,
                                       "wall": wall, "roof_color": roof_color, "style": style_id, "floors": floors,
                                       **({"ground_u": round((spot[0] - tx) * EXTENT), "ground_v": round((spot[1] - ty) * EXTENT)} if spot else {})})
            standing.append(((tx, ty), piece, nid))
            if height - base < 4: continue
            for a, b in zip(piece.exterior.coords, piece.exterior.coords[1:]):
                edge = LineString([a, b])
                if edge.length < 1.5: continue
                samples = [edge.interpolate(f, normalized=True) for f in (0.15, 0.5, 0.85)]
                # Not where it was cut.
                if outline.distance(samples[1]) > 0.4: continue
                hidden = sum(any(other.distance(p) < 0.4 for other in near) for p in samples) / 3
                ends = [to_tile(a), to_tile(b)]
                if ends[0] == ends[1]: continue
                layer.add(nid, 2, [ends], {"source_id": nid, "cross_perc": round(hidden, 2), "distance_to_road": 10.0, "height": round(float(height), 1), "min_height": round(float(base), 1)})
        for piece in chimneys(shape, height, style_id, roof) if not base else []:
            # In the tile of the piece of house it stands on, whose ground it shares.
            home = next((s for s in standing if s[1].buffer(0.1).contains(piece)), None)
            if not home: continue
            (tx, ty), _, on = home
            points = [(round((q[0] - tx) * EXTENT), round((q[1] - ty) * EXTENT)) for q in (tile_xy(*p) for p in piece.exterior.coords)]
            if sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(points, points[1:])) < 0: points.reverse()
            nid += 1; extras += 1
            up = height + (2 if style_id <= 5 else 1.8)
            layers[(tx, ty)].add(nid, 3, [points], {"source_id": nid, "height": round(float(up), 1), "min_height": round(float(height - 1), 1), "roof": "flat",
                                                    "wall": "#a97562" if style_id <= 3 else "#cfc6b8" if style_id <= 5 else "#b5b6b5", "roof_color": "#6b6b6d", "on": on})
    total = 0
    for west, north, east, south in AREAS:
        for x in range(west, east + 1):
            os.makedirs(f"{WEB}/public/houses/{x}", exist_ok=True)
            for y in range(north, south + 1):
                data = layers.get((x, y), Layer()).encode()
                total += len(data)
                with open(f"{WEB}/public/houses/{x}/{y}.pbf", "wb") as file: file.write(data)
    with open(f"{WEB}/src/data/house-tiles.json", "w") as file: json.dump(AREAS, file)
    print(f"{len(houses)} houses, {real_color} with a real color, {real_roof} with a real roof, {len(dated)} with a year, {extras} chimneys, {squares} squares, {cut} cut, {total / 1e6:.1f} MB")


main(sys.argv[1], sys.argv[2:])
