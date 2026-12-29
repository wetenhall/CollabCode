import AppKit
import WebKit

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate, WKScriptMessageHandler {
    let service = Process()
    var window: NSWindow!
    var browser: WKWebView!
    var quitting = false
    let origin = URL(string: "http://127.0.0.1:47831/")!
    let output = Pipe()

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.appearance = NSAppearance(named: .darkAqua)
        let main = NSMenu()
        let appMenu = NSMenu()
        main.addItem(withTitle: "CollabCode", action: nil, keyEquivalent: "").submenu = appMenu
        appMenu.addItem(withTitle: "Quit CollabCode", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = NSMenu(title: "Edit")
        main.addItem(withTitle: "Edit", action: nil, keyEquivalent: "").submenu = edit
        for (label, action, key) in [("Undo","undo:","z"),("Redo","redo:","Z"),("Cut","cut:","x"),("Copy","copy:","c"),("Paste","paste:","v"),("Select All","selectAll:","a")] {
            edit.addItem(withTitle: label, action: Selector(action), keyEquivalent: key)
        }
        edit.addItem(withTitle: "Save local file", action: #selector(saveLocal(_:)), keyEquivalent: "s").target = self
        NSApp.mainMenu = main
        window = NSWindow(contentRect: NSMakeRect(0,0,1340,815), styleMask: [.titled,.resizable,.closable,.miniaturizable],backing: .buffered,defer: false)
        window.title="CollabCode"
        window.delegate = self
        window.minSize = NSMakeSize(760,540)
        window.isReleasedWhenClosed = false
        window.center()
        browser = WKWebView(frame: window.contentView!.bounds)
        browser.configuration.userContentController.add(self, name: "edited")
        browser.uiDelegate = self
        browser.navigationDelegate = self
        browser.underPageBackgroundColor = .windowBackgroundColor
        window.contentView = browser
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
        service.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/node")
        service.arguments = [Bundle.main.resourceURL!.appendingPathComponent("server.cjs").path]
        service.environment = ["HOME":NSHomeDirectory(),"PATH":"/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"]
        service.standardOutput = output
        service.standardInput = Pipe()
        service.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                if let app = self, !app.quitting { app.fail("The local project service stopped. Check that port 47831 is free and your home folder is writable.") }
            }
        }
        output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            handle.readabilityHandler = nil
            guard !data.isEmpty else { return }
            guard let line = String(data: data, encoding: .utf8), let address = line.split(separator: " ").last, let local = URL(string: String(address).trimmingCharacters(in: .whitespacesAndNewlines)) else { return }
            DispatchQueue.main.async { if let app = self { app.browser.load(URLRequest(url:local)) } }
        }
        do { try service.run() } catch { fail(error.localizedDescription) }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "edited", let state = message.body as? Bool { window.isDocumentEdited = state }
    }
    func fail(_ message: String) {
        let alert = NSAlert()
        alert.messageText = "Cannot start CollabCode"
        alert.informativeText = message
        alert.runModal()
        NSApp.terminate(nil)
    }
    func canClose() -> Bool {
        guard window?.isDocumentEdited == true else { return true }
        let alert = NSAlert()
        alert.messageText = "Discard unsaved local edits?"
        alert.informativeText = "Save the file before closing to keep your changes."
        alert.addButton(withTitle: "Keep editing")
        alert.addButton(withTitle: "Discard")
        if alert.runModal() == .alertSecondButtonReturn {
            window.isDocumentEdited = false
            return true
        }
        return false
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool { canClose() }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        return canClose() ? .terminateNow : .terminateCancel
    }
    @objc func saveLocal(_ sender: Any?) {
        browser.evaluateJavaScript("document.getElementById('save').click()")
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) {
        quitting = true
        if service.isRunning { service.terminate() }
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = false
        panel.beginSheetModal(for:window){ response in completionHandler(response == .OK ? panel.urls : nil) }
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload { decisionHandler(.download) }
        else { decisionHandler(action.request.url?.absoluteString.components(separatedBy:"#").first == origin.absoluteString ? .allow : .cancel) }
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.beginSheetModal(for:window){ result in completionHandler(result == .OK ? panel.url : nil) }
    }
}
let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
