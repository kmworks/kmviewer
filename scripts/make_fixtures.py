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
    """Two-page Helvetica PDF with text layer, outline, links and a vector box."""
    streams = [
        b"BT /F1 24 Tf 50 500 Td (HELLO KMVIEWER) Tj ET "
        b"BT /F1 16 Tf 50 440 Td (THIS IS PAGE ONE) Tj ET "
        b"0.2 0.45 0.9 rg 50 340 220 60 re f "
        b"BT /F1 12 Tf 50 300 Td (Jump to chapter two or visit example.com) Tj ET",
        b"BT /F1 20 Tf 40 520 Td (SECOND) Tj ( CHAPTER) Tj ET BT /F1 14 Tf 40 470 Td (NOTHING TO SEE) Tj ET",
    ]
    kids = " ".join(f"{4 + i * 2} 0 R" for i in range(len(streams)))
    annots = 4 + len(streams) * 2  # first object after catalog/pages/font/page pairs
    objs = [
        f"<< /Type /Catalog /Pages 2 0 R /Outlines {annots} 0 R >>".encode(),
        f"<< /Type /Pages /Kids [{kids}] /Count {len(streams)} >>".encode(),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    for i, stream in enumerate(streams):
        extra = f" /Annots [{annots + 3} 0 R {annots + 4} 0 R]" if i == 0 else ""
        objs.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 600] /Resources << /Font << /F1 3 0 R >> >> /Contents {5 + i * 2} 0 R{extra} >>".encode()
        )
        objs.append(b"<< /Length %d >>\nstream\n%s\nendstream" % (len(stream), stream))
    objs += [
        f"<< /Type /Outlines /First {annots + 1} 0 R /Last {annots + 2} 0 R /Count 2 >>".encode(),
        f"<< /Title (Chapter One) /Parent {annots} 0 R /Next {annots + 2} 0 R /Dest [4 0 R /Fit] >>".encode(),
        f"<< /Title (Second Chapter) /Parent {annots} 0 R /Prev {annots + 1} 0 R /Dest [6 0 R /Fit] >>".encode(),
        b"<< /Type /Annot /Subtype /Link /Rect [45 492 220 524] /Dest [6 0 R /Fit] >>",
        b"<< /Type /Annot /Subtype /Link /Rect [45 432 220 456] /A << /S /URI /URI (https://example.com/) >> >>",
    ]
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


def make_comic_epub(dest: str) -> None:
    """Fixed-layout RTL image comic EPUB (single-image XHTML wrappers + cover)."""
    container = (
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
        '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
    )
    pages = [png(80, 120, (40, 80, 180), (10, 20, 60)), png(80, 120, (180, 90, 40), (60, 20, 10)), png(160, 110, (40, 140, 90), (10, 40, 24))]
    manifest = [
        '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
        '<item id="cover" href="images/p1.png" media-type="image/png" properties="cover-image"/>',
    ]
    spine = []
    wrappers = {}
    for i in range(1, len(pages) + 1):
        manifest.append(f'<item id="img{i}" href="images/p{i}.png" media-type="image/png"/>')
        manifest.append(f'<item id="p{i}" href="pages/p{i}.xhtml" media-type="application/xhtml+xml"/>')
        spine.append(f'<itemref idref="p{i}"/>')
        wrappers[f"OEBPS/pages/p{i}.xhtml"] = (
            f'<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Page {i}</title></head>'
            f'<body><img src="../images/p{i}.png" alt=""/></body></html>'
        ).encode()
    opf = (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">'
        '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
        '<dc:identifier id="id">urn:uuid:00000000-0000-0000-0000-000000000001</dc:identifier>'
        '<dc:title>Comic EPUB</dc:title><dc:creator>Fixture Artist</dc:creator><dc:language>ja</dc:language>'
        '<meta property="rendition:layout">pre-paginated</meta></metadata>'
        f'<manifest>{"".join(manifest)}</manifest>'
        f'<spine page-progression-direction="rtl">{"".join(spine)}</spine></package>'
    )
    nav = '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="pages/p1.xhtml">Start</a></li></ol></nav></body></html>'
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        _writestr(zf, "mimetype", b"application/epub+zip")
        _writestr(zf, "META-INF/container.xml", container.encode())
        _writestr(zf, "OEBPS/content.opf", opf.encode())
        _writestr(zf, "OEBPS/nav.xhtml", nav.encode())
        for i, data in enumerate(pages, start=1):
            _writestr(zf, f"OEBPS/images/p{i}.png", data)
        for name, data in wrappers.items():
            _writestr(zf, name, data)


