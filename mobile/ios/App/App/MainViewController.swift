import Capacitor
import UIKit
import WebKit

/// Fishtape's bridge view controller. It registers the plugins that live in this app target
/// (Capacitor's way for local plugins; npm plugins such as Filesystem and Share register themselves),
/// and gives the web view the app's background colour so there is no white flash at launch.
/// SceneDelegate and Main.storyboard both use this class.
class MainViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(FishtapeMeasurePlugin())
        bridge?.registerPluginInstance(FishtapeKeychainPlugin())
        bridge?.registerPluginInstance(FishtapePrintPlugin())
        bridge?.registerPluginInstance(FishtapeGeofencePlugin())
        bridge?.registerPluginInstance(FishtapeSpeechPlugin())
        bridge?.registerPluginInstance(FishtapePencilPlugin())
        bridge?.registerPluginInstance(FishtapeIncomingFilesPlugin())
        bridge?.registerPluginInstance(FishtapeLabelReaderPlugin())

        // --bg in electrical-app/css/tokens.css (light #f1efea, dark #16171a)
        let background = UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(red: 0x16 / 255.0, green: 0x17 / 255.0, blue: 0x1A / 255.0, alpha: 1)
                : UIColor(red: 0xF1 / 255.0, green: 0xEF / 255.0, blue: 0xEA / 255.0, alpha: 1)
        }
        webView?.isOpaque = false
        webView?.backgroundColor = background
        webView?.scrollView.backgroundColor = background

        // Swipe in from the left edge to go back a screen, from the right edge to go forward, like
        // Safari. The app's routes are history entries (#/jobs/…), so WebKit's own gesture works.
        // The page turns it off while a drawing surface is showing (electrical-app/js/lib/swipe-back.js
        // posts true/false to "ftSwipeBack") so a Pencil stroke at the edge stays a stroke.
        webView?.allowsBackForwardNavigationGestures = true
        webView?.configuration.userContentController.add(SwipeBackHandler(self), name: "ftSwipeBack")
    }

    fileprivate func setSwipeBack(_ on: Bool) {
        webView?.allowsBackForwardNavigationGestures = on
    }
}

/// The content controller keeps its handlers alive, so this holds the view controller weakly.
private final class SwipeBackHandler: NSObject, WKScriptMessageHandler {
    private weak var owner: MainViewController?
    init(_ owner: MainViewController) { self.owner = owner }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let on = message.body as? Bool else { return }
        owner?.setSwipeBack(on)
    }
}
