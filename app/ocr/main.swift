// lumen-ocr: print the text Apple Vision reads in an image or a scanned PDF,
// and (since v0.6) turn sentences into vectors for semantic search.
//
//   lumen-ocr <file>          text on stdout, nothing when there is none
//   lumen-ocr ocr-queue       framed replies, one per request (see ocrLoop)
//   lumen-ocr embed           stdin: one "zh\t<text>" or "en\t<text>" per line
//                             stdout: one line each, the sentence vector as
//                             comma-separated floats, or empty when there is none
//   lumen-ocr embed-info      which embedding model each language uses here
//
// Runs on this Mac only (Vision framework, no network). PDFs are rendered page
// by page with PDFKit, up to MAX_PAGES. Exit 0 on success, 1 on a file Vision
// or PDFKit cannot open.
import Foundation
import Vision
import PDFKit
import ImageIO
import NaturalLanguage

let MAX_PAGES = 30
let MAX_CHARS = 120_000

func recognize(_ image: CGImage) -> String {
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .accurate
    req.usesLanguageCorrection = true
    var langs = ["zh-Hans", "zh-Hant", "en-US"]
    if #available(macOS 13.0, *) { langs += ["ja-JP", "ko-KR"] }
    if #available(macOS 12.0, *), let supported = try? req.supportedRecognitionLanguages() {
        langs = langs.filter { supported.contains($0) }
    }
    if !langs.isEmpty { req.recognitionLanguages = langs }
    req.minimumTextHeight = 0.012
    let handler = VNImageRequestHandler(cgImage: image, options: [:])
    guard (try? handler.perform([req])) != nil, let obs = req.results else { return "" }
    return obs.compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
}

func imageFile(_ url: URL) -> CGImage? {
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    // Downscale huge photos: Vision does not need 48 MP to read a receipt.
    let opts: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: 3000,
    ]
    return CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary)
}

func pdfPages(_ url: URL, _ each: (CGImage) -> Bool) -> Bool {
    guard let doc = PDFDocument(url: url) else { return false }
    for i in 0..<min(doc.pageCount, MAX_PAGES) {
        guard let page = doc.page(at: i) else { continue }
        let box = page.bounds(for: .mediaBox)
        let scale = min(2.5, 2400 / max(box.width, box.height, 1))
        let size = CGSize(width: box.width * scale, height: box.height * scale)
        let img = page.thumbnail(of: size, for: .mediaBox)
        guard let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { continue }
        if !each(cg) { break }
    }
    return true
}

// Text embeddings, on device. For each language the best model wins:
//   1. NLEmbedding sentence embedding (macOS 11+; not every language/Mac)
//   2. NLContextualEmbedding, mean of token vectors (macOS 14+). When its
//      assets are not on this Mac yet we ask macOS to fetch them once
//      (Apple's own on-demand language assets; only the model is downloaded,
//      no file content goes anywhere) and wait up to ASSET_WAIT seconds.
//   3. NLEmbedding word embedding, mean of word vectors
// A backend is chosen once per process, so every vector from one helper
// run is comparable. `lumen-ocr embed-info` names them (and is what Lumen
// calls before each embedding pass, so a newly arrived model is noticed).
typealias Embed = (String) -> [Double]?

func mean(_ rows: [[Double]]) -> [Double]? {
    guard let first = rows.first, !first.isEmpty else { return nil }
    var acc = [Double](repeating: 0, count: first.count)
    for r in rows where r.count == acc.count { for i in 0..<r.count { acc[i] += r[i] } }
    return acc.map { $0 / Double(rows.count) }
}

let ASSET_WAIT: Double = 180

@available(macOS 14.0, *)
func ensureAssets(_ ce: NLContextualEmbedding) -> Bool {
    if ce.hasAvailableAssets { return true }
    if ProcessInfo.processInfo.environment["LUMEN_NO_ASSET_REQUEST"] != nil { return false }
    // The completion may arrive on the main queue, so spin the run loop
    // rather than block it.
    final class Box { var finished = false; var ok = false }
    let box = Box()
    ce.requestAssets { result, error in
        if let error = error { FileHandle.standardError.write("asset request: \(error)\n".data(using: .utf8)!) }
        DispatchQueue.main.async { box.ok = (result == .available); box.finished = true }
    }
    let deadline = Date().addingTimeInterval(ASSET_WAIT)
    while !box.finished && Date() < deadline {
        _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.2))
    }
    let ok = box.ok
    return ok || ce.hasAvailableAssets
}

