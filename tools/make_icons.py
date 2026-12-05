"""Draw the Auto Mono icons (two overlapping circles, left and right, meeting in the middle).
Pure standard library: python tools/make_icons.py"""
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "extension" / "icons"
BG = (31, 41, 55)
RING = (72, 187, 120)
MID = (255, 255, 255)
SS = 4  # supersampling


def png(path, size, pixels):
    raw = b"".join(b"\x00" + bytes(c for px in row for c in px) for row in pixels)
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
                     + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def sample(x, y, ring=RING, mid=MID):
    """x, y in 0..1. Returns RGBA."""
    r = 0.22  # corner radius
    cx = min(max(x, r), 1 - r)
    cy = min(max(y, r), 1 - r)
    if (x - cx) ** 2 + (y - cy) ** 2 > r * r:
        return (0, 0, 0, 0)
    rad = 0.24
    inl = (x - 0.38) ** 2 + (y - 0.5) ** 2 <= rad * rad
    inr = (x - 0.62) ** 2 + (y - 0.5) ** 2 <= rad * rad
    if inl and inr:
        return mid + (255,)
    if inl or inr:
        return ring + (255,)
    return BG + (255,)


OFF_RING = (107, 114, 128)
OFF_MID = (156, 163, 175)


def draw(size, off=False):
    rows = []
    n = SS * SS
    for py in range(size):
        row = []
        for px in range(size):
            acc = [0, 0, 0, 0]
            for sy in range(SS):
                for sx in range(SS):
                    c = sample((px + (sx + 0.5) / SS) / size, (py + (sy + 0.5) / SS) / size,
                               *((OFF_RING, OFF_MID) if off else (RING, MID)))
                    a = c[3]
                    acc[0] += c[0] * a
                    acc[1] += c[1] * a
                    acc[2] += c[2] * a
                    acc[3] += a
            a = acc[3]
            row.append((0, 0, 0, 0) if a == 0 else (acc[0] // a, acc[1] // a, acc[2] // a, a // n))
        rows.append(row)
    return rows


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    for s in (16, 32, 48, 128):
        png(OUT / f"{s}.png", s, draw(s))
        png(OUT / f"off-{s}.png", s, draw(s, off=True))  # shown while turned off
    print("icons written to", OUT)