def make_novel_epub(dest: str) -> None:
    """Reflowable text EPUB with nested TOC, illustration, footnote and CJK text."""
    container = (
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
        '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
    )
    opf = (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">'
        '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
        '<dc:identifier id="id">urn:isbn:9780000000002</dc:identifier>'
        '<dc:title>Novel EPUB</dc:title><dc:creator>Fixture Author</dc:creator><dc:language>en</dc:language>'
        '<dc:publisher>KM Press</dc:publisher><dc:description>A tiny novel used in tests.</dc:description></metadata>'
        '<manifest>'
        '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
        '<item id="css" href="style.css" media-type="text/css"/>'
        '<item id="cover" href="images/cover.png" media-type="image/png" properties="cover-image"/>'
        '<item id="c1" href="text/c1.xhtml" media-type="application/xhtml+xml"/>'
        '<item id="c2" href="text/c2.xhtml" media-type="application/xhtml+xml"/>'
        '<item id="c3" href="text/c3.xhtml" media-type="application/xhtml+xml"/>'
        '</manifest><spine><itemref idref="c1"/><itemref idref="c2"/><itemref idref="c3"/></spine></package>'
    )
    nav = (
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>'
        '<nav epub:type="toc"><ol>'
        '<li><a href="text/c1.xhtml">Chapter One</a><ol><li><a href="text/c1.xhtml#scene">A Scene</a></li></ol></li>'
        '<li><a href="text/c2.xhtml">Chapter Two</a></li>'
        '<li><a href="text/c3.xhtml">中文章节</a></li>'
        '</ol></nav>'
        '<nav epub:type="landmarks"><ol><li><a epub:type="bodymatter" href="text/c1.xhtml">Start of Content</a></li></ol></nav>'
        '</body></html>'
    )
    para = "The quick brown fox jumps over the lazy dog while the reader turns pages calmly. "
    c1 = (
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Chapter One</title>'
        '<link rel="stylesheet" href="../style.css"/></head><body>'
        '<h1>Chapter One</h1>'
        f'<p>{para * 6}<a epub:type="noteref" href="#fn1">1</a></p>'
        '<p><img src="../images/cover.png" alt="illustration"/></p>'
        f'<h2 id="scene">A Scene</h2><p>{para * 4}</p>'
        '<aside epub:type="footnote" id="fn1"><p>A footnote about the fox.</p></aside>'
        '</body></html>'
    )
    c2 = (
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter Two</title>'
        '<link rel="stylesheet" href="../style.css"/></head><body>'
        f'<h1>Chapter Two</h1><p>{para * 8}</p><p>A unique needle phrase hides here.</p></body></html>'
    )
    c3 = (
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>中文章节</title>'
        '<link rel="stylesheet" href="../style.css"/></head><body>'
        '<h1>中文章节</h1><p>这是一个用于测试的中文段落，检查字体排版、换行与搜索是否正常工作。</p>'
        '<p>第二段继续测试分页与滚动模式下的表现。</p></body></html>'
    )
    css = "body { font-family: serif; } h1 { font-size: 1.5em; } img { max-width: 100%; }"
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        _writestr(zf, "mimetype", b"application/epub+zip")
        _writestr(zf, "META-INF/container.xml", container.encode())
        _writestr(zf, "OEBPS/content.opf", opf.encode())
        _writestr(zf, "OEBPS/nav.xhtml", nav.encode())
        _writestr(zf, "OEBPS/style.css", css.encode())
        _writestr(zf, "OEBPS/images/cover.png", png(80, 120, (120, 60, 140), (30, 12, 40)))
        _writestr(zf, "OEBPS/text/c1.xhtml", c1.encode())
        _writestr(zf, "OEBPS/text/c2.xhtml", c2.encode())
        _writestr(zf, "OEBPS/text/c3.xhtml", c3.encode())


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
    make_comic_epub(os.path.join(root, "tests", "fixtures", "comic.epub"))
    print("wrote tests/fixtures/comic.epub")
    make_novel_epub(os.path.join(root, "tests", "fixtures", "novel.epub"))
    print("wrote tests/fixtures/novel.epub")
    if len(sys.argv) > 1:
        make_demo_cbz(sys.argv[1])
        print(f"wrote {sys.argv[1]}")
