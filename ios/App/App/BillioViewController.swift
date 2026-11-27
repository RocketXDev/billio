import UIKit
import WebKit
import Capacitor

/// Pop-up diagnostics, printed only in development builds (visible with
/// `xcrun devicectl device process launch --console`).
func popupLog(_ message: @autoclosure () -> String) {
    #if DEBUG
    print("[popup] " + message())
    #endif
}

/// Billio's main screen: Capacitor's view controller, plus real pop-up windows
/// for Stripe. Created as the window's root in SceneDelegate.swift.
///
/// Capacitor sends every `window.open` to Safari and gives the page nothing
/// back. Stripe's Connect screens (account setup, verification) open a sign-in
/// pop-up and wait for it to report back through `window.opener`, so in
/// Safari they load forever. Pop-ups opened by Stripe now open in a sheet
/// inside the app, linked to the page that opened them. Everything else
/// still goes to Safari exactly as before.
class BillioViewController: CAPBridgeViewController {
    private var popupDelegate: PopupUIDelegate?

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        guard let webView = webView else { return }
        let delegate = PopupUIDelegate(original: webView.uiDelegate, presenter: self)
        popupDelegate = delegate // WKWebView holds its uiDelegate weakly
        webView.uiDelegate = delegate
        // Swipe from the left edge to go back, as in any iOS app (the web
        // app's history: every page change is a history entry).
        webView.allowsBackForwardNavigationGestures = true
        // The screen ends where the keyboard starts (see keyboardWillChange).
        NotificationCenter.default.addObserver(
            self, selector: #selector(keyboardWillChange(_:)),
            name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        NotificationCenter.default.addObserver(
            self, selector: #selector(keyboardWillChange(_:)),
            name: UIResponder.keyboardWillHideNotification, object: nil)
        popupLog("Billio view controller ready")
    }

    /// Shrinks the app's screen to end at the top of the keyboard the moment
    /// the keyboard starts moving, and gives the space back when it goes.
    /// (The keyboard plugin's own resizing waited until the keyboard had
    /// finished sliding up, so popups first sat behind it and then jumped.
    /// It's switched off in capacitor.config.ts.) The window behind is white
    /// (SceneDelegate.swift), so the keyboard slides up over white.
    @objc private func keyboardWillChange(_ note: Notification) {
        guard let webView = webView, let window = view.window else { return }
        var covered: CGFloat = 0
        if note.name != UIResponder.keyboardWillHideNotification,
           let end = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue {
            let keyboard = window.convert(end, from: window.screen.coordinateSpace)
            covered = max(0, window.bounds.maxY - keyboard.minY)
        }
        let frame = CGRect(x: 0, y: 0, width: window.bounds.width, height: window.bounds.height - covered)
        if webView.frame != frame { webView.frame = frame }
    }
}

/// Wraps Capacitor's WKUIDelegate: handles pop-ups itself and forwards every
/// other call (alerts, confirms, prompts, permission requests) unchanged.
final class PopupUIDelegate: NSObject, WKUIDelegate {
    private let original: WKUIDelegate?
    private weak var presenter: UIViewController?
    private var popups: [WKWebView: UIViewController] = [:]
    private let popupLogger = PopupNavigationLogger()

    init(original: WKUIDelegate?, presenter: UIViewController) {
        self.original = original
        self.presenter = presenter
    }

    override func responds(to aSelector: Selector!) -> Bool {
        super.responds(to: aSelector) || (original?.responds(to: aSelector) ?? false)
    }

    override func forwardingTarget(for aSelector: Selector!) -> Any? {
        if original?.responds(to: aSelector) == true { return original }
        return super.forwardingTarget(for: aSelector)
    }

    func webView(_ webView: WKWebView,
                 createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        popupLog("window.open \(navigationAction.request.url?.absoluteString ?? "(no url)") from \(navigationAction.sourceFrame.securityOrigin.host) type \(navigationAction.navigationType.rawValue)")
        guard isFromStripe(navigationAction), let presenter = presenter else {
            // Not Stripe: Capacitor's behaviour (open in Safari).
            return original?.webView?(webView, createWebViewWith: configuration,
                                      for: navigationAction, windowFeatures: windowFeatures)
        }

        // WebKit loads the request into the web view returned here; using the
        // given configuration keeps window.opener working between the two.
        let popup = WKWebView(frame: .zero, configuration: configuration)
        popup.uiDelegate = self
        popup.navigationDelegate = popupLogger
        #if DEBUG
        if #available(iOS 16.4, *) { popup.isInspectable = true }
        #endif
        popupLog("open \(navigationAction.request.url?.absoluteString ?? "(no url)") from \(navigationAction.sourceFrame.securityOrigin.host)")
        let controller = PopupViewController(webView: popup) { [weak self, weak popup] in
            if let popup = popup { self?.popups[popup] = nil }
        }
        popups[popup] = controller
        let sheet = UINavigationController(rootViewController: controller)
        (presenter.presentedViewController ?? presenter).present(sheet, animated: true)
        return popup
    }

    // The pop-up called window.close() (Stripe does once sign-in finishes).
    func webViewDidClose(_ webView: WKWebView) {
        guard let controller = popups.removeValue(forKey: webView) else { return }
        controller.dismiss(animated: true)
    }

    private func isFromStripe(_ action: WKNavigationAction) -> Bool {
        let hosts = [action.sourceFrame.securityOrigin.host, action.request.url?.host ?? ""]
        return hosts.contains { $0 == "stripe.com" || $0.hasSuffix(".stripe.com") }
    }
}

/// Full-screen sheet showing one pop-up window, with a Close button.
final class PopupViewController: UIViewController {
    private let webView: WKWebView
    private let onClose: () -> Void
    private var titleObservation: NSKeyValueObservation?

    init(webView: WKWebView, onClose: @escaping () -> Void) {
        self.webView = webView
        self.onClose = onClose
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func loadView() {
        view = webView
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            barButtonSystemItem: .close, target: self, action: #selector(closeTapped))
        titleObservation = webView.observe(\.title, options: [.initial, .new]) { [weak self] webView, _ in
            self?.title = webView.title?.isEmpty == false ? webView.title : "Stripe"
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isBeingDismissed || navigationController?.isBeingDismissed == true { onClose() }
    }

    @objc private func closeTapped() {
        dismiss(animated: true)
    }
}

/// Logs what a pop-up loads (shown in the device console while debugging).
final class PopupNavigationLogger: NSObject, WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        popupLog("navigate \(navigationAction.request.url?.absoluteString ?? "")")
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        popupLog("loaded \(webView.url?.absoluteString ?? "")")
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        popupLog("failed \(error.localizedDescription)")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        popupLog("failed to start \(error.localizedDescription)")
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        popupLog("web content process ended")
    }
}
