// Local Switchboard: a small Mac app that shows the chat window in a window of its own. No browser, no extensions.
// It starts the local model and the window server (through `sb window`), then shows the page they serve on this Mac only.
import Cocoa
import WebKit

let root = Bundle.main.object(forInfoDictionaryKey: "SBRoot") as? String ?? ""
let address = URL(string: "http://127.0.0.1:8087/")!

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
  var window: NSWindow!
  var web: WKWebView!
  var tries = 0

  func applicationDidFinishLaunching(_ note: Notification) {
    let cfg = WKWebViewConfiguration()
    web = WKWebView(frame: .zero, configuration: cfg)
    web.navigationDelegate = self; web.uiDelegate = self
    web.setValue(false, forKey: "drawsBackground")
    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 860), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = "Local Switchboard"; window.contentView = web; window.delegate = self
    window.backgroundColor = NSColor(red: 0.08, green: 0.10, blue: 0.09, alpha: 1)
    window.center(); window.setFrameAutosaveName("LocalSwitchboardMain"); window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    menus()
    web.loadHTMLString("<body style='background:#141917;color:#94a19a;font:15px -apple-system;display:flex;height:100vh;align-items:center;justify-content:center'>Starting the local model. The first start takes about 20 seconds.</body>", baseURL: nil)
    DispatchQueue.global().async { self.startServers(); DispatchQueue.main.async { self.load() } }
  }

  // Same as typing `sb window` in a terminal, without opening a browser.
  func startServers() {
    let p = Process(); p.executableURL = URL(fileURLWithPath: "/bin/zsh")
    p.arguments = ["-lc", "SB_WINDOW_NOOPEN=1 '\(root)/bin/sb' window"]
    p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
    do { try p.run(); p.waitUntilExit() } catch {}
  }
  func load() { web.load(URLRequest(url: address, cachePolicy: .reloadIgnoringLocalCacheData)) }
  func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) {
    tries += 1
    if tries < 40 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.load() } }
    else { w.loadHTMLString("<body style='background:#141917;color:#e6ebe7;font:15px -apple-system;padding:40px'>Couldn't reach Switchboard. Open a terminal and type: sb window</body>", baseURL: nil) }
  }
  func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
    if w.url?.host == "127.0.0.1" { tries = 0; try? "loaded \(Date())".write(toFile: root + "/run/app.status", atomically: true, encoding: .utf8) }
  }
  // Only the Switchboard page loads here. Any other link opens in the normal browser.
  func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    if let u = a.request.url, u.scheme == "http" || u.scheme == "https", u.host != "127.0.0.1" { NSWorkspace.shared.open(u); decisionHandler(.cancel) } else { decisionHandler(.allow) }
  }
  // The Attach button: a normal Mac file picker.
  func webView(_ w: WKWebView, runOpenPanelWith p: WKOpenPanelParameters, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
    let panel = NSOpenPanel(); panel.allowsMultipleSelection = p.allowsMultipleSelection; panel.canChooseDirectories = false
    panel.beginSheetModal(for: window) { r in completionHandler(r == .OK ? panel.urls : nil) }
  }
  func applicationShouldTerminateAfterLastWindowClosed(_ a: NSApplication) -> Bool { true }

  @objc func reload() { web.reloadFromOrigin() }
  @objc func bigger() { web.pageZoom = min(web.pageZoom + 0.1, 2.0) }
  @objc func smaller() { web.pageZoom = max(web.pageZoom - 0.1, 0.6) }
  @objc func actual() { web.pageZoom = 1.0 }

  func menus() {
    let main = NSMenu()
    func add(_ title: String, _ items: [NSMenuItem]) { let m = NSMenu(title: title); items.forEach { m.addItem($0) }; let i = NSMenuItem(); i.submenu = m; main.addItem(i) }
    func item(_ t: String, _ s: Selector?, _ k: String, _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem { let i = NSMenuItem(title: t, action: s, keyEquivalent: k); i.keyEquivalentModifierMask = mods; return i }
    add("Local Switchboard", [item("Hide Local Switchboard", #selector(NSApplication.hide(_:)), "h"), .separator(), item("Quit Local Switchboard", #selector(NSApplication.terminate(_:)), "q")])
    add("Edit", [item("Undo", Selector(("undo:")), "z"), item("Redo", Selector(("redo:")), "z", [.command, .shift]), .separator(), item("Cut", #selector(NSText.cut(_:)), "x"), item("Copy", #selector(NSText.copy(_:)), "c"), item("Paste", #selector(NSText.paste(_:)), "v"), item("Select All", #selector(NSText.selectAll(_:)), "a")])
    add("View", [item("Reload", #selector(reload), "r"), .separator(), item("Bigger", #selector(bigger), "+"), item("Smaller", #selector(smaller), "-"), item("Actual Size", #selector(actual), "0")])
    add("Window", [item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"), item("Close", #selector(NSWindow.performClose(_:)), "w")])
    NSApp.mainMenu = main
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
