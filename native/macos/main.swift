// Streams live speech-to-text to stdout as JSON lines: {"text": "...", "final": bool}
// Usage: voice-stream [--locale en-US] [--words "EKS,Grafana,kubectl"] [--file path.wav]
// Stops on SIGINT/SIGTERM or when stdin closes, then emits a final line and exits.
import AVFoundation
import Foundation
import Speech

setvbuf(stdout, nil, _IOLBF, 0)

func emit(_ dict: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: dict),
       let line = String(data: data, encoding: .utf8) {
        print(line)
    }
}

let debug = ProcessInfo.processInfo.environment["VOICE_DEBUG"] != nil
func log(_ message: String) {
    if debug { FileHandle.standardError.write(("[voice \(String(format: "%.3f", Date().timeIntervalSince1970.truncatingRemainder(dividingBy: 100)))] " + message + "\n").data(using: .utf8)!) }
}

func fail(_ message: String) -> Never {
    emit(["error": message])
    exit(1)
}

var args = CommandLine.arguments.dropFirst()
var localeID = Locale.current.identifier
var filePath: String?
var vocabulary: [String] = []
var engine = "speech"
while let arg = args.popFirst() {
    switch arg {
    case "--locale": localeID = args.popFirst() ?? localeID
    case "--file": filePath = args.popFirst()
    case "--engine": engine = args.popFirst() ?? engine
    case "--words":
        vocabulary = (args.popFirst() ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
    default: break
    }
}

final class Session: @unchecked Sendable {
    let lock = NSLock()
    var finalized = ""
    var volatile = ""
    var lastSent = ""

    func update(_ text: String, isFinal: Bool) {
        if lastSent.isEmpty { log("first partial: \(text)") }
        lock.withLock {
            if isFinal {
                finalized += text
                volatile = ""
            } else {
                volatile = text
            }
        }
        publish()
    }

    func flush() {
        lock.withLock {
            finalized += volatile
            volatile = ""
        }
        publish(final: true)
    }

    func publish(final: Bool = false) {
        let (text, changed) = lock.withLock {
            let text = (finalized + volatile).trimmingCharacters(in: .whitespacesAndNewlines)
            let changed = text != lastSent
            lastSent = text
            return (text, changed)
        }
        if changed || final { emit(["text": text, "final": final]) }
    }
}

let session = Session()

func run() async {
    guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: localeID)) else {
        fail("Locale \(localeID) is not supported")
    }
    let module: any SpeechModule
    let results: AsyncThrowingStream<(String, Bool), Error>
    if engine == "dictation" {
        let t = DictationTranscriber(locale: locale, contentHints: [], transcriptionOptions: [.punctuation],
                                     reportingOptions: [.volatileResults, .frequentFinalization], attributeOptions: [])
        module = t
        results = AsyncThrowingStream { c in
            Task { do { for try await r in t.results { c.yield((String(r.text.characters), r.isFinal)) }; c.finish() } catch { c.finish(throwing: error) } }
        }
    } else {
        let t = SpeechTranscriber(locale: locale, transcriptionOptions: [],
                                  reportingOptions: [.volatileResults, .fastResults], attributeOptions: [])
        module = t
        results = AsyncThrowingStream { c in
            Task { do { for try await r in t.results { c.yield((String(r.text.characters), r.isFinal)) }; c.finish() } catch { c.finish(throwing: error) } }
        }
    }
    log("engine \(engine)")

    do {
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) {
            emit(["status": "downloading-model"])
            try await request.downloadAndInstall()
        }
    } catch {
        fail("Model install failed: \(error.localizedDescription)")
    }

    let analyzer = SpeechAnalyzer(modules: [module])
    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]) else {
        fail("No compatible audio format")
    }
    let (input, builder) = AsyncStream<AnalyzerInput>.makeStream()

    let resultsTask = Task {
        do {
            for try await (text, isFinal) in results {
                session.update(text, isFinal: isFinal)
            }
        } catch {
            emit(["error": "Recognition failed: \(error.localizedDescription)"])
        }
    }

    if !vocabulary.isEmpty {
        let context = AnalysisContext()
        context.contextualStrings[.general] = vocabulary
        do { try await analyzer.setContext(context); log("context set: \(vocabulary.count) words") }
        catch { log("setContext failed: \(error)") }
    }
    try? await analyzer.prepareToAnalyze(in: format)
    log("prepared")

    do {
        try await analyzer.start(inputSequence: input)
    } catch {
        fail("Analyzer start failed: \(error.localizedDescription)")
    }


    func converter(from source: AVAudioFormat) -> (AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        if source == format { return { $0 } }
        guard let conv = AVAudioConverter(from: source, to: format) else { fail("Cannot convert audio") }
        conv.primeMethod = .none
        return { buffer in
            let ratio = format.sampleRate / source.sampleRate
            let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 1
            guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
            var consumed = false
            var error: NSError?
            conv.convert(to: out, error: &error) { _, status in
                if consumed { status.pointee = .noDataNow; return nil }
                consumed = true
                status.pointee = .haveData
                return buffer
            }
            return error == nil ? out : nil
        }
    }

    let stopSignal = AsyncStream<Void>.makeStream()
    let stopContinuation = stopSignal.continuation
    let requestStop: @Sendable () -> Void = { stopContinuation.yield(()) }

    var engine: AVAudioEngine?
    if let filePath {
        do {
            let file = try AVAudioFile(forReading: URL(fileURLWithPath: filePath))
            let convert = converter(from: file.processingFormat)
            while file.framePosition < file.length {
                guard let buf = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 4096) else { break }
                try file.read(into: buf)
                if buf.frameLength == 0 { break }
                if let out = convert(buf) { builder.yield(AnalyzerInput(buffer: out)) }
            }
        } catch {
            fail("Cannot read file: \(error.localizedDescription)")
        }
        requestStop()
    } else {
        let audio = AVAudioEngine()
        let node = audio.inputNode
        let source = node.outputFormat(forBus: 0)
        let convert = converter(from: source)
        log("input format \(source)")
        nonisolated(unsafe) var frames = 0
        nonisolated(unsafe) var heard = false
        node.installTap(onBus: 0, bufferSize: 1024, format: source) { buffer, _ in
            frames += 1
            if debug, !heard, let data = buffer.floatChannelData?[0] {
                var peak: Float = 0
                for i in 0..<Int(buffer.frameLength) { peak = max(peak, abs(data[i])) }
                if peak > 0.02 { heard = true; log("sound onset frame=\(buffer.frameLength)") }
            }
            if debug, frames % 50 == 0, let data = buffer.floatChannelData?[0] {
                var peak: Float = 0
                for i in 0..<Int(buffer.frameLength) { peak = max(peak, abs(data[i])) }
                log("buffers=\(frames) peak=\(peak)")
            }
            if let out = convert(buffer) { builder.yield(AnalyzerInput(buffer: out)) }
        }
        do {
            audio.prepare()
            try audio.start()
        } catch {
            fail("Microphone start failed: \(error.localizedDescription)")
        }
        engine = audio
        emit(["status": "listening"])

        for sig in [SIGINT, SIGTERM] {
            signal(sig, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            source.setEventHandler { requestStop() }
            source.resume()
            signalSources.append(source)
        }
        FileHandle.standardInput.readabilityHandler = { handle in
            if handle.availableData.isEmpty {
                handle.readabilityHandler = nil
                requestStop()
            }
        }
    }

    for await _ in stopSignal.stream { break }
    log("stop requested")

    engine?.inputNode.removeTap(onBus: 0)
    engine?.stop()
    builder.finish()
    log("input finished")
    do {
        try await analyzer.finalizeAndFinishThroughEndOfInput()
    } catch {
        emit(["error": "Finalize failed: \(error.localizedDescription)"])
    }
    log("finalized")
    await resultsTask.value
    log("results done")
    session.flush()
    exit(0)
}

nonisolated(unsafe) var signalSources: [DispatchSourceSignal] = []

Task { await run() }
dispatchMain()
