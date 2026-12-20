import AppKit
import QuickLookThumbnailing
import UniformTypeIdentifiers

/// Finder thumbnail: the comic's first page fitted into the requested size
/// with a thin page border.
final class ThumbnailProvider: QLThumbnailProvider {
    override func provideThumbnail(
        for request: QLFileThumbnailRequest,
        _ handler: @escaping (QLThumbnailReply?, Error?) -> Void
    ) {
        guard let archive = ComicArchive(url: request.fileURL),
              let image = archive.pageImage(at: 0, maxPixelSize: max(request.maximumSize.width, request.maximumSize.height) * request.scale),
              image.size.width > 0, image.size.height > 0
        else {
            handler(nil, CocoaError(.fileReadCorruptFile))
            return
        }

        let aspect = image.size.width / image.size.height
        var size = request.maximumSize
        if size.width / size.height > aspect {
            size.width = size.height * aspect
        } else {
            size.height = size.width / aspect
        }
        size.width = max(1, floor(size.width))
        size.height = max(1, floor(size.height))

        let reply = QLThumbnailReply(contextSize: size) { (ctx: CGContext) -> Bool in
            let rect = CGRect(origin: .zero, size: size)
            ctx.setFillColor(NSColor.white.cgColor)
            ctx.fill(rect)
            ctx.saveGState()
            ctx.translateBy(x: 0, y: size.height)
            ctx.scaleBy(x: 1, y: -1)
            var proposed = rect
            if let cg = image.cgImage(forProposedRect: &proposed, context: nil, hints: nil) {
                ctx.draw(cg, in: rect)
            }
            ctx.restoreGState()
            ctx.setStrokeColor(NSColor(white: 0, alpha: 0.2).cgColor)
            ctx.setLineWidth(1)
            ctx.stroke(rect.insetBy(dx: 0.5, dy: 0.5))
            return true
        }
        handler(reply, nil)
    }
}
