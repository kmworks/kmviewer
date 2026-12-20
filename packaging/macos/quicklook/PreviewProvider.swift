import Cocoa
import Quartz

/// Spacebar Quick Look preview: shows the comic cover and lets the user page
/// through with the arrow keys or by clicking the left/right edges.
final class PreviewViewController: NSViewController, QLPreviewingController {
    private var archive: ComicArchive?
    private var pageIndex = 0
    private let imageView = NSImageView()
    private let label = NSTextField(labelWithString: "")

    override func loadView() {
        let root = NSView(frame: NSRect(x: 0, y: 0, width: 800, height: 600))
        root.wantsLayer = true
        root.layer?.backgroundColor = NSColor(white: 0.05, alpha: 1).cgColor

        imageView.imageScaling = .scaleProportionallyUpOrDown
        imageView.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(imageView)

        label.textColor = NSColor(white: 0.85, alpha: 1)
        label.font = .monospacedDigitSystemFont(ofSize: 12, weight: .medium)
        label.alignment = .center
        label.drawsBackground = true
        label.backgroundColor = NSColor(white: 0, alpha: 0.55)
        label.isBezeled = false
        label.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(label)

        NSLayoutConstraint.activate([
            imageView.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 12),
            imageView.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -12),
            imageView.topAnchor.constraint(equalTo: root.topAnchor, constant: 12),
            imageView.bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -12),
            label.centerXAnchor.constraint(equalTo: root.centerXAnchor),
            label.bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -20),
        ])

        let click = NSClickGestureRecognizer(target: self, action: #selector(handleClick(_:)))
        root.addGestureRecognizer(click)
        view = root
    }

    func preparePreviewOfFile(at url: URL, completionHandler handler: @escaping (Error?) -> Void) {
        archive = ComicArchive(url: url)
        pageIndex = 0
        showPage()
        handler(nil)
    }

    override var acceptsFirstResponder: Bool { true }

    override func viewDidAppear() {
        super.viewDidAppear()
        view.window?.makeFirstResponder(self)
    }

    override func keyDown(with event: NSEvent) {
        switch event.keyCode {
        case 123, 126: turn(-1) // left, up
        case 124, 125, 49: turn(1) // right, down, space
        default: super.keyDown(with: event)
        }
    }

    @objc private func handleClick(_ recognizer: NSClickGestureRecognizer) {
        let x = recognizer.location(in: view).x
        turn(x < view.bounds.midX ? -1 : 1)
    }

    private func turn(_ delta: Int) {
        guard let archive else { return }
        let next = pageIndex + delta
        guard next >= 0 && next < archive.pageCount else { return }
        pageIndex = next
        showPage()
    }

    private func showPage() {
        guard let archive else {
            label.stringValue = "  Unable to preview  "
            return
        }
        imageView.image = archive.pageImage(at: pageIndex, maxPixelSize: 2000)
        label.stringValue = "  \(pageIndex + 1) / \(archive.pageCount)  "
    }
}
