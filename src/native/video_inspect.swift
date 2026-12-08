import Foundation
import AVFoundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

struct VideoInfo: Codable {
    let width: Int
    let height: Int
    let duration: Double
    let fps: Double
    let totalEstimatedFrames: Int
    let frameFiles: [FrameEntry]
}

struct FrameEntry: Codable {
    let index: Int
    let timeSeconds: Double
    let path: String
}

let args = CommandLine.arguments
if args.count < 4 {
    fputs("Usage: video_inspect <videoPath> <outDir> <frameCount> [timestampsCSV] [everySec] [startSec] [endSec] [maxFrames]\n", stderr)
    exit(1)
}

let videoPath = args[1]
let outDir = args[2]
let frameCount = max(1, Int(args[3]) ?? 6)
let timestampsArg = args.count > 4 ? args[4] : ""
let everySec = args.count > 5 ? (Double(args[5]) ?? 0.0) : 0.0
let startSec = args.count > 6 ? max(0.0, Double(args[6]) ?? 0.0) : 0.0
let endSecArg = args.count > 7 ? (Double(args[7]) ?? -1.0) : -1.0
let maxFrames = args.count > 8 ? max(1, Int(args[8]) ?? 120) : 120

let url = URL(fileURLWithPath: videoPath)
let asset = AVURLAsset(url: url)

let duration = CMTimeGetSeconds(asset.duration)
var width = 0
var height = 0
var fps = 0.0

if let track = asset.tracks(withMediaType: .video).first {
    let size = track.naturalSize.applying(track.preferredTransform)
    width = Int(abs(size.width))
    height = Int(abs(size.height))
    fps = Double(track.nominalFrameRate)
}

let effectiveEnd = endSecArg > 0 ? min(duration > 0 ? duration : endSecArg, endSecArg) : max(0.1, duration)
var times: [Double] = []

if !timestampsArg.isEmpty {
    for part in timestampsArg.split(separator: ",") {
        if let t = Double(part.trimmingCharacters(in: .whitespaces)) {
            times.append(max(0, min(duration > 0 ? duration - 0.05 : t, t)))
        }
    }
} else if everySec > 0 {
    var t = startSec
    while t <= effectiveEnd && times.count < maxFrames {
        times.append(min(max(0.0, effectiveEnd - 0.05), t))
        t += everySec
    }
} else {
    let span = max(0.1, effectiveEnd - startSec)
    let count = min(frameCount, maxFrames)
    if count == 1 {
        times = [startSec + span * 0.5]
    } else {
        for i in 0..<count {
            let frac = Double(i) / Double(count - 1)
            let t = min(max(0.0, effectiveEnd - 0.05), startSec + frac * span)
            times.append(t)
        }
    }
}

let generator = AVAssetImageGenerator(asset: asset)
generator.appliesPreferredTrackTransform = true
generator.requestedTimeToleranceBefore = CMTime(seconds: 0.25, preferredTimescale: 600)
generator.requestedTimeToleranceAfter = CMTime(seconds: 0.25, preferredTimescale: 600)

var entries: [FrameEntry] = []
for (idx, sec) in times.enumerated() {
    let cmTime = CMTime(seconds: sec, preferredTimescale: 600)
    do {
        let cgImg = try generator.copyCGImage(at: cmTime, actualTime: nil)
        let fname = String(format: "frame_%04d_%.2fs.png", idx + 1, sec)
        let outPath = (outDir as NSString).appendingPathComponent(fname)
        let outUrl = URL(fileURLWithPath: outPath)
        if let dest = CGImageDestinationCreateWithURL(outUrl as CFURL, UTType.png.identifier as CFString, 1, nil) {
            CGImageDestinationAddImage(dest, cgImg, nil)
            CGImageDestinationFinalize(dest)
            entries.append(FrameEntry(index: idx + 1, timeSeconds: (sec * 100).rounded() / 100, path: outPath))
        }
    } catch {
        fputs("Warning: failed to extract frame at \(sec)s: \(error)\n", stderr)
    }
}

let estFrames = Int((duration * fps).rounded())
let info = VideoInfo(
    width: width,
    height: height,
    duration: (duration * 1000).rounded() / 1000,
    fps: (fps * 100).rounded() / 100,
    totalEstimatedFrames: estFrames,
    frameFiles: entries
)

let encoder = JSONEncoder()
encoder.outputFormatting = [.prettyPrinted]
if let data = try? encoder.encode(info), let json = String(data: data, encoding: .utf8) {
    print(json)
}
