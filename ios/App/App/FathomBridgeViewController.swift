import UIKit
import Capacitor

/// Registers the app's own native plugins (Game Center + iCloud save, local reminders) with Capacitor.
class FathomBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(FathomGameServicesPlugin())
        bridge?.registerPluginInstance(FathomNotifyPlugin())
    }
}
