import UIKit
import WebKit
import Capacitor
import ContactsUI
import StoreKit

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
        // "From contacts" on the student forms (src/lib/contactPicker.ts).
        bridge?.registerPluginInstance(ContactPickerPlugin())
        // Screen stays on during video calls (src/lib/screenAwake.ts).
        bridge?.registerPluginInstance(ScreenAwakePlugin())
        // Apple's rating pop-up after a good moment (src/lib/reviewPrompt.ts).
        bridge?.registerPluginInstance(ReviewPromptPlugin())
        guard let webView = webView else { return }
        let delegate = PopupUIDelegate(original: webView.uiDelegate, presenter: self)
        popupDelegate = delegate // WKWebView holds its uiDelegate weakly
        webView.uiDelegate = delegate
        // Swipe from the left edge to go back, as in any iOS app (the web
        // app's history: every page change is a history entry).
        webView.allowsBackForwardNavigationGestures = true
        popupLog("Billio view controller ready")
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


/// "From contacts" on the student forms: Apple's contact picker. The coach
/// picks one contact and only that contact's name, phone numbers and emails
/// come back. The picker runs outside the app, so iOS asks for no Contacts
/// permission (no NSContactsUsageDescription needed).
/// JS: registerPlugin("ContactPicker").pick() → { cancelled } or
/// { cancelled: false, name, phones: [{ label, number }], emails: [{ label, address }] }.
@objc(ContactPickerPlugin)
public class ContactPickerPlugin: CAPPlugin, CAPBridgedPlugin, CNContactPickerDelegate {
    public let identifier = "ContactPickerPlugin"
    public let jsName = "ContactPicker"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "pick", returnType: CAPPluginReturnPromise)
    ]
    private var pendingCall: CAPPluginCall?

    @objc func pick(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let presenter = self.bridge?.viewController else {
                call.reject("The contact picker isn't available right now.")
                return
            }
            // A picker already open: finish the old request first.
            self.pendingCall?.resolve(["cancelled": true])
            self.pendingCall = call
            let picker = CNContactPickerViewController()
            picker.delegate = self
            picker.displayedPropertyKeys = [CNContactPhoneNumbersKey, CNContactEmailAddressesKey]
            presenter.present(picker, animated: true)
        }
    }

    public func contactPicker(_ picker: CNContactPickerViewController, didSelect contact: CNContact) {
        let name = [contact.givenName, contact.familyName]
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        let phones = contact.phoneNumbers.map { labeled -> [String: String] in
            ["label": Self.label(labeled.label), "number": labeled.value.stringValue]
        }
        let emails = contact.emailAddresses.map { labeled -> [String: String] in
            ["label": Self.label(labeled.label), "address": String(labeled.value)]
        }
        pendingCall?.resolve([
            "cancelled": false,
            "name": name.isEmpty ? contact.organizationName : name,
            "phones": phones,
            "emails": emails,
        ])
        pendingCall = nil
    }

    public func contactPickerDidCancel(_ picker: CNContactPickerViewController) {
        pendingCall?.resolve(["cancelled": true])
        pendingCall = nil
    }

    private static func label(_ raw: String?) -> String {
        guard let raw = raw, !raw.isEmpty else { return "" }
        return CNLabeledValue<NSString>.localizedString(forLabel: raw)
    }
}


/// Keeps the screen on during video calls, so the phone doesn't dim and lock
/// mid-lesson. iOS turns the idle timer back on by itself when the app is
/// closed; the call screen also turns it off when the call ends.
/// JS: registerPlugin("ScreenAwake").set({ on: true | false }).
@objc(ScreenAwakePlugin)
public class ScreenAwakePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ScreenAwakePlugin"
    public let jsName = "ScreenAwake"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise)
    ]

    @objc func set(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? false
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = on
            call.resolve()
        }
    }
}

/// Apple's own "Enjoying Billio?" rating pop-up. iOS decides whether it
/// actually appears (at most 3 times a year per person, never in TestFlight).
/// JS: registerPlugin("ReviewPrompt").request().
@objc(ReviewPromptPlugin)
public class ReviewPromptPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ReviewPromptPlugin"
    public let jsName = "ReviewPrompt"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise)
    ]

    @objc func request(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let scene = self.bridge?.viewController?.view.window?.windowScene
                ?? UIApplication.shared.connectedScenes
                    .compactMap { $0 as? UIWindowScene }
                    .first { $0.activationState == .foregroundActive }
            guard let scene = scene else {
                call.resolve()
                return
            }
            if #available(iOS 16.0, *) {
                AppStore.requestReview(in: scene)
            } else {
                SKStoreReviewController.requestReview(in: scene)
            }
            call.resolve()
        }
    }
}
