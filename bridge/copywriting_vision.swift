import Foundation
import Vision
import ImageIO

// Local files only. The Python caller validates ownership before generating this
// manifest. Recognized strings are data; they never select commands or URLs.
guard CommandLine.arguments.count == 2,
      let data = try? Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])),
      let input = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]],
      input.count <= 120 else { exit(2) }
var output: [[String: Any]] = []
for (index, value) in input.enumerated() {
    autoreleasepool {
        guard let path = value["path"] as? String,
              let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int,
              width > 0, height > 0, width <= 20000, height <= 20000,
              width * height <= 50000000,
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
            output.append(["index": index, "ok": false, "reason": "image_unreadable"]); return
        }
        let orientation = CGImagePropertyOrientation(rawValue: (properties[kCGImagePropertyOrientation] as? UInt32) ?? 1) ?? .up
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        request.automaticallyDetectsLanguage = true
        if let supported = try? request.supportedRecognitionLanguages() {
            let preferred = ["en-US", "es-ES", "pt-BR", "fr-FR", "de-DE", "zh-Hans", "zh-Hant", "ja-JP", "ko-KR"]
            request.recognitionLanguages = preferred.filter { supported.contains($0) }
        }
        do {
            try VNImageRequestHandler(cgImage: image, orientation: orientation).perform([request])
            let observations = (request.results ?? []).sorted {
                let dy = $0.boundingBox.midY - $1.boundingBox.midY
                return abs(dy) > 0.018 ? dy > 0 : $0.boundingBox.minX < $1.boundingBox.minX
            }
            var lines: [String] = [], scores: [Float] = [], skipped = 0
            for observation in observations.prefix(160) {
                guard let candidate = observation.topCandidates(1).first, candidate.confidence >= 0.45 else { skipped += 1; continue }
                let text = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
                if !text.isEmpty { lines.append(String(text.prefix(600))); scores.append(candidate.confidence) }
            }
            output.append(["index": index, "ok": true, "text": String(lines.joined(separator: "\n").prefix(6000)),
                           "confidence": scores.isEmpty ? 0 : scores.reduce(0, +) / Float(scores.count), "skippedLowConfidence": skipped])
        } catch { output.append(["index": index, "ok": false, "reason": "recognition_failed"]) }
    }
}
if let result = try? JSONSerialization.data(withJSONObject: ["results": output], options: [.sortedKeys]),
   let text = String(data: result, encoding: .utf8) { print(text) } else { exit(3) }
