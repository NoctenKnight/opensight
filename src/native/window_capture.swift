import Foundation
import CoreGraphics

let args = CommandLine.arguments
if args.count < 2 {
    fputs("Usage: window_capture <pid>\n", stderr)
    exit(1)
}

guard let targetPid = Int32(args[1]) else {
    exit(1)
}

let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
guard let infoList = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
    exit(0)
}

for info in infoList {
    if let pid = info[kCGWindowOwnerPID as String] as? Int32, pid == targetPid,
       let wid = info[kCGWindowNumber as String] as? UInt32,
       let bounds = info[kCGWindowBounds as String] as? [String: Any],
       let width = bounds["Width"] as? Double, width > 100,
       let height = bounds["Height"] as? Double, height > 100 {
        print(wid)
        exit(0)
    }
}
