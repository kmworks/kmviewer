import AppKit
import Compression
import Foundation
import ImageIO
import PDFKit

/// Minimal reader for Quick Look previews and thumbnails: CBZ/ZIP (stored and
/// deflate), CBT/TAR, PDF and image folders. Entries are naturally sorted and
/// decoded on demand so huge archives never load whole into memory.
final class ComicArchive {
    private enum Backend {
        case zip(Data, [(name: String, offset: Int, compressed: Int, size: Int, method: UInt16)])
        case tar(Data, [(name: String, offset: Int, size: Int)])
        case pdf(PDFDocument)
        case folder(URL, [URL])
        case image(URL)
    }

    private static let imageExtensions: Set<String> = [
        "jpg", "jpeg", "png", "webp", "gif", "bmp", "avif", "heic", "heif", "tif", "tiff", "jp2", "j2k",
    ]

    private let backend: Backend
    private let names: [String]

    /// File name and uncompressed size of one page, for the preview info bar.
    struct PageDetails {
        let name: String
        let byteSize: Int?
    }

    var pageCount: Int {
        switch backend {
        case .zip(_, let entries): return entries.count
        case .tar(_, let entries): return entries.count
        case .pdf(let doc): return doc.pageCount
        case .folder(_, let urls): return urls.count
        case .image: return 1
        }
    }

    init?(url: URL) {
        let accessing = url.startAccessingSecurityScopedResource()
        defer { if accessing { url.stopAccessingSecurityScopedResource() } }

        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir) else { return nil }
        let ext = url.pathExtension.lowercased()

