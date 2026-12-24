"""Sergels torg, for rebuilt.py: Plattan lies a floor below the streets, with stairs up to
Drottninggatan and Kulturhuset, a ramp between them, and shops and the way to the metro under
the streets around it. After OpenStreetMap. The elevation model has the square as it was when
the streets over it were being rebuilt.
"""
from shapely.geometry import Polygon

ORIGIN = (18.0640, 59.3323)

# The square itself (OpenStreetMap's way 12108162, without a notch by the metro).
PLATTAN = [
    (-25.4, -3.6), (-27.6, 1), (2.2, 14.1), (8.5, 14.9), (15.1, 14.1), (22.6, 12.1), (29.5, 7.4), (33.5, 2.8), (35.6, -0.3), (39.5, -8.1),
    (26, -10.6), (27.4, -13.2), (30.9, -18.6), (9.5, -29.1), (8.5, -27.9), (6.9, -26), (-5.1, -31.7), (-17.3, -37.4), (-23.6, -25.2), (-27.9, -16.4),
]
# With the stairs and the ramp, which stand on its floor.
PIT = Polygon(PLATTAN).union(Polygon([(-17.3, -37.4), (-27.9, -16.4), (-33.2, -19.2), (-22.5, -40.1)])).union(Polygon([(-23.7, -40.5), (-21.8, -44.8), (9.5, -29.1), (6.9, -26)])).union(
    Polygon([(26, -10.6), (39.5, -8.1), (40.8, -14.1), (30.9, -18.6)])).buffer(0.1)

REGION = Polygon([(-52, -6), (-36, 22), (10, 80), (72, 78), (100, 66), (114, 34), (102, 4), (72, -10), (62, -14), (40, -30), (-26, -62), (-46, -30)])
BASE = "street"
# The slope down to it is behind its walls.
ZONES = {"pit": list(PIT.buffer(3.2, join_style="mitre").exterior.coords)}
MODEL = {"street": (8.6, 14), "pit": (5.5, 7.6)}
# Dug up at the time.
SKIP = [[(-32, 0), (0, 12), (20, 72), (34, 72), (36, 30), (32, 4), (44, -6), (40, -20)]]
# Along the edge, between where the model is right in the west and in the east.
# The fountain, as high as its water.
PADS = [([[(44, 33), (44, 26), (50, 15), (58, 8), (67, 8), (82, 15), (90, 22), (92, 31), (87, 45), (77, 53), (65, 52), (50, 43)]], 12)]
PINS = {"street": [(3, [(-31, 6, 9.9), (0, 20, 10.4), (10, 22, 10.6), (18, 21, 10.8), (27, 18, 11.1), (36, 11, 11.5), (42, 2, 11.7), (46, -7, 11.9)]), (4, [(-10, 34, 10.5), (12, 40, 10.8), (30, 36, 11.4)])]}

WALL_OUT = 0.2
WALLS = [[(40.8, -14.1), (30.9, -18.6), (25.5, -21.3), (9.5, -29.1), (-21.8, -44.8)][::-1], [(-33.2, -19.2), (-27.9, -16.4)][::-1]]
OPEN = [[(39.5, -8.1), (40.8, -14.1)], [(-21.8, -44.8), (-23.7, -40.5)], [(-22.5, -40.1), (-33.2, -19.2)]]
FRONTS = [[(-27.9, -16.4), (-25.4, -3.6), (-27.6, 1), (2.2, 14.1), (8.5, 14.9), (15.1, 14.1), (22.6, 12.1), (29.5, 7.4), (33.5, 2.8), (35.6, -0.3), (39.5, -8.1)][::-1]]

STEPS = [
    ([(-22.6, -26.9), (-27.9, -29.6)], 11.8, 26),
    ([(28.4, -14.6), (40.1, -11.1)], 3.1, 32),
    ([(8.2, -27.6), (-22.7, -42.7)], 2.3, 0),
]
FLOOR = (PLATTAN, 23.7)
# Kulturhuset, all glass towards the square.
FACADE = [([(-25.1, -56.2), (44.4, -22.3), (98.4, 2.9), (120.1, 13.1)], 23, 5)]
