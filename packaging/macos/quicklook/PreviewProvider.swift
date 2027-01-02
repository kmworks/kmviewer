import Cocoa
import Quartz

/// Preview canvas: hosts the page image and info pill, and turns pages on
/// trackpad swipes, two-finger scrolls and mouse-wheel notches.
private final class PreviewCanvasView: NSView {
    var onTurn: ((Int) -> Void)?

    private var scrollAccum: CGFloat = 0
    private var horizontalScroll: Bool?
    private var turnedInGesture = false

    override var acceptsFirstResponder: Bool { true }

    override func scrollWheel(with event: NSEvent) {
        // Inertial scrolling after the fingers lift must not keep turning pages.
        guard event.momentumPhase.isEmpty else { return }

        if !event.hasPreciseScrollingDeltas {
            // Discrete mouse wheel: one notch turns one page.
            let delta = abs(event.scrollingDeltaY) >= abs(event.scrollingDeltaX)
                ? event.scrollingDeltaY
                : event.scrollingDeltaX
            guard delta != 0 else { return }
            onTurn?(delta < 0 ? 1 : -1)
            return
        }

        // Trackpad two-finger scroll: lock onto the gesture's dominant axis
        // and turn once per threshold crossing so one swipe is one page.
        if event.phase.contains(.began) {
            scrollAccum = 0
            horizontalScroll = nil
            turnedInGesture = false
        }
        if event.phase.contains(.ended) || event.phase.contains(.cancelled) {
            scrollAccum = 0
            horizontalScroll = nil
            turnedInGesture = false
            return
        }
        if horizontalScroll == nil {
            let ax = abs(event.scrollingDeltaX)
            let ay = abs(event.scrollingDeltaY)
            if max(ax, ay) >= 1 { horizontalScroll = ax > ay }
        }
        scrollAccum += (horizontalScroll ?? false) ? event.scrollingDeltaX : event.scrollingDeltaY
        let threshold: CGFloat = 40
        if !turnedInGesture, abs(scrollAccum) >= threshold {
            onTurn?(scrollAccum < 0 ? 1 : -1)
            turnedInGesture = true
        } else if abs(scrollAccum) < threshold * 0.25 {
            turnedInGesture = false
        }
    }

    /// Three- or four-finger trackpad swipes (two-finger swipes arrive as
    /// precise `scrollWheel` events).
    override func swipe(with event: NSEvent) {
        if abs(event.deltaX) >= abs(event.deltaY) {
            if event.deltaX < 0 { onTurn?(1) } else if event.deltaX > 0 { onTurn?(-1) }
        } else {
            if event.deltaY > 0 { onTurn?(1) } else if event.deltaY < 0 { onTurn?(-1) }
        }
    }

    /// Click-and-drag left/right with a mouse or trackpad.
    @objc func handlePan(_ recognizer: NSPanGestureRecognizer) {
        guard recognizer.state == .ended else { return }
        let t = recognizer.translation(in: self)
        let threshold: CGFloat = 40
        if abs(t.x) >= abs(t.y) {
            if t.x <= -threshold { onTurn?(1) } else if t.x >= threshold { onTurn?(-1) }
        } else {
            if t.y >= threshold { onTurn?(1) } else if t.y <= -threshold { onTurn?(-1) }
        }
    }
}

/// Spacebar Quick Look preview: shows the comic cover and lets the user page
/// through by swiping, scrolling, pressing the arrow keys or clicking the
/// left/right edges.
final class PreviewViewController: NSViewController, QLPreviewingController {
    private static let maxPixelSize: CGFloat = 2048

    private var archive: ComicArchive?
    private var pageIndex = 0
    private let canvas = PreviewCanvasView(frame: NSRect(x: 0, y: 0, width: 800, height: 600))
    private let imageView = NSImageView()
    private let label = NSTextField(labelWithString: "")

