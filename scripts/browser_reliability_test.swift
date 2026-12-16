// Offline browser regression for retry controls. All cross-origin requests are
// intercepted; fixtures contain failures/empty lists only, never fabricated ETA.
import Cocoa
import WebKit

final class ReliabilityTest: NSObject, WKNavigationDelegate {
    let view: WKWebView
    let mode: String
    let output: URL
    var firstCount: Int?

    init(mode: String, output: URL, config: String) {
        self.mode = mode
        self.output = output
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let script = """
        const testConfig = \(config);
        const testMode = '\(mode)';
        // An older verified mapping must not force metadata calls before ETA.
        testConfig.trips.forEach(t => t.resolved.resolvedAt = new Date(Date.now()-2*86400000).toISOString());
        window.__blockedRequests = 0;
        localStorage.setItem('mybus.provider-consent.v1', 'ts-api.tundrey.com');
        const originalFetch = fetch.bind(window);
        window.fetch = (input, options) => {
          const url = new URL(input instanceof Request ? input.url : input, location.href);
          if (url.pathname.endsWith('/__local_config')) return Promise.resolve(new Response(JSON.stringify(testConfig), {headers:{'Content-Type':'application/json'}}));
          if (url.origin === location.origin) return originalFetch(input, options);
          window.__blockedRequests++;
          if (testMode === 'limited') return Promise.resolve(new Response('{}', {status:429,headers:{'Content-Type':'application/json','Retry-After':'120'}}));
          if (testMode === 'error') return Promise.reject(new TypeError('Offline injected connection failure'));
          const trip = testConfig.trips.find(t => String(t.resolved.targetOrder) === url.searchParams.get('target_order'));
          if (!trip) return Promise.reject(new Error('Unexpected test query'));
          const r = trip.resolved;
          const body = url.pathname.endsWith('/buses') ? {targetOrder:r.targetOrder,buses:[]} : {line:{lineId:r.lineId,direction:r.direction,endSn:r.sourceDestination},targetOrder:r.targetOrder,realData:true,buses:[]};
          return Promise.resolve(new Response(JSON.stringify(body),{headers:{'Content-Type':'application/json'}}));
        };
        """
        configuration.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        view = WKWebView(frame: NSRect(x: 0, y: 0, width: 390, height: 1000), configuration: configuration)
        super.init()
        view.navigationDelegate = self
    }

    func run() {
        view.load(URLRequest(url: URL(string: "http://127.0.0.1:8000/")!))
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) {
            fputs("Offline browser regression timed out\n", stderr); exit(2)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { poll() }

    func poll() {
        let js = """
        JSON.stringify({completed:!!window.probeResult,blocked:window.__blockedRequests,
          disabled:document.querySelector('#test-chelaile').disabled,
          label:document.querySelector('#button-label').textContent,
          states:window.probeResult?.directions.map(d=>d.state),
          currentRequests:window.probeResult?.requests.length})
        """
        view.evaluateJavaScript(js) { value, error in
            guard error == nil, let value = value as? String, let data = value.data(using: .utf8),
                  var state = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                fputs("Could not inspect browser retry state\n", stderr); exit(2)
            }
            let count = state["blocked"] as? Int ?? 0
            if state["completed"] as? Bool != true || (self.firstCount != nil && count <= self.firstCount!) {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { self.poll() }; return
            }
            let disabled = state["disabled"] as? Bool ?? true
            if self.mode == "limited" {
                guard disabled, (state["label"] as? String)?.contains("限流") == true, count == 2 else {
                    fputs("429 policy failed\n", stderr); exit(2)
                }
            } else {
                guard !disabled else { fputs("Failure/empty result incorrectly locked manual refresh\n", stderr); exit(2) }
                if self.firstCount == nil {
                    self.firstCount = count
                    self.view.evaluateJavaScript("document.querySelector('#test-chelaile').click(); null") { _, _ in self.poll() }
                    return
                }
                let expectedCount = self.mode == "error" ? 4 : 8
                guard count == expectedCount else { fputs("Manual retry did not send a new bounded query\n", stderr); exit(2) }
            }
            state["mode"] = self.mode
            state["testScope"] = "offline fault injection; no real bus API requests or ETA fixtures"
            state["passed"] = true
            let json = try! JSONSerialization.data(withJSONObject: state, options: [.prettyPrinted, .sortedKeys])
            try! FileManager.default.createDirectory(at: self.output.deletingLastPathComponent(), withIntermediateDirectories: true)
            try! json.write(to: self.output)
            print(String(data: json, encoding: .utf8)!)
            exit(0)
        }
    }
}

let args = CommandLine.arguments
guard args.count == 3, ["error", "empty", "limited"].contains(args[1]) else { exit(2) }
let config = try String(contentsOfFile: "public/config.default.json", encoding: .utf8)
let application = NSApplication.shared
application.setActivationPolicy(.prohibited)
let test = ReliabilityTest(mode: args[1], output: URL(fileURLWithPath: args[2]), config: config)
test.run()
application.run()
