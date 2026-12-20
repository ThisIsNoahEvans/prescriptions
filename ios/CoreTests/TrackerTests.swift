import Foundation
import Testing
@testable import PrescriptionsCore

@MainActor
private final class FakeBackend: AccountBackend {
    var receive: (@MainActor (RemoteEvent) -> Void)?
    var failure: TransferError?
    var cleanupFailure: TransferError?
    var commits = [Change]()
    var createdResult: Change?
    var disconnected = false
    func readCreatedRecord(for change: Change) async throws -> Change? {
        if disconnected { throw TransferError.offline }
        return createdResult
    }
    var suspended: CheckedContinuation<Void, Never>?
    var pause = false

    func listen(_ receive: @escaping @MainActor (RemoteEvent) -> Void) { self.receive = receive }
    func stop() { receive = nil }
    func commit(_ change: Change, jpeg: Data?) async throws -> Change {
        commits.append(change)
        if case .cleanup = change, let cleanupFailure { throw cleanupFailure }
        if pause { await withCheckedContinuation { suspended = $0 } }
        if let failure { throw failure }
        return change
    }
    func photo(_ photo: PackPhoto, prescriptionID: String) async throws -> Data { Data() }
    func deleteAllData() async throws -> Int {
        if pause { await withCheckedContinuation { suspended = $0 } }
        if let failure { throw failure }
        return 0
    }
}

@MainActor
private func until(_ condition: () -> Bool) async throws {
    for _ in 0..<1000 {
        if condition() { return }
        try await Task.sleep(for: .milliseconds(1))
    }
    throw TrackerError("Timed out waiting for the test backend.")
}

@MainActor
@Test func offlineCreateSurvivesRestartAndReportsRejection() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let workspace = Workspace.account(project: "demo", uid: "one")
    let backend = FakeBackend()
    let first = try Tracker(root: root, workspace: workspace, backend: backend)
    first.setOnline(false)
    let record = example()
    try first.add(record, images: [])
    #expect(first.pendingCount == 1)
    #expect(first.library.prescriptions == [record])
    #expect(backend.commits.isEmpty)
    #expect(throws: TrackerError.self) { try first.clearAccountCache() }
    first.stop()
    #expect(first.library.prescriptions.isEmpty)
    let second = try Tracker(root: root, workspace: workspace, backend: backend)
    backend.failure = .rejected(.conflict)
    second.start()
    try await until { second.issue != nil }
    #expect(second.pendingCount == 1)
    second.stop()
    let third = try Tracker(root: root, workspace: workspace, backend: backend)
    third.start()
    #expect(third.issue == TrackerError.conflict.message)
    backend.failure = nil
    try third.retry()
    try await until { third.pendingCount == 0 }
    #expect(third.library.prescriptions == [record])
    #expect(backend.commits.count == 2)
    #expect(backend.commits.first == backend.commits.last)
    try third.clearAccountCache()
    #expect(try third.vault.read() == Journal())
}

@MainActor
@Test func cancelledCallbacksCannotPublishAcrossUsers() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let backend = FakeBackend()
    let first = try Tracker(root: root, workspace: .account(project: "demo", uid: "a"), backend: backend)
    backend.pause = true
    first.start()
    let oldListener = try #require(backend.receive)
    try first.add(example(), images: [])
    try await until { backend.suspended != nil }
    first.stop()
    let second = try Tracker(root: root, workspace: .account(project: "demo", uid: "b"), backend: backend)
    second.start()
    oldListener(.prescriptions([example()], invalid: 0))
    backend.suspended?.resume()
    await Task.yield()
    #expect(first.library == Library() && second.library == Library())
    #expect(try first.vault.read().pending.count == 1)
    #expect(try second.vault.read() == Journal())
}

