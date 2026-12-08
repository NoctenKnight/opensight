import Foundation
import PDFKit
import AppKit

struct PageEntry: Codable {
    let page: Int
    let width: Int
    let height: Int
    let path: String
}

struct PdfInfo: Codable {
    let pageCount: Int
    let renderedPages: [PageEntry]
}

let args = CommandLine.arguments
if args.count < 3 {
    fputs("Usage: pdf_render <pdfPath> <outDir> [maxPages] [prefix]\n", stderr)
    exit(1)
}

let pdfPath = args[1]
let outDir = args[2]
let maxPages = args.count > 3 ? (Int(args[3]) ?? 12) : 12
let prefix = args.count > 4 ? args[4] : "page"

guard let doc = PDFDocument(url: URL(fileURLWithPath: pdfPath)) else {
    fputs("Failed to open PDF: \(pdfPath)\n", stderr)
    exit(2)
}

let count = doc.pageCount
let limit = min(count, max(1, maxPages))
var entries: [PageEntry] = []

for i in 0..<limit {
    guard let page = doc.page(at: i) else { continue }
    let bounds = page.bounds(for: .mediaBox)
    let scale: CGFloat = 2.0
    let w = max(1, Int(bounds.width * scale))
    let h = max(1, Int(bounds.height * scale))

    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: w,
        pixelsHigh: h,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else { continue }

    NSGraphicsContext.saveGraphicsState()
    if let ctx = NSGraphicsContext(bitmapImageRep: rep) {
        NSGraphicsContext.current = ctx
        let cg = ctx.cgContext
        cg.setFillColor(NSColor.white.cgColor)
        cg.fill(CGRect(x: 0, y: 0, width: w, height: h))
        cg.scaleBy(x: scale, y: scale)
        page.draw(with: .mediaBox, to: cg)
    }
    NSGraphicsContext.restoreGraphicsState()

    if let pngData = rep.representation(using: .png, properties: [:]) {
        let fname = String(format: "%@_%02d.png", prefix, i + 1)
        let outPath = (outDir as NSString).appendingPathComponent(fname)
        try? pngData.write(to: URL(fileURLWithPath: outPath))
        entries.append(PageEntry(page: i + 1, width: w, height: h, path: outPath))
    }
}

let info = PdfInfo(pageCount: count, renderedPages: entries)
let encoder = JSONEncoder()
encoder.outputFormatting = [.prettyPrinted]
if let data = try? encoder.encode(info), let json = String(data: data, encoding: .utf8) {
    print(json)
}
