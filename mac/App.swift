import AppKit
import WebKit

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate, WKScriptMessageHandler {
    let service = Process()
    let dictation = Dictation()
    var window: NSWindow!
    var browser: WKWebView!
    var quitting = false
    let origin = URL(string: "http://127.0.0.1:47831/")!
    let output = Pipe()
    private var pendingInvite: String?
    private var pageReady = false
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if window?.isMiniaturized == true { window.deminiaturize(nil) }
        window?.makeKeyAndOrderFront(nil)
        return true
    }

    private func serviceStopped(portBusy: Bool) {
        guard !quitting else { return }
        if portBusy {
            // Never send the local key or an invitation to a process just
            // because it has the right port or bundle identifier.
            if let id = Bundle.main.bundleIdentifier,
               let other = NSRunningApplication.runningApplications(withBundleIdentifier: id)
                .first(where: { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier &&
                                $0.isFinishedLaunching && !$0.isTerminated }) {
                if pendingInvite != nil {
                    fail("CollabCode is already open. In that window, choose Join project and paste your invitation link.")
                    return
                }
                other.unhide()
                if other.activate(options: [.activateAllWindows]) {
                    NSApp.terminate(nil)
                    return
                }
            }
            fail("Port 47831 is already in use. If you started CollabCode in Terminal, return to that session or stop it with Control-C before reopening the app.")
            return
        }
        fail(pageReady
             ? "The local project service stopped unexpectedly. Reopen CollabCode to reconnect."
             : "The local project service could not start. Check available disk space and write access to ~/.collabcode.")
    }
    func application(_ application: NSApplication, open urls: [URL]) {
        guard let link = urls.first?.absoluteString, link.hasPrefix("collabcode://join/#"), link.count < 8000 else { return }
        pendingInvite = link
        deliverInvite()
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        pageReady = true
        deliverInvite()
    }
    private func deliverInvite() {
        guard pageReady, let link = pendingInvite else { return }
        pendingInvite = nil
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
        browser.callAsyncJavaScript("window.receiveInvite?.(link)", arguments:["link":link], in:nil, in:.page, completionHandler:nil)
    }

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
        browser.configuration.userContentController.add(self, name: "dictation")
        dictation.emit = { [weak self] event in
            self?.browser.callAsyncJavaScript("window.collabSpeech?.(event)", arguments: ["event":event], in:nil, in:.page, completionHandler:nil)
        }
        browser.uiDelegate = self
        browser.navigationDelegate = self
        browser.underPageBackgroundColor = .windowBackgroundColor
        window.contentView = browser
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
        service.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/node")
        service.arguments = [Bundle.main.resourceURL!.appendingPathComponent("server.cjs").path, "--desktop"]
        service.environment = ["HOME":NSHomeDirectory(),"PATH":"/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"]
        service.standardOutput = output
        service.standardInput = Pipe()
        service.terminationHandler = { [weak self] process in
            if process.terminationReason == .exit && process.terminationStatus == 42 {
                DispatchQueue.main.async { NSApp.terminate(nil) }
                return
            }
            let portBusy = process.terminationReason == .exit && process.terminationStatus == 48
            DispatchQueue.main.async { self?.serviceStopped(portBusy: portBusy) }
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
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host == "127.0.0.1",
              message.frameInfo.securityOrigin.port == 47831 else { return }
        if message.name == "dictation", let body = message.body as? [String:String],
           let action = body["action"], let id = body["id"] {
            dictation.handle(action: action, id: id)
        }
        if message.name == "edited", let state = message.body as? Bool { window.isDocumentEdited = state }
    }
    func fail(_ message: String) {
        let alert = NSAlert()
        alert.messageText = pageReady ? "CollabCode lost its local connection" : "Cannot start CollabCode"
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
        dictation.finish()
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
