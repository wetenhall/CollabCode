import AVFoundation
import Foundation
import whisper

// This helper has no project access protocol. It only reads a stop signal and
// returns status and text on its private pipe. No recording is written to disk.
private func send(_ event: String, _ text: String = "") {
    guard var line = try? JSONSerialization.data(withJSONObject: ["event":event, "text":text]) else { exit(1) }
    line.append(10)
    FileHandle.standardOutput.write(line)
}

private func fail(_ message: String) -> Never {
    send("end", message)
    exit(1)
}

private func transcribe(_ audio: [Float]) -> Never {
    guard audio.count > 4000, audio.contains(where: { abs($0) > 0.003 }) else {
        fail("No speech detected. Check your input volume and try again.")
    }
    let model = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
        .deletingLastPathComponent().appendingPathComponent("Resources/ggml-base.en-q5_1.bin")
    var options = whisper_context_default_params()
    options.use_gpu = false
    guard let ctx = whisper_init_from_file_with_params(model.path, options) else {
        fail("The offline speech model could not be loaded. Reinstall the Mac app.")
    }
    var params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY)
    params.n_threads = Int32(min(6, max(1, ProcessInfo.processInfo.activeProcessorCount - 1)))
    params.no_context = true
    params.suppress_nst = true
    params.print_progress = false
    params.print_realtime = false
    params.print_timestamps = false
    params.temperature_inc = 0
    let status = audio.withUnsafeBufferPointer {
        whisper_full(ctx, params, $0.baseAddress, Int32($0.count))
    }
    guard status == 0 else { fail("Could not transcribe this recording locally. Try again.") }
    var text = ""
    for i in 0..<whisper_full_n_segments(ctx) {
        if let segment = whisper_full_get_segment_text(ctx, i) { text += String(cString: segment) }
    }
    whisper_free(ctx)
    let transcript = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !transcript.isEmpty else { fail("No speech detected. Please try again.") }
    send("result", transcript)
    send("end")
    exit(0)
}

@main
private final class Recorder: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
    private let queue = DispatchQueue(label: "local.collabcode.microphone")
    private let session = AVCaptureSession()
    private let output = AVCaptureAudioDataOutput()
    private var samples = [Float]()
    private var stopped = false

    static func main() {
        // The regression test pipes synthetic 16 kHz mono float PCM into this
        // same inference path without opening a recording device.
        if CommandLine.arguments.dropFirst().first == "--pcm" {
            let data = FileHandle.standardInput.readDataToEndOfFile()
            transcribe(data.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) })
        }
        let recorder = Recorder()
        recorder.queue.async { recorder.start() }
        DispatchQueue.global().async {
            guard readLine() == "stop" else { exit(0) } // parent closed
            recorder.queue.async { recorder.stop() }
        }
        dispatchMain()
    }

    private func start() {
        guard let device = AVCaptureDevice.default(for: .audio),
              let input = try? AVCaptureDeviceInput(device: device),
              session.canAddInput(input) else {
            fail("No microphone available. Connect a microphone and select it in System Settings → Sound → Input.")
        }
        session.addInput(input)
        guard session.canAddOutput(output) else { fail("Try a different microphone in System Settings → Sound → Input.") }
        session.addOutput(output)
        // Convert on the output side. Never change the hardware input bus format.
        output.audioSettings = [
            AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16000,
            AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 32,
            AVLinearPCMIsFloatKey: true, AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false
        ]
        output.setSampleBufferDelegate(self, queue: queue)
        for name in [AVCaptureSession.runtimeErrorNotification, AVCaptureSession.wasInterruptedNotification] {
            NotificationCenter.default.addObserver(forName: name, object: session, queue: nil) { [weak self] _ in
                self?.queue.async { [weak self] in
                    if self?.stopped == false { fail("Microphone interrupted. Check the selected input and retry.") }
                }
            }
        }
        session.startRunning()
        guard session.isRunning else { fail("Could not start the microphone. Check your sound input.") }
        queue.asyncAfter(deadline: .now() + 5) {
            if self.samples.isEmpty { fail("No audio received. Check your microphone in System Settings → Sound.") }
        }
        queue.asyncAfter(deadline: .now() + 60) { self.stop() }
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard !stopped, sample.isValid, sample.dataReadiness == .ready, sample.numSamples > 0 else { return }
        guard let description = sample.formatDescription,
              let format = CMAudioFormatDescriptionGetStreamBasicDescription(description)?.pointee,
              format.mFormatID == kAudioFormatLinearPCM, format.mSampleRate == 16000,
              format.mChannelsPerFrame == 1, format.mBytesPerFrame == 4,
              format.mFormatFlags & kAudioFormatFlagIsFloat != 0,
              let block = sample.dataBuffer, block.dataLength == sample.numSamples * 4 else {
            fail("Unsupported microphone format. Choose a different input in System Settings → Sound.")
        }
        var chunk = [Float](repeating: 0, count: sample.numSamples)
        let copied = chunk.withUnsafeMutableBytes { bytes in
            CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: bytes.count, destination: bytes.baseAddress!)
        }
        guard copied == noErr else { fail("Could not read the microphone. Try again.") }
        if samples.isEmpty { send("listening") }
        samples.append(contentsOf: chunk)
        if samples.count >= 16000 * 60 { stop() }
    }

    private func stop() {
        guard !stopped else { return }
        stopped = true
        output.setSampleBufferDelegate(nil, queue: nil)
        session.stopRunning()
        send("processing")
        transcribe(samples)
    }
}