        if isDir.boolValue {
            let urls = ComicArchive.folderImages(url)
            guard !urls.isEmpty else { return nil }
            backend = .folder(url, urls)
            names = urls.map(\.lastPathComponent)
            return
        }
        if ext == "pdf" {
            guard let doc = PDFDocument(url: url), doc.pageCount > 0 else { return nil }
            backend = .pdf(doc)
            names = (0..<doc.pageCount).map { "page-\($0 + 1)" }
            return
        }
        if ComicArchive.imageExtensions.contains(ext) {
            backend = .image(url)
            names = [url.lastPathComponent]
            return
        }
        guard let data = try? Data(contentsOf: url, options: .mappedIfSafe) else { return nil }
        if data.starts(with: [0x50, 0x4B, 0x03, 0x04]) || data.starts(with: [0x50, 0x4B, 0x05, 0x06]) || ext == "cbz" || ext == "zip" {
            let entries = ComicArchive.zipEntries(data)
            guard !entries.isEmpty else { return nil }
            backend = .zip(data, entries)
            names = entries.map(\.name)
            return
        }
        if ext == "cbt" || ext == "tar" {
            let entries = ComicArchive.tarEntries(data)
            guard !entries.isEmpty else { return nil }
            backend = .tar(data, entries)
            names = entries.map(\.name)
            return
        }
        return nil
    }

    func pageDetails(at index: Int) -> PageDetails? {
        guard index >= 0 && index < pageCount else { return nil }
        let name = (names[index] as NSString).lastPathComponent
        switch backend {
        case .zip(_, let entries):
            return PageDetails(name: name, byteSize: entries[index].size)
        case .tar(_, let entries):
            return PageDetails(name: name, byteSize: entries[index].size)
        case .pdf:
            return PageDetails(name: name, byteSize: nil)
        case .folder(let root, let urls):
            let accessing = root.startAccessingSecurityScopedResource()
            defer { if accessing { root.stopAccessingSecurityScopedResource() } }
            let size = (try? urls[index].resourceValues(forKeys: [.fileSizeKey]))?.fileSize
            return PageDetails(name: name, byteSize: size)
        case .image(let url):
            let accessing = url.startAccessingSecurityScopedResource()
            defer { if accessing { url.stopAccessingSecurityScopedResource() } }
            let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize
            return PageDetails(name: name, byteSize: size)
        }
    }

    /// Decoded page whose `size` is its pixel dimensions (1pt per pixel), so
    /// the preview can both fit it and report its resolution.
    func pageImage(at index: Int, maxPixelSize: CGFloat? = nil) -> NSImage? {
        guard index >= 0 && index < pageCount else { return nil }
        switch backend {
        case .pdf(let doc):
            guard let page = doc.page(at: index) else { return nil }
            let bounds = page.bounds(for: .mediaBox)
            let longest = max(bounds.width, bounds.height, 1)
            let target = maxPixelSize ?? 1600
            let scale = max(1, min(4, target / longest))
            let size = NSSize(width: bounds.width * scale, height: bounds.height * scale)
            let image = NSImage(size: size)
            image.lockFocus()
            NSColor.white.setFill()
            NSRect(origin: .zero, size: size).fill()
            if let ctx = NSGraphicsContext.current?.cgContext {
                ctx.saveGState()
                ctx.scaleBy(x: scale, y: scale)
                ctx.translateBy(x: -bounds.origin.x, y: -bounds.origin.y)
                page.draw(with: .mediaBox, to: ctx)
                ctx.restoreGState()
            }
            image.unlockFocus()
            return image
        case .image(let url):
            let accessing = url.startAccessingSecurityScopedResource()
            defer { if accessing { url.stopAccessingSecurityScopedResource() } }
            return ComicArchive.decodeImage(at: url, maxPixelSize: maxPixelSize) ?? NSImage(contentsOf: url)
        case .folder(let root, let urls):
            let accessing = root.startAccessingSecurityScopedResource()
            defer { if accessing { root.stopAccessingSecurityScopedResource() } }
            return ComicArchive.decodeImage(at: urls[index], maxPixelSize: maxPixelSize) ?? NSImage(contentsOf: urls[index])
        case .zip(let data, let entries):
            let e = entries[index]
            guard let bytes = ComicArchive.zipExtract(data, e) else { return nil }
            return ComicArchive.decodeImage(data: bytes, maxPixelSize: maxPixelSize) ?? NSImage(data: bytes)
        case .tar(let data, let entries):
            let e = entries[index]
            let slice = data.subdata(in: e.offset..<(e.offset + e.size))
            return ComicArchive.decodeImage(data: slice, maxPixelSize: maxPixelSize) ?? NSImage(data: slice)
        }
    }

    // MARK: - Helpers

    private static func decodeImage(at url: URL, maxPixelSize: CGFloat?) -> NSImage? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        return decodeImage(source: source, maxPixelSize: maxPixelSize)
    }

    private static func decodeImage(data: Data, maxPixelSize: CGFloat?) -> NSImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return decodeImage(source: source, maxPixelSize: maxPixelSize)
    }

    /// ImageIO downsampling respects `maxPixelSize` without upscaling and
    /// bakes in EXIF orientation; `NSImage(data:)` decodes full size and
    /// reports DPI-scaled points, which made high-DPI scans lay out oversized.
    private static func decodeImage(source: CGImageSource, maxPixelSize: CGFloat?) -> NSImage? {
        let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        let rawW = props?[kCGImagePropertyPixelWidth] as? Int ?? 0
        let rawH = props?[kCGImagePropertyPixelHeight] as? Int ?? 0
        let orientation = props?[kCGImagePropertyOrientation] as? Int ?? 1
        let rotated = (5...8).contains(orientation)
        let longEdge = max(rotated ? rawH : rawW, rotated ? rawW : rawH)
        let limit = max(1, Int((maxPixelSize ?? CGFloat(longEdge)).rounded(.up)))
        let cap = longEdge > 0 ? min(limit, longEdge) : limit
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: cap,
        ]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            return nil
        }
        return NSImage(cgImage: cg, size: NSSize(width: cg.width, height: cg.height))
    }

    static func isImageEntry(_ name: String) -> Bool {
        let normalized = name.replacingOccurrences(of: "\\", with: "/")
        if normalized.hasSuffix("/") { return false }
        for part in normalized.split(separator: "/") {
            if part.isEmpty || part.hasPrefix(".") || part == "__MACOSX" { return false }
        }
        let ext = (normalized as NSString).pathExtension.lowercased()
        return imageExtensions.contains(ext)
    }

    static func naturalLess(_ a: String, _ b: String) -> Bool {
        a.compare(b, options: [.numeric, .caseInsensitive], locale: nil) == .orderedAscending
    }

    private static func folderImages(_ root: URL) -> [URL] {
        guard let enumerator = FileManager.default.enumerator(
            at: root,
            includingPropertiesForKeys: [.isRegularFileKey],
            options: [.skipsHiddenFiles]
        ) else { return [] }
        var urls: [URL] = []
        for case let url as URL in enumerator {
            if url.pathComponents.contains("__MACOSX") { continue }
            let rel = url.path.replacingOccurrences(of: root.path + "/", with: "")
            if isImageEntry(rel) { urls.append(url) }
        }
        return urls.sorted { naturalLess($0.path, $1.path) }
    }

    private static func u16(_ d: Data, _ o: Int) -> UInt16 {
        UInt16(d[o]) | (UInt16(d[o + 1]) << 8)
    }

    private static func u32(_ d: Data, _ o: Int) -> UInt32 {
        UInt32(d[o]) | (UInt32(d[o + 1]) << 8) | (UInt32(d[o + 2]) << 16) | (UInt32(d[o + 3]) << 24)
    }

    private static func zipEntries(_ d: Data) -> [(name: String, offset: Int, compressed: Int, size: Int, method: UInt16)] {
        let count = d.count
        guard count > 22 else { return [] }
        var eocd = -1
        let lower = max(0, count - 65557)
        var i = count - 22
        while i >= lower {
            if u32(d, i) == 0x0605_4b50 { eocd = i; break }
            i -= 1
        }
        guard eocd >= 0 else { return [] }
        let entriesCount = Int(u16(d, eocd + 10))
        var pos = Int(u32(d, eocd + 16))
        var out: [(String, Int, Int, Int, UInt16)] = []
        for _ in 0..<entriesCount {
            guard pos + 46 <= count, u32(d, pos) == 0x0201_4b50 else { break }
            let method = u16(d, pos + 10)
            let compressed = Int(u32(d, pos + 20))
            let size = Int(u32(d, pos + 24))
            let nameLen = Int(u16(d, pos + 28))
            let extraLen = Int(u16(d, pos + 30))
            let commentLen = Int(u16(d, pos + 32))
            let localOffset = Int(u32(d, pos + 42))
            guard pos + 46 + nameLen <= count else { break }
            let nameData = d.subdata(in: (pos + 46)..<(pos + 46 + nameLen))
            let name = String(data: nameData, encoding: .utf8) ?? String(decoding: nameData, as: UTF8.self)
            if isImageEntry(name), method == 0 || method == 8 {
                out.append((name, localOffset, compressed, size, method))
            }
            pos += 46 + nameLen + extraLen + commentLen
        }
        return out.sorted { naturalLess($0.0, $1.0) }
    }

    private static func zipExtract(_ d: Data, _ e: (name: String, offset: Int, compressed: Int, size: Int, method: UInt16)) -> Data? {
        let p = e.offset
        guard p + 30 <= d.count, u32(d, p) == 0x0403_4b50 else { return nil }
        let start = p + 30 + Int(u16(d, p + 26)) + Int(u16(d, p + 28))
        guard start + e.compressed <= d.count else { return nil }
        let raw = d.subdata(in: start..<(start + e.compressed))
        if e.method == 0 { return raw }
        var out = Data(count: e.size)
        let decoded = out.withUnsafeMutableBytes { dst -> Int in
            raw.withUnsafeBytes { src -> Int in
                guard let s = src.bindMemory(to: UInt8.self).baseAddress,
                      let t = dst.bindMemory(to: UInt8.self).baseAddress else { return 0 }
                return compression_decode_buffer(t, e.size, s, e.compressed, nil, COMPRESSION_ZLIB)
            }
        }
        guard decoded == e.size else { return nil }
        return out
    }

    private static func tarEntries(_ d: Data) -> [(name: String, offset: Int, size: Int)] {
        var out: [(String, Int, Int)] = []
        var pos = 0
        var longName: String?
        while pos + 512 <= d.count {
            let header = d.subdata(in: pos..<(pos + 512))
            if header.allSatisfy({ $0 == 0 }) { break }
            let rawName = header.prefix(100).prefix { $0 != 0 }
            let prefix = header.subdata(in: 345..<500).prefix { $0 != 0 }
            var name = String(decoding: rawName, as: UTF8.self)
            if !prefix.isEmpty { name = String(decoding: prefix, as: UTF8.self) + "/" + name }
            if let longName { name = longName }
            longName = nil
            let sizeStr = String(decoding: header.subdata(in: 124..<136).prefix { $0 != 0 && $0 != 0x20 }, as: UTF8.self)
            let size = Int(sizeStr, radix: 8) ?? 0
            let typeFlag = header[156]
            let bodyStart = pos + 512
            guard bodyStart + size <= d.count else { break }
            if typeFlag == UInt8(ascii: "L") {
                longName = String(decoding: d.subdata(in: bodyStart..<(bodyStart + size)).prefix { $0 != 0 }, as: UTF8.self)
            } else if (typeFlag == 0 || typeFlag == UInt8(ascii: "0")), isImageEntry(name) {
                out.append((name, bodyStart, size))
            }
            pos = bodyStart + ((size + 511) / 512) * 512
        }
        return out.sorted { naturalLess($0.0, $1.0) }
    }
}