@MainActor
@Test func transientDisconnectRetriesAndCacheDoesNotEraseConfirmedRecords() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let backend = FakeBackend()
    let tracker = try Tracker(root: root, workspace: .account(project: "demo", uid: "a"), backend: backend)
    tracker.start()
    let record = example()
    backend.receive?(.prescriptions([record], invalid: 0))
    backend.receive?(.cache(.prescriptions))
    backend.receive?(.failed(.prescriptions))
    #expect(!tracker.isCurrent)
    #expect(tracker.library.prescriptions == [record])
    backend.failure = .offline
    try tracker.save([.deliver(record.id, Delivery(date: Day(), quantity: 5))])
    try await until { !tracker.transferring }
    #expect(tracker.pendingCount == 1)
    tracker.setOnline(false)
    backend.failure = nil
    tracker.setOnline(true)
    try await until { tracker.pendingCount == 0 }
    #expect(tracker.library.prescriptions[0].deliveries.count == 1)
}

@MainActor
@Test func newerSnapshotsWinOverDelayedAcknowledgements() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let backend = FakeBackend()
    let tracker = try Tracker(root: root, workspace: .account(project: "demo", uid: "a"), backend: backend)
    tracker.start()
    let record = example()
    backend.receive?(.prescriptions([record], invalid: 0))
    backend.pause = true
    try tracker.save([.edit(record.id, .notes(from: "", to: "mine"))])
    try await until { backend.suspended != nil }
    var updated = record
    updated.notes = "later"
    backend.receive?(.prescriptions([updated], invalid: 0))
    backend.suspended?.resume()
    backend.suspended = nil
    try await until { tracker.pendingCount == 0 }
    #expect(tracker.library.prescriptions == [updated])
    try tracker.add(example(), images: [])
    try await until { backend.suspended != nil }
    backend.receive?(.prescriptions([], invalid: 0))
    backend.suspended?.resume()
    try await until { tracker.pendingCount == 0 }
    #expect(tracker.library.prescriptions.isEmpty)
}

@MainActor
@Test func rejectedDeliveryDoesNotChangeStockOrAlerts() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let backend = FakeBackend()
    backend.failure = .rejected(.conflict)
    let tracker = try Tracker(root: root, workspace: .account(project: "demo", uid: "a"), backend: backend)
    tracker.start()
    let record = example()
    backend.receive?(.prescriptions([record], invalid: 0))
    let extra = Delivery(date: record.startDate, quantity: 28)
    try tracker.save([.deliver(record.id, extra), .edit(record.id, .buffer(from: 10, to: 1))])
    try await until { tracker.issue != nil }
    #expect(tracker.library.prescriptions == [record])
    #expect(try tracker.vault.read().visible.prescriptions == [record])
    try tracker.discardPending()
    try tracker.save([.remove(record)])
    try await until { tracker.issue != nil }
    #expect(tracker.library.prescriptions == [record])
}

@MainActor
@Test func accountDeletionExcludesMutationsUntilAuthFinishes() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let backend = FakeBackend()
    let tracker = try Tracker(root: root, workspace: .account(project: "demo", uid: "a"), backend: backend)
    tracker.start()
    backend.pause = true
    let deletion = Task { try await tracker.deleteAccountData() }
    try await until { backend.suspended != nil }
    #expect(throws: TrackerError.self) { try tracker.add(example(), images: []) }
    #expect(throws: TrackerError.self) { try tracker.retry() }
    backend.suspended?.resume()
    _ = try await deletion.value
    #expect(tracker.deletingAccount && tracker.pendingCount == 0)
    #expect(throws: TrackerError.self) { try tracker.saveReminders(ReminderSettings()) }
    tracker.resumeAfterDeletionFailure()
    #expect(!tracker.deletingAccount && tracker.active)
}

@Test func aDeleteCannotRemoveARecordEditedElsewhere() throws {
    let original = example()
    var updated = original
    updated.deliveries.append(Delivery(date: updated.startDate, quantity: 1))
    var library = Library(prescriptions: [updated])
    #expect(throws: TrackerError.conflict) { try library.apply(.remove(original), checkConflict: true) }
    #expect(library.prescriptions == [updated])
}

