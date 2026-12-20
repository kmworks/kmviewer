import AppKit
import QuickLookThumbnailing
import UniformTypeIdentifiers

/// Draws `image` to fill `size` points with a white matte and thin border.
///
/// Quick Look's bitmap context is `size * request.scale` pixels, and depending
/// on the macOS version its CTM is either already scaled to points or left in
/// raw pixels (which would draw the page into the bottom-left quarter only).
/// Resetting the CTM and scaling to `ctx.width / size.width` draws in points
/// either way.
func drawThumbnail(_ image: CGImage, in ctx: CGContext, size: CGSize) {
    let scaleX = CGFloat(ctx.width) / size.width
    let scaleY = CGFloat(ctx.height) / size.height
    let rect = CGRect(origin: .zero, size: size)

    ctx.saveGState()
    ctx.concatenate(ctx.ctm.inverted())
    ctx.scaleBy(x: scaleX, y: scaleY)
    ctx.setFillColor(NSColor.white.cgColor)
    ctx.fill(rect)
    ctx.translateBy(x: 0, y: size.height)
    ctx.scaleBy(x: 1, y: -1)
    ctx.draw(image, in: rect)
    ctx.setLineWidth(1)
    ctx.setStrokeColor(NSColor(white: 0, alpha: 0.2).cgColor)
    // Stroke in the unflipped space so the line width stays uniform.
    ctx.scaleBy(x: 1, y: -1)
    ctx.translateBy(x: 0, y: -size.height)
    ctx.stroke(rect.insetBy(dx: 0.5, dy: 0.5))
    ctx.restoreGState()
}

/// Finder thumbnail: the comic's first page fitted into the requested size
/// with a thin page border.
final class ThumbnailProvider: QLThumbnailProvider {
    override func provideThumbnail(
        for request: QLFileThumbnailRequest,
        _ handler: @escaping (QLThumbnailReply?, Error?) -> Void
    ) {
        let maxPixels = max(request.maximumSize.width, request.maximumSize.height) * request.scale
        guard let archive = ComicArchive(url: request.fileURL),
              let image = archive.pageImage(at: 0, maxPixelSize: maxPixels),
              image.size.width > 0, image.size.height > 0
        else {
            handler(nil, CocoaError(.fileReadCorruptFile))
            return
        }
        var proposed = CGRect(origin: .zero, size: image.size)
        guard let cg = image.cgImage(forProposedRect: &proposed, context: nil, hints: nil),
              cg.width > 0, cg.height > 0
        else {
            handler(nil, CocoaError(.fileReadCorruptFile))
            return
        }

        let aspect = CGFloat(cg.width) / CGFloat(cg.height)
        var size = request.maximumSize
        if size.width / size.height > aspect {
            size.width = size.height * aspect
        } else {
            size.height = size.width / aspect
        }
        size.width = max(1, floor(size.width))
        size.height = max(1, floor(size.height))

        let reply = QLThumbnailReply(contextSize: size) { (ctx: CGContext) -> Bool in
            drawThumbnail(cg, in: ctx, size: size)
            return true
        }
        handler(reply, nil)
    }
}
