// Family TV for iPhone and iPad: the family page from the Mac, in its own app instead of a Safari tab.
//
// The page is the same one every device at home gets (public/index.html); this app finds the Mac, shows the page
// edge to edge, and keeps it inside Family TV. Finding the Mac: the address that worked last time, then
// home.local, then every address on the home Wi-Fi (Family TV answers on port 15230 through Home Toolbox).

import SwiftUI
import WebKit

@main
struct FamilyTVApp: App {
  var body: some Scene {
    WindowGroup { RootView() }
  }
}

// MARK: - Finding Family TV

enum Finder {
  static let port = 15230
  private static let savedKey = "familytv.base"

  static var saved: URL? {
    get { UserDefaults.standard.string(forKey: savedKey).flatMap(URL.init(string:)) }
    set { UserDefaults.standard.set(newValue?.absoluteString, forKey: savedKey) }
  }

  private static let session: URLSession = {
    let c = URLSessionConfiguration.ephemeral
    c.timeoutIntervalForRequest = 2.5
    c.timeoutIntervalForResource = 4
    c.waitsForConnectivity = false
    c.httpMaximumConnectionsPerHost = 2
    return URLSession(configuration: c)
  }()

  /// Does Family TV answer here? Its library is a small JSON object with "shelves".
  static func answers(_ base: URL) async -> Bool {
    var req = URLRequest(url: base.appendingPathComponent("api/library"))
    req.setValue("application/json", forHTTPHeaderField: "Accept")
    guard let (data, resp) = try? await session.data(for: req),
          (resp as? HTTPURLResponse)?.statusCode == 200,
          let text = String(data: data.prefix(4096), encoding: .utf8) else { return false }
    return text.trimmingCharacters(in: .whitespaces).hasPrefix("{") && text.contains("\"shelves\"")
  }

  static func base(_ host: String) -> URL? { URL(string: "http://\(host):\(port)") }

  /// The address that worked last, then home.local, then the whole home network at once.
  static func find() async -> URL? {
    if let s = saved, await answers(s) { return s }
    if let h = base("home.local"), await answers(h) { return h }
    return await scan()
  }

  /// Every address on the Wi-Fi's /24, a few dozen at a time; the first that answers wins.
  static func scan() async -> URL? {
    guard let prefix = wifiPrefix() else { return nil }
    let all = (1...254).compactMap { base("\(prefix).\($0)") }
    return await withTaskGroup(of: URL?.self) { group in
      var next = 0
      func add() { if next < all.count { let u = all[next]; next += 1; group.addTask { await answers(u) ? u : nil } } }
      for _ in 0..<48 { add() }
      while let result = await group.next() {
        if let found = result { group.cancelAll(); return found }
        add()
      }
      return nil
    }
  }

  /// "10.0.0" from this device's Wi-Fi address (en0), if it has a private one.
  static func wifiPrefix() -> String? {
    var list: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&list) == 0, let first = list else { return nil }
    defer { freeifaddrs(list) }
    for p in sequence(first: first, next: { $0.pointee.ifa_next }) {
      let a = p.pointee
      guard String(cString: a.ifa_name) == "en0", let sa = a.ifa_addr, sa.pointee.sa_family == UInt8(AF_INET) else { continue }
      var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
      guard getnameinfo(sa, socklen_t(sa.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 else { continue }
      let ip = String(cString: host)
      if ip.hasPrefix("10.") || ip.hasPrefix("192.168.") || ip.range(of: #"^172\.(1[6-9]|2\d|3[01])\."#, options: .regularExpression) != nil {
        return ip.split(separator: ".").prefix(3).joined(separator: ".")
      }
    }
    return nil
  }
}

// MARK: - The screen

struct RootView: View {
  enum Phase: Equatable { case finding, failed(String), loading, ready }

  @State private var base: URL?
  @State private var phase: Phase = .finding
  @State private var typing = false
  @State private var typed = ""
  @State private var generation = 0          // bumped to make the web view load again

  var body: some View {
    ZStack {
      Color.black.ignoresSafeArea()
      if let base {
        FamilyWebView(base: base, generation: generation,
                      onLoaded: { phase = .ready },
                      onLost: { Task { await find() } })
          .ignoresSafeArea()
      }
      if phase != .ready { cover }
    }
    .task { await find() }
  }