    override func loadView() {
        canvas.wantsLayer = true
        canvas.layer?.backgroundColor = NSColor(white: 0.05, alpha: 1).cgColor

        imageView.imageScaling = .scaleProportionallyUpOrDown
        imageView.imageAlignment = .alignCenter
        imageView.translatesAutoresizingMaskIntoConstraints = false
        // Keep the page's pixel size out of Auto Layout's fitting size
        // (priority < 50); otherwise the preview grows to full pixel size and
        // shows only the top-left corner of large pages.
        for axis in [NSLayoutConstraint.Orientation.horizontal, .vertical] {
            imageView.setContentHuggingPriority(NSLayoutConstraint.Priority(1), for: axis)
            imageView.setContentCompressionResistancePriority(NSLayoutConstraint.Priority(1), for: axis)
        }
        canvas.addSubview(imageView)

        label.textColor = NSColor(white: 0.88, alpha: 1)
        label.font = .monospacedDigitSystemFont(ofSize: 11, weight: .medium)
        label.alignment = .center
        label.lineBreakMode = .byTruncatingMiddle
        label.maximumNumberOfLines = 1
        label.drawsBackground = true
        label.backgroundColor = NSColor(white: 0, alpha: 0.55)
        label.isBezeled = false
        label.wantsLayer = true
        label.layer?.cornerRadius = 6
        label.layer?.masksToBounds = true
        label.translatesAutoresizingMaskIntoConstraints = false
        label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        canvas.addSubview(label)

        NSLayoutConstraint.activate([
            imageView.leadingAnchor.constraint(equalTo: canvas.leadingAnchor, constant: 12),
            imageView.trailingAnchor.constraint(equalTo: canvas.trailingAnchor, constant: -12),
            imageView.topAnchor.constraint(equalTo: canvas.topAnchor, constant: 12),
            imageView.bottomAnchor.constraint(equalTo: label.topAnchor, constant: -8),
            label.centerXAnchor.constraint(equalTo: canvas.centerXAnchor),
            label.bottomAnchor.constraint(equalTo: canvas.bottomAnchor, constant: -12),
            label.leadingAnchor.constraint(greaterThanOrEqualTo: canvas.leadingAnchor, constant: 12),
            label.trailingAnchor.constraint(lessThanOrEqualTo: canvas.trailingAnchor, constant: -12),
        ])

        canvas.onTurn = { [weak self] delta in self?.turn(delta) }
        canvas.addGestureRecognizer(NSClickGestureRecognizer(target: self, action: #selector(handleClick(_:))))
        canvas.addGestureRecognizer(NSPanGestureRecognizer(target: canvas, action: #selector(PreviewCanvasView.handlePan(_:))))
        view = canvas
    }

    func preparePreviewOfFile(at url: URL, completionHandler handler: @escaping (Error?) -> Void) {
        archive = ComicArchive(url: url)
        pageIndex = 0
        showPage()
        if let size = imageView.image?.size, size.width > 0, size.height > 0 {
            preferredContentSize = PreviewViewController.panelSize(for: size)
        }
        handler(nil)
    }

    override var acceptsFirstResponder: Bool { true }

    override func viewDidAppear() {
        super.viewDidAppear()
        view.window?.makeFirstResponder(self)
    }

    override func keyDown(with event: NSEvent) {
        switch event.keyCode {
        case 123, 126, 116: turn(-1) // left, up, page up
        case 124, 125, 121, 49: turn(1) // right, down, page down, space
        case 115: goTo(0) // home
        case 119: goTo((archive?.pageCount ?? 1) - 1) // end
        default: super.keyDown(with: event)
        }
    }

    @objc private func handleClick(_ recognizer: NSClickGestureRecognizer) {
        let x = recognizer.location(in: view).x
        turn(x < view.bounds.midX ? -1 : 1)
    }

    private func turn(_ delta: Int) {
        goTo(pageIndex + delta)
    }

    private func goTo(_ index: Int) {
        guard let archive, index >= 0, index < archive.pageCount, index != pageIndex else { return }
        pageIndex = index
        showPage()
    }

    private func showPage() {
        guard let archive else {
            imageView.image = nil
            label.stringValue = "  Unable to preview  "
            return
        }
        let image = archive.pageImage(at: pageIndex, maxPixelSize: PreviewViewController.maxPixelSize)
        imageView.image = image
        var parts = ["\(pageIndex + 1) / \(archive.pageCount)"]
        if let size = image?.size, size.width > 0, size.height > 0 {
            parts.append("\(Int(size.width)) × \(Int(size.height))")
        }
        if let details = archive.pageDetails(at: pageIndex) {
            if let bytes = details.byteSize, bytes > 0 {
                parts.append(ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file))
            }
            parts.append(details.name)
        }
        label.stringValue = "  \(parts.joined(separator: " · "))  "
    }

    /// Initial Quick Look panel size matching the cover's aspect ratio, so
    /// portrait and landscape comics both open with minimal letterboxing.
    private static func panelSize(for imageSize: NSSize) -> NSSize {
        let maxWidth: CGFloat = 1000
        let maxHeight: CGFloat = 820
        let chrome: CGFloat = 52
        let scale = min(maxWidth / imageSize.width, (maxHeight - chrome) / imageSize.height, 1)
        return NSSize(
            width: max(420, (imageSize.width * scale).rounded() + 24),
            height: max(360, (imageSize.height * scale).rounded() + chrome)
        )
    }
}
