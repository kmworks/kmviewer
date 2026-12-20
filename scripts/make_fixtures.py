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


def make_portrait_cbz(dest: str) -> None:
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_STORED) as zf:
        for i in range(1, 7):
            top = (30 * i % 200 + 30, 60 * i % 200 + 30, 90 * i % 200 + 30)
            _writestr(zf, f"{i:02d}.png", png(80, 120, top, (12, 16, 32)))


def _crc32_table() -> list[int]:
    table = []
    for n in range(256):
        c = n
        for _ in range(8):
            c = (0xEDB88320 ^ (c >> 1)) if (c & 1) else (c >> 1)
        table.append(c)
    return table


_CRC_TABLE = _crc32_table()


class _ZipCrypto:
    """Traditional PKWARE stream cipher, used only to build a deterministic test fixture."""

    def __init__(self, password: bytes) -> None:
        self.k0, self.k1, self.k2 = 0x12345678, 0x23456789, 0x34567890
        for b in password:
            self._update(b)

    def _crc(self, crc: int, b: int) -> int:
        return (crc >> 8) ^ _CRC_TABLE[(crc ^ b) & 0xFF]

    def _update(self, b: int) -> None:
        self.k0 = self._crc(self.k0, b)
        self.k1 = (self.k1 + (self.k0 & 0xFF)) & 0xFFFFFFFF
        self.k1 = (self.k1 * 134775813 + 1) & 0xFFFFFFFF
        self.k2 = self._crc(self.k2, (self.k1 >> 24) & 0xFF)

    def encrypt(self, data: bytes) -> bytes:
        out = bytearray()
        for b in data:
            t = (self.k2 | 2) & 0xFFFF
            out.append(b ^ (((t * (t ^ 1)) >> 8) & 0xFF))
            self._update(b)
        return bytes(out)


def make_locked_cbz(dest: str, password: bytes = b"pw1") -> None:
    """Single-page STORED zip encrypted with ZipCrypto and a fixed header."""
    name = b"p1.png"
    plain = png(80, 120, (150, 60, 90), (30, 10, 30))
    crc = zlib.crc32(plain) & 0xFFFFFFFF
    header = bytes(range(1, 12)) + bytes([(crc >> 24) & 0xFF])
    enc = _ZipCrypto(password).encrypt(header + plain)
    flags, method, dostime, dosdate = 0x0001, 0, 0, ((2026 - 1980) << 9) | (1 << 5) | 1
    local = struct.pack(
        "<4sHHHHHIIIHH", b"PK\x03\x04", 20, flags, method, dostime, dosdate, crc, len(enc), len(plain), len(name), 0
    ) + name + enc
    central = struct.pack(
        "<4sHHHHHHIIIHHHHHII",
        b"PK\x01\x02", 20, 20, flags, method, dostime, dosdate, crc, len(enc), len(plain), len(name), 0, 0, 0, 0, 0, 0,
    ) + name
    eocd = struct.pack("<4sHHHHIIH", b"PK\x05\x06", 0, 0, 1, 1, len(central), len(local), 0)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with open(dest, "wb") as f:
        f.write(local + central + eocd)


def _crc16_arc(data: bytes) -> int:
    crc = 0
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = ((crc >> 1) ^ 0xA001) if (crc & 1) else (crc >> 1)
    return crc


def _lha_lh0_entry(name: bytes, data: bytes) -> bytes:
    header_len = 22 + len(name)
    h = bytearray(2 + header_len)
    h[0] = header_len
    h[2:7] = b"-lh0-"
    h[7:11] = struct.pack("<I", len(data))
    h[11:15] = struct.pack("<I", len(data))
    h[19] = 0x20
    h[20] = 0
    h[21] = len(name)
    h[22 : 22 + len(name)] = name
    h[22 + len(name) : 24 + len(name)] = struct.pack("<H", _crc16_arc(data))
    h[1] = sum(h[2:]) & 0xFF
    return bytes(h) + data


def make_sample_lzh(dest: str) -> None:
    p1 = png(80, 120, (40, 120, 90), (10, 30, 24))
    p2 = png(80, 120, (120, 80, 40), (30, 20, 10))
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with open(dest, "wb") as f:
        f.write(_lha_lh0_entry(b"p10.png", p2) + _lha_lh0_entry(b"p2.png", p1) + b"\x00")


def make_text_pdf(dest: str) -> None:
    """Two-page Helvetica PDF with an embedded text layer (no OCR needed)."""
    streams = [
        b"BT /F1 24 Tf 50 500 Td (HELLO KMVIEWER) Tj ET BT /F1 16 Tf 50 440 Td (THIS IS PAGE ONE) Tj ET",
        b"BT /F1 20 Tf 40 520 Td (SECOND) Tj ( CHAPTER) Tj ET BT /F1 14 Tf 40 470 Td (NOTHING TO SEE) Tj ET",
    ]
    kids = " ".join(f"{4 + i * 2} 0 R" for i in range(len(streams)))
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        f"<< /Type /Pages /Kids [{kids}] /Count {len(streams)} >>".encode(),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    for i, stream in enumerate(streams):
        objs.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 600] /Resources << /Font << /F1 3 0 R >> >> /Contents {5 + i * 2} 0 R >>".encode()
        )
        objs.append(b"<< /Length %d >>\nstream\n%s\nendstream" % (len(stream), stream))
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, body in enumerate(objs, start=1):
        offsets.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (i, body)
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    for off in offsets:
        out += b"%010d 00000 n \n" % off
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with open(dest, "wb") as f:
        f.write(out)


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
    make_portrait_cbz(os.path.join(root, "tests", "fixtures", "portrait.cbz"))
    print("wrote tests/fixtures/portrait.cbz")
    make_locked_cbz(os.path.join(root, "tests", "fixtures", "locked.cbz"))
    print("wrote tests/fixtures/locked.cbz (password: pw1)")
    make_sample_lzh(os.path.join(root, "tests", "fixtures", "sample.lzh"))
    print("wrote tests/fixtures/sample.lzh")
    make_text_pdf(os.path.join(root, "tests", "fixtures", "text.pdf"))
    print("wrote tests/fixtures/text.pdf")
    if len(sys.argv) > 1:
        make_demo_cbz(sys.argv[1])
        print(f"wrote {sys.argv[1]}")
