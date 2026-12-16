// Optional macOS browser smoke test, using the system WebKit engine.
// Nonpersistent browser storage; no Safari profile, automation preference, or CORS override.
// swiftc -module-cache-path /tmp/mybus-swift-cache scripts/browser_probe.swift -o /tmp/mybus-webkit-probe
// /tmp/mybus-webkit-probe evidence/2026-12-15-browser-localhost.json
import Cocoa
import WebKit

final class Probe: NSObject, WKNavigationDelegate {
    let webView: WKWebView
    let output: URL
    var started = false

    init(output: URL) {
        self.output = output
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        if CommandLine.arguments.contains("--ui-only") {
            let guardScript = """
            window.__blockedExternalFetches = 0;
            const originalFetch = window.fetch.bind(window);
            window.fetch = (...args) => {
              const target = new URL(args[0] instanceof Request ? args[0].url : args[0], location.href);
              if (target.origin !== location.origin) {
                window.__blockedExternalFetches++;
                return Promise.reject(new TypeError('Offline UI test: external requests disabled'));
              }
              return originalFetch(...args);
            };
            """
            configuration.userContentController.addUserScript(WKUserScript(source: guardScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        let desktop = CommandLine.arguments.contains("--desktop")
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: desktop ? 1100 : 390, height: desktop ? 1100 : 1000), configuration: configuration)
        super.init()
        webView.navigationDelegate = self
    }

    func run() {
        let argument = CommandLine.arguments.first(where: { $0.hasPrefix("--url=") })
        let url = URL(string: argument.map { String($0.dropFirst(6)) } ?? "http://127.0.0.1:8000/")!
        let local = url.scheme == "http" && ["127.0.0.1", "localhost"].contains(url.host ?? "")
        let deployed = url.scheme == "https" && url.host == "andydaodao.github.io" && ["/mybus", "/mybus/"].contains(url.path)
        guard local || deployed else { exit(2) }
        webView.load(URLRequest(url: url))
        DispatchQueue.main.asyncAfter(deadline: .now() + 110) {
            fputs("Browser probe timed out; no PASS recorded.\n", stderr)
            exit(2)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !started else { return }
        started = true
        startWhenReady()
    }

    func startWhenReady() {
        webView.evaluateJavaScript("window.probeReady === true") { value, error in
            if error == nil && (value as? Bool) == true {
                if CommandLine.arguments.contains("--ui-only") {
                    self.inspectAndSave(Data("{\"testScope\":\"ui_only; no API requests\"}".utf8))
                } else { self.startRequests() }
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { self.startWhenReady() }
            }
        }
    }

    func startRequests() {
        webView.evaluateJavaScript("document.querySelector(document.querySelector('#query-consent')?.hidden === false ? '#allow-query' : '#test-chelaile').click(); null") { _, error in
            if let error = error {
                fputs("Could not start browser probe: \(error.localizedDescription)\n", stderr)
                exit(2)
            }
            self.poll()
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        fputs("Page navigation failed: \(error.localizedDescription)\n", stderr)
        exit(2)
    }

    func poll() {
        webView.evaluateJavaScript("window.probeResult ? JSON.stringify(window.probeResult) : null") { value, error in
            if let error = error {
                fputs("Browser evaluation failed: \(error.localizedDescription)\n", stderr)
                exit(2)
            }
            if let json = value as? String, let data = json.data(using: .utf8) {
                self.inspectAndSave(data)
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.poll() }
            }
        }
    }

    func inspectAndSave(_ data: Data) {
        let inspection = """
        JSON.stringify({
          title: document.title,
          diagnosticsCollapsed: !document.querySelector('.diagnostics').open,
          diagnosticVisible: !!document.querySelector('#result').getClientRects().length,
          viewportWidth: innerWidth,
          documentWidth: document.documentElement.scrollWidth,
          autoQueryStarted: window.probeAutoStarted === true,
          configurationSource: window.configSource ?? null,
          blockedExternalFetches: window.__blockedExternalFetches ?? null,
          consentVisible: !!document.querySelector('#query-consent') && !document.querySelector('#query-consent').hidden,
          cards: [...document.querySelectorAll('.bus-card')].map(card => ({
            tripId: card.dataset.trip,
            left: card.getBoundingClientRect().left,
            top: card.getBoundingClientRect().top,
            direction: Number(card.dataset.direction), state: card.dataset.state,
            destination: card.querySelector('.destination').textContent,
            value: card.querySelector('.eta-value').textContent,
            unit: card.querySelector('.eta-unit').textContent,
            label: card.querySelector('.data-label').textContent,
            next: card.querySelector('.next-arrival').textContent,
            queriedAt: card.querySelector('.queried-at').textContent
          }))
        })
        """
        webView.evaluateJavaScript(inspection) { value, error in
            if let error = error {
                fputs("UI inspection failed: \(error.localizedDescription)\n", stderr)
                exit(2)
            }
            do {
                var object = try JSONSerialization.jsonObject(with: data) as! [String: Any]
                if let json = value as? String, let inspectionData = json.data(using: .utf8) {
                    object["ui"] = try JSONSerialization.jsonObject(with: inspectionData)
                }
                self.save(object)
            } catch {
                fputs("UI inspection data failed: \(error.localizedDescription)\n", stderr)
                exit(2)
            }
        }
    }

    func save(_ object: [String: Any]) {
                do {
                    let pretty = try JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
                    try FileManager.default.createDirectory(at: self.output.deletingLastPathComponent(), withIntermediateDirectories: true)
                    try pretty.write(to: self.output, options: .atomic)
                    print(String(data: pretty, encoding: .utf8)!)
                    let ui = object["ui"] as? [String: Any]
                    let cards = ui?["cards"] as? [[String: Any]]
                    let uiPass = cards?.count == 2 && ui?["diagnosticsCollapsed"] as? Bool == true && ui?["diagnosticVisible"] as? Bool == false && ui?["documentWidth"] as? Int == ui?["viewportWidth"] as? Int
                    let code: Int32 = CommandLine.arguments.contains("--ui-only") ? (uiPass ? 0 : 2) : (object["browserCors"] as? String == "PASS" ? 0 : 2)
                    if let imagePath = CommandLine.arguments.dropFirst(2).first(where: { $0.hasSuffix(".png") }) {
                        let configuration = WKSnapshotConfiguration()
                        configuration.afterScreenUpdates = false
                        webView.takeSnapshot(with: configuration) { snapshot, error in
                            if let snapshot = snapshot, let tiff = snapshot.tiffRepresentation,
                               let bitmap = NSBitmapImageRep(data: tiff), let png = bitmap.representation(using: .png, properties: [:]) {
                                try? png.write(to: URL(fileURLWithPath: imagePath))
                            } else {
                                fputs("Snapshot unavailable: \(error?.localizedDescription ?? "unknown")\n", stderr)
                            }
                            exit(code)
                        }
                    } else { exit(code) }
                } catch {
                    fputs("Could not save browser evidence: \(error.localizedDescription)\n", stderr)
                    exit(2)
                }
    }
}

let application = NSApplication.shared
application.setActivationPolicy(.prohibited)
let output = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "evidence/private/browser.json"
let probe = Probe(output: URL(fileURLWithPath: output))
probe.run()
application.run()
