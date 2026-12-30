// Operator-only helper. OAuth credentials travel to the pinned Wrangler CLI
// through an anonymous pipe, never as command arguments or project files.
import AppKit
import UniformTypeIdentifiers

let origin = "https://collabcode-accounts.collabcode-relay.workers.dev"
let relay = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
let client = NSTextField()
let secret = NSSecureTextField()
let message = NSTextField(wrappingLabelWithString: "")
let picker = NSSegmentedControl(
  labels: ["GitHub", "Google"], trackingMode: .selectOne, target: nil, action: nil)
let instructions = NSTextField(wrappingLabelWithString: "")
let callback = NSTextField(labelWithString: "")
let submit = NSButton(title: "Save to Cloudflare", target: nil, action: nil)
let loadJSON = NSButton(title: "Import Google JSON…", target: nil, action: nil)
let register = NSButton(title: "Open GitHub registration ↗", target: nil, action: nil)
let completed = NSTextField(labelWithString: "")
let app = NSApplication.shared
let setupWindow = NSWindow(
  contentRect: NSRect(x: 0, y: 0, width: 590, height: 572),
  styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)

final class Controller: NSObject, NSApplicationDelegate, NSWindowDelegate {
  var github: Bool { picker.selectedSegment == 0 }
  var provider: String { github ? "GitHub" : "Google" }
  var saved = Set<String>()
  func place(_ v: NSView, _ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat = 26) {
    v.frame = NSRect(x: x, y: y, width: width, height: height)
    setupWindow.contentView!.addSubview(v)
  }
  func label(_ text: String, _ y: CGFloat, _ size: CGFloat = 13) {
    let l = NSTextField(labelWithString: text)
    l.font = .systemFont(ofSize: size, weight: .semibold)
    place(l, 24, y, 540, 27)
  }
  func applicationDidFinishLaunching(_ notification: Notification) {
    let main = NSMenu()
    let menu = NSMenu()
    main.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = menu
    menu.addItem(
      withTitle: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    let edit = NSMenu(title: "Edit")
    main.addItem(withTitle: "Edit", action: nil, keyEquivalent: "").submenu = edit
    for (title, key, selector) in [
      ("Copy", "c", "copy:"), ("Paste", "v", "paste:"), ("Select All", "a", "selectAll:"),
    ] {
      edit.addItem(withTitle: title, action: Selector(selector), keyEquivalent: key)
    }
    app.mainMenu = main
    setupWindow.title = "CollabCode · Set up sign-in"
    setupWindow.delegate = self
    setupWindow.isReleasedWhenClosed = false
    label("Connect your sign-in providers", 519, 20)
    picker.selectedSegment = 0
    picker.target = self
    picker.action = #selector(change)
    picker.setWidth(104, forSegment: 0)
    picker.setWidth(104, forSegment: 1)
    place(picker, 20, 477, 236, 30)
    register.target = self
    register.action = #selector(launch)
    place(register, 307, 477, 262, 30)
    instructions.font = .systemFont(ofSize: 13)
    place(instructions, 24, 379, 542, 88)
    label("Homepage", 352)
    let home = NSTextField(labelWithString: origin)
    home.isSelectable = true
    place(home, 24, 328, 455, 25)
    label("Callback URL", 296)
    callback.isSelectable = true
    place(callback, 24, 272, 463, 25)
    for (index, y) in [330, 274].enumerated() {
      let b = NSButton(title: "Copy", target: self, action: #selector(copyURL(_:)))
      b.tag = index
      place(b, 493, CGFloat(y), 76, 28)
    }
    label("Client ID", 234)
    client.placeholderString = "From your OAuth app"
    client.usesSingleLineMode = true
    place(client, 24, 204, 542, 28)
    label("Client secret", 168)
    secret.placeholderString = "Paste here only. Do not send it in chat."
    place(secret, 24, 138, 542, 28)
    loadJSON.target = self
    loadJSON.action = #selector(importJSON)
    place(loadJSON, 18, 91, 210, 34)
    submit.target = self
    submit.action = #selector(save)
    place(submit, 363, 91, 208, 34)
    message.font = .systemFont(ofSize: 12)
    place(message, 24, 42, 542, 38)
    completed.textColor = .systemGreen
    place(completed, 24, 10, 545, 28)
    change()
    setupWindow.center()
    setupWindow.makeKeyAndOrderFront(nil)
    app.activate(ignoringOtherApps: true)
  }
  @objc func copyURL(_ sender: NSButton) {
    let board = NSPasteboard.general
    board.clearContents()
    board.setString(sender.tag == 0 ? origin : callback.stringValue, forType: .string)
  }
  @objc func launch() {
    NSWorkspace.shared.open(
      URL(
        string: github
          ? "https://github.com/settings/applications/new"
          : "https://console.cloud.google.com/auth/clients")!)
  }
  @objc func change() {
    client.stringValue = ""
    secret.stringValue = ""
    register.title = github ? "Open GitHub registration ↗" : "Open Google Auth Platform ↗"
    instructions.stringValue =
      github
      ? "1. Register a new OAuth App named CollabCode using the two URLs below. Leave Device Flow off.\n2. Copy the Client ID, generate a client secret and paste both below.\n3. Save to Cloudflare, then choose Google above."
      : "1. Select or create a Google Cloud project. Set up Google Auth Platform for External users in Testing. Add both testers under Audience.\n2. Choose Clients → Create client → Web application. Use CollabCode and the callback below as the Authorized redirect URI.\n3. Import the downloaded client JSON or paste the ID and secret."
    callback.stringValue = origin + "/callback/" + provider.lowercased()
    loadJSON.isHidden = github
    message.stringValue = "Saves only to the collabcode-accounts Worker via Wrangler on this Mac."
    setupWindow.makeFirstResponder(client)
  }
  @objc func importJSON() {
    let p = NSOpenPanel()
    p.allowedContentTypes = [.json]
    guard p.runModal() == .OK, let file = p.url else { return }
    guard let data = try? Data(contentsOf: file),
      let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let web = parsed["web"] as? [String: Any], let id = web["client_id"] as? String,
      let value = web["client_secret"] as? String, let urls = web["redirect_uris"] as? [String],
      urls.contains(callback.stringValue)
    else {
      message.stringValue = "Choose a Google Web application JSON with this exact callback URL."
      return
    }
    client.stringValue = id
    secret.stringValue = value
    message.stringValue = "Ready. Click Save to Cloudflare. Keep the downloaded JSON private."
  }
  func busy(_ enabled: Bool) {
    for b: NSControl in [client, secret, register, picker, loadJSON, submit] {
      b.isEnabled = !enabled
    }
    setupWindow.standardWindowButton(.closeButton)?.isEnabled = !enabled
  }
  @objc func save() {
    let id = client.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    let value = secret.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    guard
      id.range(
        of: github ? "^[A-Za-z0-9_-]{12,80}$" : "^[A-Za-z0-9_-]+[.]apps[.]googleusercontent[.]com$",
        options: .regularExpression) != nil,
      value.range(of: "^[a-zA-Z0-9._~-]{20,256}$", options: .regularExpression) != nil, id != value
    else {
      message.stringValue =
        "Check both fields. Use the OAuth client ID and client secret for this provider."
      return
    }
    let name = provider
    let payload = try! JSONSerialization.data(withJSONObject: [
      name.uppercased() + "_ID": id, name.uppercased() + "_SECRET": value,
    ])
    let task = Process()
    let input = Pipe()
    task.executableURL = URL(fileURLWithPath: "/usr/local/bin/node")
    task.currentDirectoryURL = relay
    task.arguments = [
      "node_modules/wrangler/bin/wrangler.js", "secret", "bulk", "--name", "collabcode-accounts",
      "--config", "accounts/wrangler.jsonc",
    ]
    var env = ProcessInfo.processInfo.environment
    env["PATH"] = "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"
    env["WRANGLER_SEND_METRICS"] = "false"
    env["WRANGLER_LOG"] = "error"
    task.environment = env
    task.standardInput = input
    task.standardOutput = FileHandle.nullDevice
    task.standardError = FileHandle.nullDevice
    busy(true)
    message.stringValue = "Saving " + name + " settings to Cloudflare…"
    task.terminationHandler = { process in
      DispatchQueue.main.async {
        self.busy(false)
        if process.terminationStatus == 0 {
          self.saved.insert(name)
          client.stringValue = ""
          secret.stringValue = ""
          completed.stringValue =
            "Saved on Cloudflare · " + self.saved.sorted().joined(separator: " and ")
          message.stringValue =
            self.saved.count == 2
            ? "Close this window. Sign in from Friends & account to verify each provider."
            : name + " saved. Choose the other provider above to finish."
        } else {
          message.stringValue =
            "Wrangler could not save these settings. Check the Cloudflare login and retry."
        }
      }
    }
    do {
      try task.run()
      try input.fileHandleForWriting.write(contentsOf: payload)
      try input.fileHandleForWriting.close()
    } catch {
      busy(false)
      message.stringValue = "Unable to start Wrangler. Check the local installation."
    }
  }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}
let controller = Controller()
app.delegate = controller
app.setActivationPolicy(.regular)
app.run()