@MainActor
@Test func failedPhotoCleanupNeverBlocksDeliveryOrSignOut() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let backend = FakeBackend()
    backend.cleanupFailure = .rejected(.invalidPhoto)
    let workspace = Workspace.account(project: "demo", uid: "a")
    let tracker = try Tracker(root: root, workspace: workspace, backend: backend)
    tracker.start()
    var record = example()
    let photo = PackPhoto(remoteURL: "synthetic")
    record.photos = [photo]
    backend.receive?(.prescriptions([record], invalid: 0))
    try tracker.save([.detach(record.id, photo)])
    try await until { tracker.journal.cleanups.first?.failure != nil }
    try tracker.save([.deliver(record.id, Delivery(date: record.startDate, quantity: 4))])
    try await until { tracker.pendingCount == 0 }
    #expect(tracker.library.prescriptions.first?.deliveries.count == 1)
    try tracker.clearAccountCache()
    let residual = try tracker.vault.read()
    #expect(residual.confirmed == Library() && residual.cleanups.count == 1)
    backend.cleanupFailure = nil
    let restored = try Tracker(root: root, workspace: workspace, backend: backend)
    restored.start()
    try await until { restored.journal.cleanups.isEmpty }
    try restored.clearAccountCache()
    #expect(try restored.vault.read() == Journal())
}

@MainActor
@Test func deviceLockPausesWritesAndReplaysOnUnlock() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let backend = FakeBackend()
    backend.pause = true
    let tracker = try Tracker(root: root, workspace: .account(project: "demo", uid: "a"), backend: backend)
    tracker.start()
    let record = example()
    try tracker.add(record, images: [])
    try await until { backend.suspended != nil }
    let listener = try #require(backend.receive)
    tracker.setUnlocked(false)
    backend.suspended?.resume()
    listener(.prescriptions([example()], invalid: 0))
    #expect(tracker.pendingCount == 1)
    #expect(throws: TrackerError.self) { try tracker.add(example(), images: []) }
    backend.pause = false
    tracker.setUnlocked(true)
    try await until { tracker.pendingCount == 0 }
    #expect(tracker.library.prescriptions == [record])
    #expect(tracker.storageError == nil)
}

@MainActor
@Test func deliveryAcknowledgedAfterUnrelatedSnapshotSurvivesOfflineRestart() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let backend = FakeBackend()
    let tracker = try Tracker(root: root, workspace: .account(project: "demo", uid: "a"), backend: backend)
    tracker.start()
    let record = example()
    backend.receive?(.prescriptions([record], invalid: 0))
    let arrival = Delivery(date: record.startDate, quantity: 14)
    backend.pause = true
    try tracker.save([.deliver(record.id, arrival)])
    try await until { backend.suspended != nil }
    var newer = record
    newer.notes = "Edited elsewhere"
    newer.deliveries.append(Delivery(date: record.startDate, quantity: 14))
    backend.receive?(.prescriptions([newer, example()], invalid: 0))
    backend.suspended?.resume()
    tracker.setOnline(false)
    try await until { tracker.pendingCount == 0 }
    newer.deliveries.append(arrival)
    #expect(tracker.library.prescription(record.id) == newer)
    #expect(try tracker.vault.read().confirmed.prescription(record.id) == newer)
}

@MainActor
@Test func disconnectDuringAccountDeletionKeepsUnlinkedPhotoPaths() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let backend = FakeBackend()
    backend.cleanupFailure = .offline
    let tracker = try Tracker(root: root, workspace: .account(project: "demo", uid: "a"), backend: backend)
    tracker.start()
    var record = example()
    let photo = PackPhoto(remoteURL: "synthetic")
    record.photos = [photo]
    backend.receive?(.prescriptions([record], invalid: 0))
    try tracker.save([.detach(record.id, photo)])
    try await until { tracker.journal.cleanups.first?.failure != nil }
    do {
        try await tracker.deleteAccountData()
        Issue.record("Deletion should stop on a network error")
    } catch TransferError.offline {}
    #expect(!tracker.deletingAccount)
    #expect(try tracker.vault.read().cleanups.first?.change == .cleanup(record.id, [photo.id]))
    backend.cleanupFailure = nil
    try await tracker.deleteAccountData()
    #expect(try tracker.vault.read() == Journal())
}

