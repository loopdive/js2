// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/// (#9937) A window with the system's own web view, which runs the notebook's WebAssembly module. What the notebook
/// prints goes to the standard output.
import Cocoa
import WebKit

final class NotebookApp: NSObject, NSApplicationDelegate, WKScriptMessageHandler {
  private let view: WKWebView
  private let window: NSWindow

  override init() {
    let configuration = WKWebViewConfiguration()
    view = WKWebView(frame: .zero, configuration: configuration)
    let size = NSRect(x: 0, y: 0, width: 400, height: 590)
    window = NSWindow(
      contentRect: size, styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
    super.init()
    configuration.userContentController.add(self, name: "print")
    window.title = "Spiral"
    window.contentView = view
  }

  func applicationDidFinishLaunching(_: Notification) {
    run()
    window.center()
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  func applicationShouldTerminateAfterLastWindowClosed(_: NSApplication) -> Bool { true }

  /// WebGPU exists only in secure pages, so the text gets an address with https. Nothing is loaded from there.
  @objc func run() {
    let page = Bundle.main.url(forResource: "notebook", withExtension: "html")!
    view.loadHTMLString(try! String(contentsOf: page, encoding: .utf8), baseURL: URL(string: "https://localhost/")!)
  }

  func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
    print(message.body)
    fflush(stdout)
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let notebook = NotebookApp()
app.delegate = notebook

let commands = NSMenu()
commands.addItem(withTitle: "Train Again", action: #selector(NotebookApp.run), keyEquivalent: "r").target = notebook
commands.addItem(withTitle: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
let bar = NSMenu()
bar.addItem(NSMenuItem())
bar.items[0].submenu = commands
app.mainMenu = bar
app.run()
