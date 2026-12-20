import Foundation
import Observation

enum Feed: Hashable, Sendable, CaseIterable { case prescriptions, categories, defaults }

enum RemoteEvent: Sendable {
    case prescriptions([Prescription], invalid: Int)
    case categories([Category], invalid: Int)
    case defaults([Int])
    case cache(Feed)
    case failed(Feed)
}

enum TransferError: Error, Sendable {
    case offline
    case rejected(TrackerError)
}

@MainActor
protocol AccountBackend: AnyObject {
    func listen(_ receive: @escaping @MainActor (RemoteEvent) -> Void)
    func stop()
    func commit(_ change: Change, jpeg: Data?) async throws -> Change
    func readCreatedRecord(for change: Change) async throws -> Change?
    func photo(_ photo: PackPhoto, prescriptionID: String) async throws -> Data
    func deleteAllData() async throws -> Int
}

/// One instance per signed-in session. A stale listener, retry or completion can
/// never write through a replacement session's vault.
@MainActor @Observable
final class Tracker {
    let workspace: Workspace
    let vault: Vault
    private(set) var journal: Journal
    private(set) var library: Library
    private(set) var online = true
    private(set) var unlocked = true
    private(set) var transferring = false
    private(set) var deletingAccount = false
    @ObservationIgnored private var revisions: [Feed: Int] = [:]
    private(set) var waiting = false
    private(set) var active = true
    private(set) var storageError: String?
    private(set) var invalid = [Feed: Int]()
    private(set) var failedFeeds = Set<Feed>()
    private(set) var live = Set<Feed>()
    @ObservationIgnored private let backend: AccountBackend?
    @ObservationIgnored private var cleanupTask: Task<Void, Never>?
    @ObservationIgnored private var cleanupDelay = 30
    @ObservationIgnored private var listenerRetry: Task<Void, Never>?
    @ObservationIgnored private var listenerDelay = 5
    @ObservationIgnored private var worker: Task<Void, Never>?
    @ObservationIgnored private var deferred: Task<Void, Never>?
    @ObservationIgnored private var generation = UUID()

    init(root: URL, workspace: Workspace, backend: AccountBackend? = nil) throws {
        guard workspace.cloud == (backend != nil) else { throw TrackerError.noAccount }
        self.workspace = workspace
        self.backend = backend
        vault = Vault(root: root, workspace: workspace)
        let stored = try vault.read()
        journal = stored
        library = stored.visible
    }

    var pendingCount: Int { journal.pending.count }
    var issue: String? { storageError ?? journal.pending.first?.failure }
    var cloud: Bool { workspace.cloud }
    var isCurrent: Bool { !cloud || (live.count == Feed.allCases.count && !waiting && online) }
    var initialLoad: Bool {
        cloud && !journal.hasPrescriptionsSnapshot && library.prescriptions.isEmpty &&
            !failedFeeds.contains(.prescriptions) && !waiting && online && issue == nil
    }

    func start() {
        guard let backend, active, unlocked, !deletingAccount else { return }
        listenerRetry?.cancel()
        listenerRetry = nil
        backend.stop()
        generation = UUID()
        let token = generation
        live.removeAll()
        failedFeeds.removeAll()
        backend.listen { [weak self] event in
            guard let self, self.active, self.generation == token else { return }
            self.receive(event)
        }
        flush()
    }

    // Complete file protection prevents writes while locked. Detach listeners
    // and replay the durable journal after unlock.
    func setUnlocked(_ available: Bool) {
        guard active, unlocked != available else { return }
        unlocked = available
        if available {
            storageError = nil
            start()
        } else {
            suspendTransfers()
        }
    }

    private func suspendTransfers() {
        generation = UUID()
        worker?.cancel()
        transferring = false
        deferred?.cancel()
        listenerRetry?.cancel()
        listenerRetry = nil
        cleanupTask?.cancel()
        cleanupTask = nil
        backend?.stop()
        live.removeAll()
    }

