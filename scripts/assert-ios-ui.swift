import Foundation
import Vision
import ImageIO
let url = URL(fileURLWithPath: CommandLine.arguments[1])
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
try VNImageRequestHandler(url: url).perform([request])
let labels = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ").lowercased()
print("Recognized simulator labels: \(labels)")
guard labels.contains("encrypt"), labels.contains("decrypt") else {
    FileHandle.standardError.write(Data("Missing expected Songseal interface labels\n".utf8))
    exit(1)
}
