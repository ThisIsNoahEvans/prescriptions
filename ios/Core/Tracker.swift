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
    func photo(_ photo: PackPhoto, prescriptionID: String) async throws -> Data
    func deleteAllData() async throws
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
        guard let backend, active, !deletingAccount else { return }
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

    func setOnline(_ connected: Bool) {
        guard active, online != connected else { return }
        online = connected
        if connected {
            waiting = false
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
            next.lastSync = .now
            waiting = false
        }
        do {
            try persist(next)
            flush()
        } catch { storageError = TrackerError.storage.message }
    }

    private func persist(_ next: Journal, files: [String: Data] = [:]) throws {
        guard active else { throw TrackerError.noAccount }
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
        guard !deletingAccount else { throw TrackerError("Account deletion is in progress.") }
    }

    func saveReminders(_ settings: ReminderSettings) throws {
        try allowChanges()
        var next = journal
        next.reminders = settings
        try persist(next)
    }

    func add(_ prescription: Prescription, images: [Data]) throws {
        var changes: [Change] = [.create(prescription)]
        var files = [String: Data]()
        for data in images {
            let photo = PackPhoto()
            files[photo.id] = data
            changes.append(.attach(prescription.id, photo))
        }
        try save(changes, files: files)
    }

    func loadPhoto(_ photo: PackPhoto, prescriptionID: String) async throws -> Data {
        guard active, library.prescription(prescriptionID)?.photos.contains(photo) == true else {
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
        start()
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
        guard active, online, !deletingAccount, !transferring, let backend,
              let first = journal.pending.first, issue == nil else { return }
        deferred?.cancel()
        transferring = true
        worker = Task { [weak self] in
            guard let self, self.active, self.journal.pending.first?.id == first.id else { return }
            let revision = self.revisions[first.change.feed]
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
                guard self.active, !Task.isCancelled else { return }
                next = self.journal
                try next.acknowledge(first.id, applied: applied,
                                     snapshotAdvanced: self.revisions[first.change.feed] != revision)
                try self.persist(next)
                self.waiting = false
                self.transferring = false
                self.flush()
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
                case TransferError.rejected(let reason):
                    var next = self.journal
                    next.pending[0].failure = reason.message
                    do { try self.persist(next) } catch { self.storageError = TrackerError.storage.message }
                default:
                    self.storageError = TrackerError.storage.message
                }
            }
        }
    }

    func stop() {
        active = false
        worker?.cancel()
        deferred?.cancel()
        backend?.stop()
        library = Library()
        journal = Journal()
    }

    func clearAccountCache() throws {
        guard cloud, journal.pending.isEmpty, !transferring else {
            throw TrackerError("Sync or discard your pending changes before signing out.")
        }
        try vault.erase()
        stop()
    }

    func deleteAccountData() async throws {
        try allowChanges()
        guard active, let backend, journal.pending.isEmpty, !transferring else {
            throw TrackerError("Finish syncing your changes before deleting your account.")
        }
        deletingAccount = true
        generation = UUID()
        backend.stop()
        do {
            try await backend.deleteAllData()
            try persist(Journal())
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