  private var cover: some View {
    VStack(spacing: 18) {
      Image(systemName: "play.tv.fill").font(.system(size: 56)).foregroundStyle(.white, Color.accentColor)
      Text("Family TV").font(.largeTitle.bold()).foregroundStyle(.white)
      switch phase {
      case .finding: ProgressView("Looking for Family TV on the home Wi-Fi…").tint(.white).foregroundStyle(.secondary)
      case .loading: ProgressView("Opening Family TV…").tint(.white).foregroundStyle(.secondary)
      case .failed(let why):
        Text(why).multilineTextAlignment(.center).foregroundStyle(.secondary).padding(.horizontal, 24)
        HStack(spacing: 12) {
          Button("Try again") { Task { await find() } }.buttonStyle(.borderedProminent)
          Button("Type the Mac's address") { typing = true; typed = base?.host ?? "" }.buttonStyle(.bordered)
        }
        if typing {
          TextField("for example 10.0.0.90", text: $typed)
            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
            .textFieldStyle(.roundedBorder).frame(maxWidth: 320)
            .onSubmit { Task { await tryTyped() } }
        }
      case .ready: EmptyView()
      }
    }
    .padding(32)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Color(white: 0.06).ignoresSafeArea())
    .environment(\.colorScheme, .dark)       // the page follows the device; this screen is always dark
  }

  @MainActor private func find() async {
    guard phase != .finding || base == nil else { return }
    phase = .finding
    if let found = await Finder.find() { open(found) }
    else {
      phase = .failed(Finder.wifiPrefix() == nil
        ? "This device isn't on the home Wi-Fi.\nConnect to it, then try again."
        : "Family TV isn't answering.\nCheck that the Mac is awake and this device is on the home Wi-Fi.")
    }
  }

  @MainActor private func tryTyped() async {
    var t = typed.trimmingCharacters(in: .whitespaces)
    if t.hasPrefix("http://") { t.removeFirst(7) }
    while t.hasSuffix("/") { t.removeLast() }
    guard !t.isEmpty, let url = URL(string: "http://" + (t.contains(":") ? t : "\(t):\(Finder.port)")) else { return }
    phase = .loading
    if await Finder.answers(url) { typing = false; open(url) }
    else { phase = .failed("Nothing answered at \(url.absoluteString).") }
  }

  @MainActor private func open(_ found: URL) {
    Finder.saved = found
    phase = .loading
    if base == found { generation += 1 } else { base = found }
  }
}

// MARK: - The page

struct FamilyWebView: UIViewRepresentable {
  let base: URL
  let generation: Int
  let onLoaded: () -> Void
  let onLost: () -> Void

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.allowsInlineMediaPlayback = true
    config.mediaTypesRequiringUserActionForPlayback = []
    config.allowsAirPlayForMediaPlayback = true
    config.preferences.isElementFullscreenEnabled = true      // the page's full-screen button
    config.applicationNameForUserAgent = "Mobile/15E148 FamilyTV-iOS/1.0"
    let web = WKWebView(frame: .zero, configuration: config)
    web.navigationDelegate = context.coordinator
    web.uiDelegate = context.coordinator
    web.allowsBackForwardNavigationGestures = true             // swipe from the edge = Back, as in Safari
    web.isOpaque = false
    web.backgroundColor = .black
    web.scrollView.contentInsetAdjustmentBehavior = .never     // the page keeps itself clear of the notch and bars
    #if DEBUG
    if #available(iOS 16.4, *) { web.isInspectable = true }    // Safari → Develop on the Mac, test builds only
    #endif
    let refresh = UIRefreshControl()
    refresh.addTarget(context.coordinator, action: #selector(Coordinator.pulled(_:)), for: .valueChanged)
    web.scrollView.refreshControl = refresh
    context.coordinator.loaded = (base, generation)
    web.load(URLRequest(url: base))
    return web
  }

  func updateUIView(_ web: WKWebView, context: Context) {
    context.coordinator.parent = self
    if context.coordinator.loaded.0 != base || context.coordinator.loaded.1 != generation {
      context.coordinator.loaded = (base, generation)
      web.load(URLRequest(url: base))
    }
  }

  final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
    var parent: FamilyWebView
    var loaded: (URL?, Int) = (nil, -1)
    init(_ parent: FamilyWebView) { self.parent = parent }

    @objc func pulled(_ sender: UIRefreshControl) {
      (sender.superview?.superview as? WKWebView)?.reload()
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { sender.endRefreshing() }
    }

    // Stay inside Family TV: the page never leads anywhere else, and a stray link must not either.
    // Frames inside the page (YouTube's player) may go where they need to.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
      let mainFrame = action.targetFrame?.isMainFrame ?? true
      guard mainFrame, let url = action.request.url else { return decisionHandler(.allow) }
      let ours = url.scheme == parent.base.scheme && url.host == parent.base.host && url.port == parent.base.port
      decisionHandler(ours || url.absoluteString == "about:blank" ? .allow : .cancel)
    }

    // A link asking for a new window opens nowhere.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { nil }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { parent.onLoaded() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { lost(error) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { lost(error) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    private func lost(_ error: Error) {
      if (error as NSError).code == NSURLErrorCancelled { return }   // a navigation we stopped ourselves
      parent.onLost()                                                // the Mac may have a new address
    }
  }
}