func backend(_ lang: NLLanguage) -> (String, Embed)? {
    if let m = NLEmbedding.sentenceEmbedding(for: lang) {
        return ("sentence:\(m.dimension)", { m.vector(for: $0) })
    }
    if #available(macOS 14.0, *), let ce = NLContextualEmbedding(language: lang), ensureAssets(ce),
       (try? ce.load()) != nil {
        return ("contextual:\(ce.dimension)", { text in
            guard let r = try? ce.embeddingResult(for: text, language: lang) else { return nil }
            var rows: [[Double]] = []
            r.enumerateTokenVectors(in: text.startIndex..<text.endIndex) { v, _ in rows.append(v); return true }
            return mean(rows)
        })
    }
    if let w = NLEmbedding.wordEmbedding(for: lang) {
        return ("word:\(w.dimension)", { text in
            let tok = NLTokenizer(unit: .word)
            tok.string = text
            var rows: [[Double]] = []
            tok.enumerateTokens(in: text.startIndex..<text.endIndex) { range, _ in
                if let v = w.vector(for: text[range].lowercased()) { rows.append(v) }
                return true
            }
            return mean(rows)
        })
    }
    return nil
}

func language(_ tag: String) -> NLLanguage { tag == "zh" ? .simplifiedChinese : .english }

func embedLoop() -> Never {
    var models: [String: Embed] = [:]
    var tried = Set<String>()
    func model(_ tag: String) -> Embed? {
        if !tried.contains(tag) {
            tried.insert(tag)
            models[tag] = backend(language(tag))?.1
        }
        return models[tag]
    }
    while let line = readLine(strippingNewline: true) {
        autoreleasepool {
            var out = ""
            if let tab = line.firstIndex(of: "\t") {
                let tag = String(line[..<tab])
                let text = String(line[line.index(after: tab)...]).trimmingCharacters(in: .whitespaces)
                if !text.isEmpty, let m = model(tag), let v = m(text), v.contains(where: { $0 != 0 }) {
                    out = v.map { String(format: "%.5f", $0) }.joined(separator: ",")
                }
            }
            print(out)
        }
        // The client keeps stdin open between batches, even for empty answers.
        guard fflush(stdout) == 0 else { exit(1) }
    }
    exit(0)
}

func readText(_ url: URL) -> String? {
    if url.pathExtension.lowercased() == "pdf" {
        var out = ""
        let ok = pdfPages(url) { img in
            out += recognize(img) + "\n"
            return out.count < MAX_CHARS
        }
        return ok ? out : nil
    }
    guard let img = imageFile(url) else { return nil }
    return recognize(img)
}

// One request at a time. Count UTF-8 bytes so newlines and empty text are
// unambiguous. A failed file has no body and does not end the session.
func ocrLoop() -> Never {
    let output = FileHandle.standardOutput
    while let line = readLine() {
        autoreleasepool {
            guard let tab = line.firstIndex(of: "\t"),
                  let id = UInt64(line[..<tab]) else { exit(2) }
            let path = String(line[line.index(after: tab)...])
            guard let text = readText(URL(fileURLWithPath: path)) else {
                output.write(Data("\(id)\t-\n".utf8))
                return
            }
            let body = Data(text.trimmingCharacters(in: .whitespacesAndNewlines).utf8)
            output.write(Data("\(id)\t\(body.count)\n".utf8))
            output.write(body)
        }
    }
    exit(0)
}

if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "ocr-queue" { ocrLoop() }
if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "embed-info" {
    for tag in ["zh", "en"] { print("\(tag)\t\(backend(language(tag))?.0 ?? "none")") }
    exit(0)
}
if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "embed" { embedLoop() }

guard CommandLine.arguments.count == 2 else {
    FileHandle.standardError.write("usage: lumen-ocr <file>\n".data(using: .utf8)!)
    exit(2)
}
let url = URL(fileURLWithPath: CommandLine.arguments[1])
guard let out = readText(url) else { exit(1) }
print(out.trimmingCharacters(in: .whitespacesAndNewlines))
