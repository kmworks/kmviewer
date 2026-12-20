#!/usr/bin/env python3
"""Generates deterministic CBZ fixtures for tests and local manual runs."""

import os
import struct
import sys
import zipfile
import zlib


def png(width: int, height: int, rgb_top: tuple[int, int, int], rgb_bottom: tuple[int, int, int], label_bars: int = 0) -> bytes:
    """Builds a valid RGB PNG with a vertical gradient and optional diagonal bars."""
    raw = bytearray()
    for y in range(height):
        t = y / max(1, height - 1)
        r = int(rgb_top[0] * (1 - t) + rgb_bottom[0] * t)
        g = int(rgb_top[1] * (1 - t) + rgb_bottom[1] * t)
        b = int(rgb_top[2] * (1 - t) + rgb_bottom[2] * t)
        raw.append(0)  # filter: none
        for x in range(width):
            if label_bars and ((x + y) // 48) % label_bars == 0:
                raw.extend((255, 255, 255))
            elif x < 12 or y < 12 or x >= width - 12 or y >= height - 12:
                raw.extend((20, 20, 24))
            else:
                raw.extend((r, g, b))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b"")


def _writestr(zf: zipfile.ZipFile, name: str, data: bytes) -> None:
    # Fixed timestamp so regenerating fixtures produces identical bytes.
    info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
    info.compress_type = zf.compression
    zf.writestr(info, data)


def make_sample_cbz(dest: str) -> None:
    portrait = png(80, 120, (40, 80, 180), (10, 20, 60))
    wide = png(160, 110, (180, 90, 40), (60, 20, 10))
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_STORED) as zf:
        # Deliberately unsorted names to exercise natural sorting.
        _writestr(zf, "p10.png", portrait)
        _writestr(zf, "p2.png", portrait)
        _writestr(zf, "p1.png", portrait)
        _writestr(zf, "p4.png", wide)
        _writestr(zf, "p3.png", portrait)
        _writestr(zf, "__MACOSX/._p1.png", b"junk")
        _writestr(zf, "ComicInfo.xml", "<ComicInfo><Title>Sample Manga</Title></ComicInfo>")


def make_demo_cbz(dest: str) -> None:
    palette = [
        ((36, 72, 160), (12, 18, 48)),
        ((140, 48, 120), (36, 12, 40)),
        ((28, 128, 110), (8, 36, 32)),
        ((168, 96, 32), (48, 24, 8)),
        ((64, 64, 160), (16, 16, 48)),
        ((160, 48, 48), (44, 12, 12)),
        ((40, 120, 160), (12, 32, 44)),
        ((110, 110, 120), (28, 28, 32)),
    ]
    os.makedirs(os.path.dirname(dest) or ".", exist_ok=True)
    with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for i, (top, bottom) in enumerate(palette, start=1):
            if i == 5:
                data = png(1600, 1100, top, bottom, label_bars=5)
            else:
                data = png(800, 1200, top, bottom, label_bars=4)
            _writestr(zf, f"page-{i:02d}.png", data)


if __name__ == "__main__":
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    make_sample_cbz(os.path.join(root, "tests", "fixtures", "sample.cbz"))
    print("wrote tests/fixtures/sample.cbz")
    if len(sys.argv) > 1:
        make_demo_cbz(sys.argv[1])
        print(f"wrote {sys.argv[1]}")