    private func reconnectLater() {
        guard listenerRetry == nil, online else { return }
        let delay = listenerDelay
        listenerDelay = min(300, delay * 2)
        listenerRetry = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            guard let self else { return }
            self.listenerRetry = nil
            if self.online, !self.failedFeeds.isEmpty { self.start() }
        }
    }

    func setOnline(_ connected: Bool) {
        guard active, online != connected else { return }
        online = connected
        if connected {
            waiting = false
            wakeCleanup()
            if !failedFeeds.isEmpty { start() }
            flush()
        }
    }

    private func receive(_ event: RemoteEvent) {
        var next = journal
        let feed: Feed
        switch event {
        case .cache(let key):
            live.remove(key)
            waiting = true
            return
        case .failed(let key):
            live.remove(key)
            failedFeeds.insert(key)
            reconnectLater()
            return
        case .prescriptions(let items, let count):
            feed = .prescriptions
            invalid[feed] = count
            next.confirmed.prescriptions = items
            next.hasPrescriptionsSnapshot = true
        case .categories(let categories, let count):
            feed = .categories
            invalid[feed] = count
            next.confirmed.categories = categories
        case .defaults(let offsets):
            feed = .defaults
            next.confirmed.defaults = Thresholds.cleaned(offsets) ?? Thresholds.fallback
        }
        revisions[feed, default: 0] += 1
        live.insert(feed)
        failedFeeds.remove(feed)
        if live.count == Feed.allCases.count {
            listenerDelay = 5
            next.lastSync = .now
            waiting = false
        }
        do {
            try persist(next)
            flush()
        } catch { storageError = TrackerError.storage.message }
    }

    private func persist(_ next: Journal, files: [String: Data] = [:]) throws {
        guard active, unlocked else { throw TrackerError.noAccount }
        try vault.save(next, adding: files)
        journal = next
        library = next.visible
    }

    func save(_ changes: [Change], files: [String: Data] = [:]) throws {
        try allowChanges()
        if let issue { throw TrackerError(issue) }
        var next = journal
        try next.enqueue(changes, cloud: cloud)
        try persist(next, files: files)
        flush()
    }

    private func allowChanges() throws {
        guard active else { throw TrackerError.noAccount }
        guard unlocked else { throw TrackerError("Unlock your iPhone before making changes.") }
        guard !deletingAccount else { throw TrackerError("Account deletion is in progress.") }
    }

    func saveReminders(_ settings: ReminderSettings) throws {
        try allowChanges()
        var next = journal
        next.reminders = settings
        try persist(next)
    }

    func add(_ prescription: Prescription, images: [Data]) throws {
        try savePhotos(images, to: prescription.id, after: [.create(prescription)])
    }

    func addPhotos(_ images: [Data], to id: String) throws {
        try savePhotos(images, to: id, after: [])
    }

    private func savePhotos(_ images: [Data], to id: String, after prior: [Change]) throws {
        var changes = prior
        var files = [String: Data]()
        for data in images {
            let photo = PackPhoto()
            files[photo.id] = data
            changes.append(.attach(id, photo))
        }
        try save(changes, files: files)
    }

    func loadPhoto(_ photo: PackPhoto, prescriptionID: String) async throws -> Data {
        guard active, unlocked, !photo.unavailable, library.prescription(prescriptionID)?.photos.contains(photo) == true else {
            throw TrackerError.invalidPhoto
        }
        if photo.remoteURL == nil { return try vault.jpeg(photo.id) }
        guard let backend else { throw TrackerError.invalidPhoto }
        let data = try await backend.photo(photo, prescriptionID: prescriptionID)
        guard active else { throw TrackerError.noAccount }
        return data
    }

    func retry() throws {
        try allowChanges()
        var next = journal
        if !next.pending.isEmpty { next.pending[0].failure = nil }
        try persist(next)
        storageError = nil
        waiting = false
        wakeCleanup()
        start()
    }

    private func wakeCleanup() {
        guard journal.cleanups.first?.failure != nil else { return }
        cleanupTask?.cancel()
        cleanupTask = nil
        cleanupDelay = 30
    }

    func discardFailure(_ id: UUID) throws {
        try allowChanges()
        guard !transferring else { throw TrackerError("Wait for the current change to finish.") }
        var next = journal
        try next.discardFailure(id)
        try persist(next)
        storageError = nil
        waiting = false
        flush()
    }

    func discardPending() throws {
        try allowChanges()
        guard !transferring else { throw TrackerError("Wait for the current change to finish.") }
        var next = journal
        next.discardEdits()
        try persist(next)
        try retry()
    }

    private func flush() {
        guard active, unlocked, online, !deletingAccount, let backend else { return }
        flushCleanups(using: backend)
        guard !transferring, let first = journal.pending.first, issue == nil else { return }
        deferred?.cancel()
        transferring = true
        worker = Task { [weak self] in
            guard let self, self.active, !Task.isCancelled, self.journal.pending.first?.id == first.id else { return }
            let revision = self.revisions[first.change.feed]
            let previous = self.journal.confirmed
            do {
                var next = self.journal
                next.pending[0].attempted = true
                try self.persist(next)
                var bytes: Data?
                if case .attach(_, let photo) = first.change {
                    do { bytes = try self.vault.jpeg(photo.id) }
                    catch { throw TransferError.rejected(.invalidPhoto) }
                }
                let applied = try await backend.commit(first.change, jpeg: bytes)
                guard self.active, !Task.isCancelled, self.journal.pending.first?.id == first.id else { return }
                let current = self.revisions[first.change.feed]
                var newer = current != revision && first.change.affectedRecordChanged(
                    from: previous, to: self.journal.confirmed
                )
                var result = applied
                // An unrelated snapshot can predate a successful create.
                // Distinguish that case from a subsequent remote deletion.
                if newer, applied.isMissingCreate(in: self.journal.confirmed) {
                    do {
                        if let existing = try await backend.readCreatedRecord(for: applied) {
                            newer = false
                            result = existing
                        }
                    } catch {
                        // Acknowledged by the server. Retain the local copy until
                        // the next authoritative snapshot, without replaying a set.
                        newer = false
                    }
                    guard self.active, !Task.isCancelled, self.journal.pending.first?.id == first.id else { return }
                    if self.revisions[first.change.feed] != current { newer = true }
                }
                next = self.journal
                try next.acknowledge(first.id, applied: result, snapshotAdvanced: newer)
                try self.persist(next)
                self.waiting = false
                self.transferring = false
                if self.failedFeeds.isEmpty { self.flush() } else { self.start() }
            } catch {
                guard self.active, !Task.isCancelled, self.journal.pending.first?.id == first.id else { return }
                self.transferring = false
                switch error {
                case TransferError.offline:
                    self.waiting = true
                    self.deferred = Task { [weak self] in
                        do { try await Task.sleep(for: .seconds(30)) } catch { return }
                        self?.flush()
                    }
                case TransferError.rejected(let reason), let reason as TrackerError:
                    var next = self.journal
                    next.pending[0].failure = reason.message
                    do { try self.persist(next) } catch { self.storageError = TrackerError.storage.message }
                default:
                    self.storageError = TrackerError.storage.message
                }
            }
        }
    }

    // A blocked object deletion must never delay stock updates or sign-out.
    private func flushCleanups(using backend: AccountBackend) {
        guard cleanupTask == nil, let item = journal.cleanups.first else { return }
        cleanupTask = Task { [weak self] in
            guard !Task.isCancelled else { return }
            do {
                _ = try await backend.commit(item.change, jpeg: nil)
                guard let self, !Task.isCancelled, self.journal.cleanups.first?.id == item.id else { return }
                var next = self.journal
                next.cleanups.removeFirst()
                try self.persist(next)
                self.cleanupDelay = 30
                self.cleanupTask = nil
                self.flush()
            } catch {
                guard let self, !Task.isCancelled, self.journal.cleanups.first?.id == item.id else { return }
                var next = self.journal
                next.cleanups[0].failure = "An unlinked photo still needs to be deleted from storage."
                do { try self.persist(next) } catch { self.storageError = TrackerError.storage.message }
                let delay = self.cleanupDelay
                self.cleanupDelay = min(delay * 2, 3600)
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                self.cleanupTask = nil
                self.flush()
            }
        }
    }

    func stop() {
        active = false
        suspendTransfers()
        library = Library()
        journal = Journal()
    }

    func clearAccountCache() throws {
        guard cloud, journal.pending.isEmpty, !transferring else {
            throw TrackerError("Sync or discard your pending changes before signing out.")
        }
        suspendTransfers()
        if journal.cleanups.isEmpty {
            try vault.erase()
        } else {
            // Keep only the unlinked object paths, scoped to the same account.
            try vault.save(Journal(cleanups: journal.cleanups))
        }
        stop()
    }

    @discardableResult
    func deleteAccountData() async throws -> Int {
        try allowChanges()
        guard active, let backend, journal.pending.isEmpty, !transferring else {
            throw TrackerError("Finish syncing your changes before deleting your account.")
        }
        deletingAccount = true
        suspendTransfers()
        do {
            var skipped = 0
            for item in journal.cleanups {
                do { _ = try await backend.commit(item.change, jpeg: nil) }
                catch TransferError.rejected {
                    if case .cleanup(_, let names) = item.change { skipped += names.count }
                }
                // A disconnect must keep the journal and the ability to retry
                // before the account or any more of its records are removed.
            }
            skipped += try await backend.deleteAllData()
            do { try persist(Journal()) }
            catch {
                throw TrackerError("Your account data was removed from the server. Unlock your iPhone and retry to finish deleting the account.")
            }
            return skipped
        } catch {
            resumeAfterDeletionFailure()
            throw error
        }
    }

    func resumeAfterDeletionFailure() {
        guard active, deletingAccount else { return }
        deletingAccount = false
        start()
    }
}