@Test func shiftedUnavailableReferenceCannotBeRemovedByItsOldIndex() throws {
    var record = example()
    let stale = PackPhoto.unavailable("old", index: 0)
    record.photos = [.unavailable("different", index: 0)]
    var lib = Library(prescriptions: [record])
    #expect(throws: TrackerError.conflict) { try lib.apply(.detach(record.id, stale), checkConflict: true) }
    #expect(lib.prescriptions == [record])
}

@MainActor
@Test func verifiedCreateSurvivesUnrelatedSnapshotAndDisconnect() async throws {
    for disconnected in [true, false] {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let backend = FakeBackend()
        backend.pause = true
        backend.disconnected = disconnected
        let tracker = try Tracker(root: root, workspace: .account(project: "demo", uid: "a"), backend: backend)
        tracker.start()
        let original = example()
        var onServer = original
        onServer.notes = "Updated after creation"
        backend.createdResult = .create(onServer)
        try tracker.add(original, images: [])
        try await until { backend.suspended != nil }
        backend.receive?(.prescriptions([example()], invalid: 0))
        backend.suspended?.resume()
        try await until { tracker.pendingCount == 0 }
        #expect(tracker.library.prescription(original.id) == (disconnected ? original : onServer))
        #expect(try tracker.vault.read().pending.isEmpty)
        backend.receive?(.prescriptions([], invalid: 0))
        #expect(tracker.library.prescriptions.isEmpty)
    }
}

@MainActor
@Test func discardingOneConflictKeepsUnrelatedDeliveriesThroughRestart() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let workspace = Workspace.account(project: "demo", uid: "one")
    let backend = FakeBackend()
    let tracker = try Tracker(root: root, workspace: workspace, backend: backend)
    tracker.start()
    let first = example(), second = example(stock: 6)
    backend.receive?(.prescriptions([first, second], invalid: 0))
    tracker.setOnline(false)
    let delivery = Delivery(date: second.startDate, quantity: 28)
    let append = Change.deliver(second.id, delivery)
    try tracker.save([.edit(first.id, .notes(from: "", to: "A")),
                      .edit(first.id, .notes(from: "A", to: "B")), append])
    let failedID = try #require(tracker.journal.pending.first?.id)
    let deliveryID = try #require(tracker.journal.pending.last?.id)
    backend.failure = .rejected(.conflict)
    tracker.setOnline(true)
    try await until { tracker.issue != nil }
    tracker.setOnline(false)
    #expect(throws: TrackerError.conflict) { try tracker.discardFailure(deliveryID) }
    try tracker.discardFailure(failedID)
    #expect(tracker.journal.pending.first?.id == deliveryID)
    #expect(tracker.journal.pending.last?.failure != nil)
    #expect(tracker.library.prescription(first.id)?.notes == "")
    #expect(tracker.library.prescription(second.id)?.deliveries == [delivery])
    tracker.stop()

    backend.failure = nil
    let restored = try Tracker(root: root, workspace: workspace, backend: backend)
    #expect(restored.library.prescription(second.id)?.deliveries == [delivery])
    restored.start()
    try await until { restored.pendingCount == 1 && restored.issue != nil }
    #expect(backend.commits.last == append)
    #expect(try restored.vault.read().confirmed.prescription(second.id)?.deliveries == [delivery])
    try restored.discardFailure(try #require(restored.journal.pending.first?.id))
    #expect(restored.pendingCount == 0)
    #expect(backend.commits.count == 2)
}
