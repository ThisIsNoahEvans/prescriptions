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
    private var deletingAccount = false
    @ObservationIgnored private var backgroundTime: UIBackgroundTaskIdentifier = .invalid

    var finishingChanges: Bool { deletingAccount || tracker?.transferring == true }
    private var requestedDevice: Bool
    private(set) var tracker: Tracker?
    private(set) var today = Day()
    private(set) var restoring = true
    private(set) var loadFailure: String?
    private(set) var lockEnabled: Bool
    private(set) var locked: Bool
    private(set) var authenticating = false
    var message: String?
    private(set) var lockMessage: String?
    private let testing: Bool

    init() {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-isolated-ui-tests") {
            testing = true
            root = URL.temporaryDirectory.appendingPathComponent("PrescriptionUITests", isDirectory: true)
            if ProcessInfo.processInfo.arguments.contains("-reset-library") {
                try? FileManager.default.removeItem(at: root)
            }
            accounts = nil
            requestedDevice = !ProcessInfo.processInfo.arguments.contains("-show-welcome")
            lockEnabled = false
            locked = false
            return
        }
        #endif
        testing = false
        root = URL.applicationSupportDirectory.appendingPathComponent("Prescriptions", isDirectory: true)
        accounts = AccountService()
        requestedDevice = UserDefaults.standard.bool(forKey: "useLocalLibrary")
        let lock = UserDefaults.standard.bool(forKey: "protectPrescriptions")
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
            accounts.didChange = { [weak self] in self?.restore() }
            accounts.observe()
        } else {
            restore()
        }
    }

    func restore() {
        let access = accounts?.access ?? .signedOut
        guard UIApplication.shared.isProtectedDataAvailable else {
            if case .account(_, let current)? = tracker?.workspace, access != .verified(current) { detach() }
            return
        }
        restoring = false
        loadFailure = nil
        do {
            if access == .verifyEmail {
                requestedDevice = false
                rememberDeviceChoice()
                detach()
            } else if case .verified(let uid) = access, let accounts {
                if case .account(_, let current)? = tracker?.workspace, current == uid { return }
                if tracker != nil { detach() }
                requestedDevice = false
                rememberDeviceChoice()
                let remote = try accounts.tracker(for: uid, root: root)
                install(remote)
            } else if requestedDevice {
                if tracker?.workspace != .device {
                    if tracker != nil { detach() }
                    try install(Tracker(root: root, workspace: .device))
                }
            } else {
                if tracker?.cloud == true && !deletingAccount {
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
        if available {
            restore()
            tracker?.setUnlocked(true)
            foreground()
        } else {
            tracker?.setUnlocked(false)
            if lockEnabled { locked = true }
        }
    }

    func foreground() {
        today = Day()
        if connected, let accounts, accounts.access == .verifyEmail {
            Task { try? await accounts.refresh() }
        }
        if let tracker {
            if tracker.cloud && connected && !tracker.deletingAccount {
                Task { [weak self] in try? await self?.accounts?.refresh() }
            }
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
        restore()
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
        deletingAccount = true
        defer { deletingAccount = false }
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
        // Give the current upload or account deletion a chance to finish.
        // The protected queue remains the fallback if iOS suspends the app.
        guard finishingChanges, backgroundTime == .invalid else { return }
        backgroundTime = UIApplication.shared.beginBackgroundTask(withName: "Finish changes") { [weak self] in
            self?.endBackgroundTime()
        }
    }

    func endBackgroundTime() {
        guard backgroundTime != .invalid else { return }
        let id = backgroundTime
        backgroundTime = .invalid
        UIApplication.shared.endBackgroundTask(id)
    }

    func authenticate(enabling: Bool? = nil) async {
        guard !authenticating else { return }
        authenticating = true
        lockMessage = nil
        defer { authenticating = false }
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else {
            let problem = "Set an iPhone passcode to use app lock."
            if locked { lockMessage = problem } else { message = problem }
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
            let problem = "Authentication failed. Try again using your iPhone passcode."
            if locked { lockMessage = problem } else { message = problem }
        }
    }
}

/// A separate window covers every presentation, including a photo viewer or
/// sign-in sheet. Keep the form mounted while switching to an authenticator.
@MainActor
final class PrivacyScreen {
    private weak var previousKeyWindow: UIWindow?
    private var cover: UIWindow?

    func update(phase: ScenePhase, session: AppSession) {
        if phase == .active && !session.locked {
            cover?.isHidden = true
            cover = nil
            previousKeyWindow?.makeKey()
            previousKeyWindow = nil
            return
        }
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return }
        let window = cover ?? UIWindow(windowScene: scene)
        if cover == nil { previousKeyWindow = scene.keyWindow }
        window.windowLevel = .alert + 1
        window.backgroundColor = .systemBackground
        let view = PrivacyCover(showUnlock: phase == .active).environment(session)
        window.rootViewController = UIHostingController(rootView: view)
        window.rootViewController?.view.accessibilityViewIsModal = true
        cover = window
        if phase == .active {
            window.makeKeyAndVisible()
        } else {
            window.isHidden = false
        }
    }
}

struct PrivacyCover: View {
    @Environment(AppSession.self) private var session
    let showUnlock: Bool

    var body: some View {
        ZStack {
            Color(uiColor: .systemBackground).ignoresSafeArea()
            if showUnlock && session.locked {
                ContentUnavailableView {
                    Label("Prescriptions locked", systemImage: "lock.fill")
                } description: {
                    Text(session.lockMessage ?? "Use Face ID, Touch ID or your passcode to continue.")
                } actions: {
                    Button("Unlock") { Task { await session.authenticate() } }
                        .buttonStyle(.borderedProminent)
                        .disabled(session.authenticating)
                }
            } else {
                Image("Mark").resizable().scaledToFit().frame(width: 90).accessibilityHidden(true)
            }
        }
    }
}
