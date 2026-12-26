import Capacitor
import UIKit
import Vision

/// FishtapeLabelReader: the barcodes and the print in one picture, read on the phone by Vision
/// (WKWebView has no BarcodeDetector). Used for shelf labels, product barcodes and the serial number
/// on a tool's rating plate: electrical-app/js/lib/native.js readLabelImage.
///
///     read({ image: <base64 JPEG>, text: Bool }) -> { lines: [String], codes: [{ value, format }] }
///
/// The picture never leaves the phone and is not kept.
@objc(FishtapeLabelReaderPlugin)
public class FishtapeLabelReaderPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "FishtapeLabelReaderPlugin"
    public let jsName = "FishtapeLabelReader"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise)
    ]

    /// About 12 MB of base64: far more than a photo from the app, and a stop for anything absurd.
    private static let maxLength = 12_000_000
    private let queue = DispatchQueue(label: "com.fishtape.label-reader", qos: .userInitiated)

    @objc func read(_ call: CAPPluginCall) {
        guard let encoded = call.getString("image"), !encoded.isEmpty, encoded.count <= Self.maxLength,
              let data = Data(base64Encoded: encoded), let image = UIImage(data: data), let picture = image.cgImage else {
            call.reject("That picture couldn't be read.", "bad_image")
            return
        }
        let wantsText = call.getBool("text") ?? true
        let orientation = Self.orientation(image.imageOrientation)
        queue.async {
            let barcodes = VNDetectBarcodesRequest()
            let words = VNRecognizeTextRequest()
            words.recognitionLevel = .accurate
            // A serial number is not a word: the language model would "correct" it.
            words.usesLanguageCorrection = false
            words.recognitionLanguages = ["en-US"]
            let requests: [VNRequest] = wantsText ? [barcodes, words] : [barcodes]
            do {
                try VNImageRequestHandler(cgImage: picture, orientation: orientation, options: [:]).perform(requests)
            } catch {
                call.reject("That picture couldn't be read.", "read_failed")
                return
            }
            let codes: [[String: String]] = (barcodes.results ?? []).compactMap { found in
                guard let value = found.payloadStringValue, !value.isEmpty else { return nil }
                return ["value": value, "format": Self.format(found.symbology)]
            }
            // Top to bottom, then left to right, as a person reads the plate. Vision's origin is bottom left.
            let lines: [String] = !wantsText ? [] : (words.results ?? []).sorted { first, second in
                let gap = first.boundingBox.midY - second.boundingBox.midY
                if abs(gap) > min(first.boundingBox.height, second.boundingBox.height) / 2 { return gap > 0 }
                return first.boundingBox.minX < second.boundingBox.minX
            }.compactMap { $0.topCandidates(1).first?.string }
            call.resolve(["lines": lines, "codes": codes])
        }
    }

    private static func format(_ symbology: VNBarcodeSymbology) -> String {
        switch symbology {
        case .qr: return "qr_code"
        case .dataMatrix: return "data_matrix"
        case .ean13: return "ean_13"
        case .ean8: return "ean_8"
        case .upce: return "upc_e"
        case .itf14: return "itf"
        case .code128: return "code_128"
        case .code39, .code39Checksum, .code39FullASCII, .code39FullASCIIChecksum: return "code_39"
        case .code93, .code93i: return "code_93"
        case .pdf417: return "pdf417"
        default: return "other"
        }
    }

    private static func orientation(_ from: UIImage.Orientation) -> CGImagePropertyOrientation {
        switch from {
        case .up: return .up
        case .down: return .down
        case .left: return .left
        case .right: return .right
        case .upMirrored: return .upMirrored
        case .downMirrored: return .downMirrored
        case .leftMirrored: return .leftMirrored
        case .rightMirrored: return .rightMirrored
        @unknown default: return .up
        }
    }
}
