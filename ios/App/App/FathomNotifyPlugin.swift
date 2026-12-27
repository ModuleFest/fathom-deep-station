import Foundation
import UIKit
import Capacitor
import UserNotifications

/// Local reminders and the icon badge for Fathom (window.fathomNative.notify). No server and no push: the game works
/// out the list (notifPlan() in index.html) and hands it over when the app goes to the background.
/// The Android twin is FathomNotifyPlugin.java. Reminder ids must be 1...maxId.
@objc(FathomNotifyPlugin)
public class FathomNotifyPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "FathomNotifyPlugin"
    public let jsName = "FathomNotify"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "state", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "schedule", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise)
    ]

    private static let maxId = 20
    private static let prefix = "fathom-notify-"
    private let allIds = (1...FathomNotifyPlugin.maxId).map { FathomNotifyPlugin.prefix + String($0) }
    private let center = UNUserNotificationCenter.current()
    /// Goes up on every schedule() and clear(), so a slow schedule() can't add reminders after a newer clear().
    /// Only touched on the main queue.
    private var generation = 0

    @objc func state(_ call: CAPPluginCall) { answer(call) }

    @objc func request(_ call: CAPPluginCall) {
        center.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in self.answer(call) }
    }

    private func answer(_ call: CAPPluginCall) {
        center.getNotificationSettings { settings in
            let state: String
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral: state = "granted"
            case .denied: state = "denied"
            default: state = "prompt"
            }
            call.resolve(["state": state])
        }
    }

    /// Replaces everything still waiting. Badge numbers carry on from the reminders already showing.
    @objc func schedule(_ call: CAPPluginCall) {
        let items = (call.getArray("items") ?? []).compactMap { $0 as? [String: Any] }
        DispatchQueue.main.async {
            self.generation += 1
            let mine = self.generation
            self.center.removePendingNotificationRequests(withIdentifiers: self.allIds)
            self.center.getDeliveredNotifications { delivered in
                let shown = delivered.filter { $0.request.identifier.hasPrefix(Self.prefix) }.count
                DispatchQueue.main.async {
                    guard mine == self.generation else { call.resolve(["count": 0]); return }
                    call.resolve(["count": self.add(items, badgeFrom: shown)])
                }
            }
        }
    }

    private func add(_ items: [[String: Any]], badgeFrom shown: Int) -> Int {
        let now = Date().timeIntervalSince1970
        let list = items.compactMap { item -> (id: Int, wait: Double, title: String, body: String)? in
            guard let id = (item["id"] as? NSNumber)?.intValue, (1...Self.maxId).contains(id),
                  let at = (item["at"] as? NSNumber)?.doubleValue, at / 1000 > now + 1,
                  let body = item["body"] as? String, !body.isEmpty else { return nil }
            return (id, at / 1000 - now, item["title"] as? String ?? "Fathom", body)
        }.sorted { $0.wait < $1.wait }
        for (i, item) in list.enumerated() {
            let content = UNMutableNotificationContent()
            content.title = item.title
            content.body = item.body
            content.sound = .default
            content.badge = NSNumber(value: shown + i + 1)
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: item.wait, repeats: false)
            center.add(UNNotificationRequest(identifier: Self.prefix + String(item.id), content: content, trigger: trigger))
        }
        return list.count
    }

    @objc func clear(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.generation += 1
            self.center.removePendingNotificationRequests(withIdentifiers: self.allIds)
            self.center.removeDeliveredNotifications(withIdentifiers: self.allIds)
            self.center.setBadgeCount(0)
            call.resolve()
        }
    }

    @objc func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let url = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(url) }
            call.resolve()
        }
    }
}
