import Foundation
import Observation
@preconcurrency import UserNotifications

/// One reconciliation at a time. If the active library changes while a request
/// is being added, finish that call before reconciling against the latest plan.
@MainActor @Observable
final class StockAlerts {
    private(set) var denied = false
    private(set) var omitted = 0
    private(set) var scheduled = 0
    private(set) var failure: String?
    @ObservationIgnored private var revision = 0
    @ObservationIgnored private var nextPlan: ReminderPlan?
    @ObservationIgnored private var worker: Task<Void, Never>?
    @ObservationIgnored private let center = UNUserNotificationCenter.current()

    func requestPermission() async throws -> Bool {
        let granted = try await center.requestAuthorization(options: [.alert, .sound])
        denied = !granted
        return granted
    }

    func reconcile(_ tracker: Tracker?, clearDelivered: Bool = false) {
        revision += 1
        failure = nil
        if let tracker, tracker.active, tracker.journal.reminders.enabled {
            nextPlan = ReminderPlan(library: tracker.library, settings: tracker.journal.reminders, now: .now)
        } else {
            nextPlan = nil
        }
        if clearDelivered {
            center.removeAllDeliveredNotifications()
            center.removeAllPendingNotificationRequests()
        }
        omitted = nextPlan?.omitted ?? 0
        scheduled = 0
        guard worker == nil else { return }
        worker = Task {
            var running: Int
            repeat {
                running = revision
                await apply(nextPlan, revision: running)
            } while running != revision
            worker = nil
        }
    }

    private func apply(_ plan: ReminderPlan?, revision running: Int) async {
        guard let plan else {
            center.removeAllPendingNotificationRequests()
            return
        }
        let settings = await center.notificationSettings()
        guard running == revision else { return }
        denied = settings.authorizationStatus == .denied
        guard [.authorized, .provisional, .ephemeral].contains(settings.authorizationStatus) else {
            center.removeAllPendingNotificationRequests()
            failure = "Allow notifications in iPhone Settings to receive reminders."
            return
        }
        let existing = await center.pendingNotificationRequests()
        guard running == revision else { return }
        let requested = Set(plan.requests.map(\.id))
        let remove = existing.map(\.identifier).filter { !requested.contains($0) }
        if !remove.isEmpty { center.removePendingNotificationRequests(withIdentifiers: remove) }
        var count = 0
        for request in plan.requests {
            guard running == revision else { return }
            let content = UNMutableNotificationContent()
            content.title = "Prescription reminder"
            content.body = request.body
            content.sound = .default
            var components = Day.calendar().dateComponents([.year, .month, .day, .hour, .minute], from: request.time)
            components.calendar = Calendar(identifier: .gregorian)
            let trigger = UNCalendarNotificationTrigger(dateMatching: components, repeats: false)
            // Reuse identifiers to replace changed times without first deleting
            // every existing alert if iOS suspends us partway through.
            if existing.contains(where: { old in
                old.identifier == request.id && old.content.body == content.body &&
                    (old.trigger as? UNCalendarNotificationTrigger)?.nextTriggerDate() == request.time
            }) {
                count += 1
                continue
            }
            do {
                try await center.add(UNNotificationRequest(identifier: request.id, content: content, trigger: trigger))
                count += 1
            } catch {
                if running == revision { failure = "Some reminders could not be scheduled. Try again." }
            }
        }
        if running == revision { scheduled = count }
    }
}
