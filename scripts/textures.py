"""Draws the ground's textures for apps/web/public/textures: seamless pictures of light and dark
specks and blotches, mostly clear, that go on top of the ground's own colors (city.ts).
Run from the repository's root. Needs numpy and pillow.
"""
import os

import numpy as np
from PIL import Image

OUT = "apps/web/public/textures"
SIZE = 256
rng = np.random.default_rng(7)


def noise(low, high):
    """Seamless noise with details between two sizes in pixels, evened out to -1 to 1."""
    f = np.hypot(*np.meshgrid(np.fft.fftfreq(SIZE), np.fft.fftfreq(SIZE)))
    band = (f > 1 / high) & (f < 1 / low)
    out = np.real(np.fft.ifft2(np.fft.fft2(rng.normal(size=(SIZE, SIZE))) * band))
    return np.clip(out / (out.std() * 2.2), -1, 1)


def save(name, shade, dark, light, most):
    """Shade from -1 (the dark color) to 1 (the light one), at most this opaque."""
    rgba = np.zeros((SIZE, SIZE, 4))
    rgba[..., :3] = np.where(shade[..., None] < 0, dark, light)
    rgba[..., 3] = np.abs(shade).clip(0, 1) * most * 255
    os.makedirs(OUT, exist_ok=True)
    Image.fromarray(rgba.round().astype(np.uint8)).quantize(48, method=Image.Quantize.FASTOCTREE).save(f"{OUT}/{name}.png", optimize=True)


def slabs(rows, joint):
    """Rows of paving slabs, each with a shade of its own and dark joints."""
    out = np.zeros((SIZE, SIZE))
    edges = np.linspace(0, SIZE, rows + 1).astype(int)
    for n, (top, bottom) in enumerate(zip(edges, edges[1:])):
        starts = np.linspace(0, SIZE, rows * 2 // 3 + 1).astype(int)[:-1] + (n % 2) * SIZE // rows * 3 // 4
        for a, b in zip(starts, [*starts[1:], starts[0] + SIZE]):
            across = np.arange(a, b) % SIZE
            out[top:bottom, across] = rng.uniform(-0.35, 0.35)
            out[top:bottom, a % SIZE] = -joint
        out[top] = -joint
    return out


save("grass", 0.55 * noise(20, 90) + 0.6 * noise(2.5, 7), (58, 74, 34), (190, 198, 130), 0.3)
save("grain", 0.55 * noise(30, 120) + 0.45 * noise(2, 5), (70, 66, 60), (255, 252, 244), 0.2)
save("slabs", slabs(12, 0.9) + 0.15 * noise(2, 5), (84, 80, 74), (255, 252, 244), 0.19)
