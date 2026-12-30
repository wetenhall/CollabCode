import AVFoundation
import Foundation

// Only the main queue touches the active session. Capture and inference run in
// a disposable child so a failing audio driver cannot terminate the editor.
final class Dictation {
    var emit: (([String:String]) -> Void)?
    private var active: String?
    private var worker: Process?
    private var input: Pipe?

    func handle(action: String, id: String) {
        if action == "start" {
            finish()
            active = id
            guard AVCaptureDevice.default(for: .audio) != nil else {
                finish("Connect a microphone and choose it in System Settings → Sound → Input.")
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 25) {
                if self.active == id && self.worker == nil {
                    self.finish("Check Microphone access in System Settings → Privacy & Security, then retry.")
                }
            }
            AVCaptureDevice.requestAccess(for: .audio) { allowed in
                DispatchQueue.main.async {
                    guard self.active == id else { return }
                    if allowed { self.listen(id) }
                    else { self.finish("Allow Microphone for CollabCode in System Settings → Privacy & Security.") }
                }
            }
        } else if active == id {
            if action == "stop", let input {
                do {
                    try input.fileHandleForWriting.write(contentsOf: Data("stop\n".utf8))
                } catch { finish("Microphone disconnected. Please try again.") }
            } else { finish() }
        }
    }

    private func listen(_ id: String) {
        let child = Process()
        child.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/VoiceWorker")
        let commands = Pipe(), events = Pipe()
        // If the helper exits just before Stop, receive a write error instead
        // of terminating the app with SIGPIPE.
        _ = fcntl(commands.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
        child.standardInput = commands
        child.standardOutput = events
        child.standardError = FileHandle.nullDevice
        do { try child.run() }
        catch { finish("Could not launch the local speech helper. Reinstall the Mac app."); return }
        worker = child
        input = commands
        DispatchQueue.global(qos: .userInitiated).async {
            var pending = Data()
            while true {
                let part = events.fileHandleForReading.availableData
                if part.isEmpty { break }
                pending.append(part)
                while let end = pending.firstIndex(of: 10) {
                    let line = pending[..<end]
                    pending.removeSubrange(...end)
                    guard let event = try? JSONDecoder().decode([String:String].self, from: line) else { continue }
                    DispatchQueue.main.async {
                        guard self.active == id else { return }
                        if event["event"] == "end" { self.finish(event["text"] ?? "") }
                        else {
                            self.emit?(["id": id, "event": event["event"] ?? "", "text": event["text"] ?? ""])
                        }
                    }
                }
            }
            DispatchQueue.main.async {
                if self.active == id { self.finish("The speech helper stopped. Check your microphone and retry.") }
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 95) {
            if self.active == id { self.finish("Local transcription timed out. Try a shorter prompt.") }
        }
    }

    func finish(_ message: String = "") {
        guard let id = active else { return }
        active = nil
        try? input?.fileHandleForWriting.close()
        input = nil
        if let worker, worker.isRunning { worker.terminate() }
        worker = nil
        emit?(["event":"end","id":id,"text":message])
    }
}
