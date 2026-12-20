import SwiftUI
import LocalAuthentication
import Network
@preconcurrency import GoogleSignIn

@MainActor @Observable
final class AppSession {
    let accounts: AccountService?
    let alerts = StockAlerts()
    private let root: URL
    private let monitor = NWPathMonitor()
    private var connected = true
    private var started = false
    private var openingAccount = false
    private var requestedDevice: Bool
    private(set) var tracker: Tracker?
    private(set) var today = Day()
    private(set) var restoring = true
    private(set) var loadFailure: String?
    private(set) var lockEnabled: Bool
    private(set) var locked: Bool
    private(set) var authenticating = false
    var message: String?
    private let testing: Bool

    init() {
        #if DEBUG
        let isolated = ProcessInfo.processInfo.arguments.contains("-isolated-ui-tests")
        #else
        let isolated = false
        #endif
        testing = isolated
        root = isolated ? URL.temporaryDirectory.appendingPathComponent("PrescriptionUITests", isDirectory: true) :
            URL.applicationSupportDirectory.appendingPathComponent("Prescriptions", isDirectory: true)
        #if DEBUG
        if isolated && ProcessInfo.processInfo.arguments.contains("-reset-library") {
            try? FileManager.default.removeItem(at: root)
        }
        #endif
        accounts = isolated ? nil : AccountService()
        requestedDevice = isolated || UserDefaults.standard.bool(forKey: "useLocalLibrary")
        let lock = !isolated && UserDefaults.standard.bool(forKey: "protectPrescriptions")
        lockEnabled = lock
        locked = lock
    }

    func start() {
        guard !started else { return }
        started = true
        monitor.pathUpdateHandler = { [weak self] path in
            let online = path.status != .unsatisfied
            Task { @MainActor [weak self] in
                self?.connected = online
                self?.tracker?.setOnline(online)
            }
        }
        monitor.start(queue: DispatchQueue(label: "Prescriptions.Network"))
        if let accounts {
            accounts.didChange = { [weak self] uid in self?.restore(uid: uid) }
            accounts.observe()
        } else {
            restore(uid: nil)
        }
    }

    func restore(uid: String?) {
        guard UIApplication.shared.isProtectedDataAvailable else { return }
        restoring = false
        loadFailure = nil
        do {
            if let uid, let accounts {
                if case .account(_, let current)? = tracker?.workspace, current == uid { return }
                detach()
                requestedDevice = false
                rememberDeviceChoice()
                let remote = try accounts.tracker(for: uid, root: root)
                install(remote)
            } else if requestedDevice {
                if tracker?.workspace != .device {
                    detach()
                    try install(Tracker(root: root, workspace: .device))
                }
            } else {
                if tracker?.cloud == true && !openingAccount {
                    message = "Your session ended. Sign in to the same account to resume any unsent changes."
                }
                detach()
            }
        } catch { loadFailure = friendlyError(error) }
    }

    private func install(_ new: Tracker) {
        tracker = new
        new.setOnline(connected)
        new.start()
        refreshAlerts()
    }

    private func detach() {
        tracker?.stop()
        tracker = nil
        if !testing { alerts.reconcile(nil, clearDelivered: true) }
    }

    func protectedData(_ available: Bool) {
        tracker?.setUnlocked(available)
        if available {
            if tracker == nil { restore(uid: accounts?.details?.uid) }
            foreground()
        } else if lockEnabled { locked = true }
    }

    func foreground() {
        today = Day()
        if let tracker {
            if !tracker.failedFeeds.isEmpty || tracker.waiting { tracker.start() }
            refreshAlerts()
        }
    }

    func refreshAlerts() {
        if !testing { alerts.reconcile(tracker) }
    }

    func useDevice() {
        guard accounts?.details == nil else { return }
        requestedDevice = true
        rememberDeviceChoice()
        restore(uid: nil)
    }

    private func rememberDeviceChoice() {
        if !testing { UserDefaults.standard.set(requestedDevice, forKey: "useLocalLibrary") }
    }

    func showWelcome() {
        guard tracker?.cloud != true else { return }
        requestedDevice = false
        rememberDeviceChoice()
        detach()
    }

    func signOut() throws {
        guard let accounts, let tracker, tracker.cloud, !tracker.deletingAccount else { throw TrackerError.noAccount }
        guard tracker.pendingCount == 0, !tracker.transferring else {
            throw TrackerError("Sync or discard your pending changes before signing out.")
        }
        try accounts.signOut()
        do { try tracker.clearAccountCache() }
        catch { message = "You signed out. Some protected files could not be removed from this iPhone." }
        detach()
    }

    func deleteAccount(_ account: AccountService, tracker selected: Tracker) async throws {
        guard let tracker, tracker === selected, accounts === account else { throw TrackerError.noAccount }
        openingAccount = true
        defer { openingAccount = false }
        let skipped = try await account.delete(tracker: tracker)
        tracker.stop()
        if self.tracker === tracker { detach() }
        do {
            try tracker.vault.erase()
            message = skipped > 0 ?
                "Your account was deleted. \(skipped) unrecognised or inaccessible photo links could not be removed from storage." :
                "Your account and linked prescription data were deleted."
        } catch {
            message = "Your account was deleted. Some protected files could not be removed from this iPhone."
        }
    }

    func background() {
        if lockEnabled { locked = true }
    }

    func authenticate(enabling: Bool? = nil) async {
        guard !authenticating else { return }
        authenticating = true
        defer { authenticating = false }
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else {
            message = "Set an iPhone passcode to use app lock."
            return
        }
        do {
            let reason = enabling == nil ? "Unlock your prescriptions" : "Change prescription privacy settings"
            guard try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) else { return }
            if let enabling {
                lockEnabled = enabling
                if !testing { UserDefaults.standard.set(enabling, forKey: "protectPrescriptions") }
            }
            locked = false
        } catch {
            if let code = (error as? LAError)?.code, [.userCancel, .appCancel, .systemCancel].contains(code) { return }
            message = "Authentication failed. Try again using your iPhone passcode."
        }
    }
}

/// Above every SwiftUI presentation, including a photo viewer or a sign-in sheet.
@MainActor
final class PrivacyScreen {
    private var cover: UIWindow?
    func update(hidden: Bool) {
        if hidden {
            cover?.isHidden = true
            cover = nil
        } else if cover == nil,
                  let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first {
            let window = UIWindow(windowScene: scene)
            window.windowLevel = .alert + 1
            window.rootViewController = UIHostingController(rootView: PrivacyCover())
            window.isHidden = false
            cover = window
        }
    }
}

struct PrivacyCover: View {
    var body: some View {
        ZStack {
            Color(uiColor: .systemBackground).ignoresSafeArea()
            Image("Mark").resizable().scaledToFit().frame(width: 90).accessibilityHidden(true)
        }
    }
}
