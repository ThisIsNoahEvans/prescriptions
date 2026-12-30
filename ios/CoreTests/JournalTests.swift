import Foundation
import Testing
@testable import PrescriptionsCore

private func tempRoot() -> URL { FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString) }

@Test func retryAndConcurrentDeliveriesAreIdempotent() throws {
    let record = example()
    var journal = Journal()
    let date = day("2026-05-02")
    let pack = Delivery(date: date, quantity: 20)
    let other = Delivery(date: date, quantity: 20)
    try journal.enqueue([.create(record), .deliver(record.id, pack)], cloud: true)
    #expect(journal.confirmed.prescriptions.isEmpty)
    #expect(journal.visible.prescriptions.first?.deliveries.count == 1)
    // Another client has already seen the create and added a matching delivery.
    journal.confirmed.prescriptions = [record]
    try journal.confirmed.apply(.deliver(record.id, other))
    let create = journal.pending[0]
    try journal.acknowledge(create.id, applied: create.change)
    try journal.acknowledge(create.id, applied: create.change)
    let delivery = journal.pending[0]
    try journal.confirmed.apply(delivery.change)
    #expect(journal.visible.prescriptions[0].deliveries == [other, pack])
    try journal.acknowledge(delivery.id, applied: delivery.change)
    #expect(journal.pending.isEmpty)
    #expect(journal.confirmed.prescriptions[0].deliveries == [other, pack])
}

@Test func interruptionPreservesEditsForThisAccountOnly() throws {
    let root = tempRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    let first = Vault(root: root, workspace: .account(project: "test", uid: "a"))
    let second = Vault(root: root, workspace: .account(project: "test", uid: "b"))
    let local = Vault(root: root, workspace: .device)
    var journal = Journal()
    let record = example(use: 0.25)
    let photo = PackPhoto()
    try journal.enqueue([.create(record), .attach(record.id, photo)], cloud: true)
    journal.pending[0].attempted = true
    journal.pending[0].failure = "Retry"
    let bytes = Data([1, 2, 3])
    try first.save(journal, adding: [photo.id: bytes])
    #expect(try first.read() == journal)
    #expect(try first.jpeg(photo.id) == bytes)
    #expect(try second.read() == Journal())
    #expect(try local.read() == Journal())
    #expect(throws: (any Error).self) { try local.jpeg(photo.id) }
    try local.save(Journal(confirmed: Library(prescriptions: [record])))
    try first.erase()
    #expect(try first.read() == Journal())
    #expect(try local.read().confirmed.prescriptions == [record])
    #expect(Workspace.account(project: "demo", uid: String(repeating: "x", count: 128)).folder.count < 255)
    #expect(Workspace.account(project: "a", uid: "bc").folder != Workspace.account(project: "ab", uid: "c").folder)
}

@Test func photoCleanupSurvivesCrashesAndDiscard() throws {
    var journal = Journal()
    let record = example()
    let photo = PackPhoto()
    journal.confirmed.prescriptions = [record]
    try journal.enqueue([.attach(record.id, photo)], cloud: true)
    journal.pending[0].attempted = true
    journal.discardEdits()
    #expect(journal.cleanups[0].change == .cleanup(record.id, [photo.id]))
    journal.discardEdits()
    #expect(journal.pending.isEmpty && journal.cleanups.count == 1)
    journal.cleanups.removeAll()
    try journal.confirmed.apply(.attach(record.id, photo))
    let remove = Change.remove(journal.visible.prescriptions[0])
    try journal.enqueue([remove], cloud: true)
    try journal.acknowledge(journal.pending[0].id, applied: remove)
    #expect(journal.confirmed.prescriptions.isEmpty)
    #expect(journal.cleanups[0].change == .cleanup(record.id, [photo.id]))
}

@Test func devicePhotosArePrunedAfterCommitAndCorruptStoresFailClosed() throws {
    let root = tempRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    let vault = Vault(root: root, workspace: .device)
    var journal = Journal()
    let record = example()
    let photo = PackPhoto()
    try journal.enqueue([.create(record), .attach(record.id, photo)], cloud: false)
    try vault.save(journal, adding: [photo.id: Data([1, 2, 3])])
    #expect(try vault.read() == journal)
    #expect(throws: TrackerError.self) { try vault.save(Journal(), adding: ["../other.jpg": Data([1])]) }
    #expect(try vault.read() == journal)
    try journal.enqueue([.detach(record.id, photo)], cloud: false)
    try vault.save(journal)
    #expect(throws: (any Error).self) { try vault.jpeg(photo.id) }
    try Data("corrupt".utf8).write(to: vault.folder.appendingPathComponent("library-v1.json"))
    #expect(throws: TrackerError.invalidData) { try vault.read() }
}

@Test func photoPathsStayInsideOneBucketAndPrescription() throws {
    let url = "https://firebasestorage.googleapis.com/v0/b/test.example/o/prescriptions%2Fa%2Fb%2Fpack%20front.jpg?alt=media&token=demo"
    func parse(_ input: String) throws -> String {
        try PackPhoto.remote(input, bucket: "test.example", owner: "a", prescription: "b").id
    }
    #expect(try parse(url) == "pack front.jpg")
    for (old, new) in [("test.example", "other"), ("https", "http"), ("%2Fa", "%2Fz"), ("%2Fb", "%2Fc"),
                       ("googleapis.com", "example.org"), ("pack", "..%2Fpack")] {
        #expect(throws: TrackerError.invalidPhoto) { try parse(url.replacingOccurrences(of: old, with: new)) }
    }
}

@Test func fieldEditsConflictAndCategoryDeletionPreservesRecords() throws {
    var record = example()
    let category = Category(name: "Regular", color: "#2563EB")
    record.categoryID = category.id
    var journal = Journal(confirmed: Library(prescriptions: [record], categories: [category]))
    let stale = Change.edit(record.id, .notes(from: "stale", to: "new"))
    #expect(throws: TrackerError.conflict) { try journal.enqueue([.deleteCategory(category.id), stale], cloud: false) }
    #expect(journal.confirmed.prescriptions[0].categoryID == category.id)
    try journal.enqueue([.deleteCategory(category.id)], cloud: false)
    #expect(journal.confirmed.prescriptions[0].categoryID == nil)
    #expect(journal.confirmed.categories.isEmpty)
}

@Test func onlyVerifiedAccountsCanRestoreALibrary() {
    #expect(AccountAccess(uid: nil, emailVerified: false) == .signedOut)
    #expect(AccountAccess(uid: nil, emailVerified: true) == .signedOut)
    #expect(AccountAccess(uid: "new", emailVerified: false) == .verifyEmail)
    #expect(AccountAccess(uid: "new", emailVerified: true) == .verified("new"))
    #expect(AccountAccess(uid: "other", emailVerified: true) != .verified("new"))
}

@Test func failedUploadDiscardKeepsOtherFilesAndSchedulesOnlyItsOwnCleanup() throws {
    let record = example(), first = PackPhoto(), next = PackPhoto()
    var journal = Journal(confirmed: Library(prescriptions: [record]))
    try journal.enqueue([.attach(record.id, first), .attach(record.id, next)], cloud: true)
    journal.pending[0].failure = "Rejected"
    journal.pending[0].attempted = true
    try journal.discardFailure(journal.pending[0].id)
    #expect(journal.neededFiles == [next.id])
    #expect(journal.visible.prescription(record.id)?.photos == [next])
    #expect(journal.cleanups.map(\.change) == [.cleanup(record.id, [first.id])])
}

@Test func discardingARejectedCreateRetainsDependentPhotoForReview() throws {
    let record = example(), photo = PackPhoto(), another = example()
    var journal = Journal()
    try journal.enqueue([.create(record), .attach(record.id, photo), .create(another)], cloud: true)
    journal.pending[0].failure = "Rejected"
    try journal.discardFailure(journal.pending[0].id)
    #expect(journal.visible.prescriptions == [another])
    #expect(journal.pending.last?.failure != nil)
    #expect(journal.neededFiles == [photo.id])
    #expect(journal.cleanups.isEmpty)
    let extra = Delivery(date: another.startDate, quantity: 6)
    try journal.enqueue([.deliver(another.id, extra)], cloud: true)
    #expect(journal.visible.prescription(another.id)?.deliveries == [extra])
    #expect(journal.pending.last?.failure != nil)
}

@Test func correctionsChangeStockButKeepTheOriginalEntry() throws {
    var record = example()
    let wrong = Delivery(date: day("2026-05-02"), quantity: 280)
    record.deliveries = [wrong]
    var journal = Journal(confirmed: Library(prescriptions: [record]))
    let fix = DeliveryCorrection(deliveryID: wrong.id, date: day("2026-05-03"), quantity: 28)
    try journal.enqueue([.correct(record.id, from: wrong, fix)], cloud: false)
    var saved = journal.confirmed.prescriptions[0]
    let fixed = Delivery(id: wrong.id, date: fix.date, quantity: 28)
    #expect(saved.deliveries == [wrong])
    #expect(saved.received == [fixed])
    #expect(saved.history.first?.original == wrong)
    #expect(saved.supply(on: day("2026-05-03"))?.remaining == 35)
    #expect(journal.confirmed.agenda(on: day("2026-05-03")).contains { $0.kind == .delivery(fixed) })

    // Repeating a correction is harmless, but one based on old values is not saved.
    try journal.enqueue([.correct(record.id, from: wrong, fix)], cloud: false)
    #expect(throws: TrackerError.conflict) {
        try journal.enqueue([.correct(record.id, from: wrong, .removing(wrong))], cloud: false)
    }
    #expect(throws: TrackerError.missing) {
        try journal.enqueue([.correct(record.id, from: wrong, .removing(Delivery(date: wrong.date, quantity: 1)))], cloud: false)
    }
    for quantity in [-1, 1_000_001] {
        let bad = DeliveryCorrection(deliveryID: wrong.id, date: wrong.date, quantity: quantity)
        #expect(throws: TrackerError.invalidData) {
            try journal.enqueue([.correct(record.id, from: fixed, bad)], cloud: false)
        }
    }
    try journal.enqueue([.correct(record.id, from: fixed, .removing(fixed))], cloud: false)
    saved = journal.confirmed.prescriptions[0]
    #expect(saved.received.isEmpty && saved.history[0].removed)
    #expect(saved.corrections.count == 2)
    #expect(saved.supply(on: day("2026-05-03"))?.remaining == 7)
}

@Test func undoingAnUnsentDeliverySyncsBothInOrder() throws {
    let record = example()
    let pack = Delivery(date: record.startDate, quantity: 28)
    var journal = Journal(confirmed: Library(prescriptions: [record]))
    try journal.enqueue([.deliver(record.id, pack)], cloud: true)
    try journal.enqueue([.correct(record.id, from: pack, .removing(pack))], cloud: true)
    #expect(journal.visible.prescriptions[0].received.isEmpty)
    #expect(journal.pending[1].change.description(in: journal.visible).hasPrefix("Remove delivery · Example pack · 28 tablets"))

    // If the delivery is rejected and discarded, its undo waits for review.
    var rejected = journal
    rejected.pending[0].failure = "Rejected"
    try rejected.discardFailure(rejected.pending[0].id)
    #expect(rejected.pending.count == 1 && rejected.pending[0].failure != nil)

    for _ in 0..<2 { try journal.acknowledge(journal.pending[0].id, applied: journal.pending[0].change, snapshotAdvanced: true) }
    #expect(journal.pending.isEmpty)
    #expect(journal.confirmed.prescriptions[0].deliveries == [pack])
    #expect(journal.confirmed.prescriptions[0].received.isEmpty)
}

@Test func librariesSavedBeforeCorrectionsStillOpen() throws {
    let root = tempRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    let vault = Vault(root: root, workspace: .device)
    var record = example()
    record.deliveries = [Delivery(date: record.startDate, quantity: 28)]
    let journal = Journal(confirmed: Library(prescriptions: [record]), pending: [Pending(change: .create(record))])
    try vault.save(journal)
    let file = vault.folder.appendingPathComponent("library-v1.json")
    let json = try String(contentsOf: file, encoding: .utf8)
    let older = json.replacingOccurrences(of: #""corrections":\[\],?"#, with: "", options: .regularExpression)
        .replacingOccurrences(of: ",}", with: "}")
    #expect(!older.contains("corrections") && older != json)
    try Data(older.utf8).write(to: file)
    #expect(try vault.read() == journal)
}

@Test func webDeliveryLimitAndRepairOfOversizedHistory() throws {
    var record = example()
    let original = Delivery(date: record.startDate, quantity: 1_000_001)
    record.deliveries = [original]
    #expect(throws: TrackerError.invalidData) { try record.validate() }

    record.corrections = [DeliveryCorrection(deliveryID: original.id, date: original.date, quantity: 1_000_000)]
    try record.validate()
    #expect(record.received.first?.quantity == 1_000_000)
    #expect(record.deliveries == [original])
}

@Test func renewalEditsSurviveOfflineAndLeaveStockAlone() throws {
    let original = example()
    let due = day("2026-03-01")
    var draft = PrescriptionDraft(original: original, today: day("2026-01-01"), defaults: [7])
    draft.renewalDate = due
    var journal = Journal()
    try journal.enqueue([.create(original)], cloud: false)
    try journal.enqueue(draft.changes(), cloud: true)
    let restored = try JSONDecoder().decode(Journal.self, from: JSONEncoder().encode(journal))
    let edited = try #require(restored.visible.prescriptions.first)
    #expect(edited.renewalDate == due)
    var clear = PrescriptionDraft(original: edited, today: due, defaults: [7])
    clear.renewalDate = nil
    try journal.enqueue(clear.changes(), cloud: true)
    #expect(journal.visible.prescriptions.first == original)
}

@Test func tabletIconDraftAndOfflineEdits() throws {
    var draft = PrescriptionDraft(today: Day(), defaults: [7])
    draft.name = "Example"
    draft.pack = "28"
    draft.daily = "1"
    draft.amount = "28"
    let icon = TabletIcon(shape: .oval, size: .small, color: "#aBc123", scored: true)
    draft.tabletIcon = icon
    var journal = Journal()
    try journal.enqueue(draft.changes(), cloud: false)
    var record = try #require(journal.visible.prescriptions.first)
    #expect(record.tabletIcon == icon)
    var edit = PrescriptionDraft(original: record, today: Day(), defaults: [7])
    #expect(try edit.changes().isEmpty)
    edit.tabletIcon = nil
    let changes = try edit.changes()
    #expect(changes == [.edit(record.id, .tabletIcon(from: icon, to: nil))])
    try journal.enqueue(changes, cloud: true)
    let restored = try JSONDecoder().decode(Journal.self, from: JSONEncoder().encode(journal))
    #expect(restored.confirmed.prescriptions.first?.tabletIcon == icon)
    #expect(restored.visible.prescriptions.first?.tabletIcon == nil)
    record.tabletIcon = TabletIcon()
    #expect(throws: TrackerError.conflict) {
        try FieldEdit.tabletIcon(from: icon, to: nil).apply(to: &record, checkConflict: true)
    }
}

@Test func tabletIconValidationAndLegacyRecord() throws {
    var record = example()
    let legacy = try JSONEncoder().encode(record)
    #expect(try JSONDecoder().decode(Prescription.self, from: legacy).tabletIcon == nil)
    for color in ["#123", "FFFFFF", "#12345Z", "#12345678", "#000000\n"] {
        record.tabletIcon = TabletIcon(color: color)
        #expect(throws: TrackerError.invalidData) { try record.validate() }
    }
}

@Test func trackingEditsSurviveOfflineReplayAndRejectStaleChanges() throws {
    let record = example()
    var journal = Journal()
    try journal.enqueue([.create(record)], cloud: false)
    let pause = record.toggleTracking(on: record.startDate)
    try journal.enqueue([pause], cloud: true)
    let saved = try JSONEncoder().encode(journal)
    var restored = try JSONDecoder().decode(Journal.self, from: saved)
    let paused = try #require(restored.visible.prescription(record.id))
    #expect(paused.isPaused)
    let resume = paused.toggleTracking(on: record.startDate)
    try restored.enqueue([resume], cloud: true)
    #expect(restored.visible.prescription(record.id)?.isPaused == false)
    var library = restored.confirmed
    try library.apply(pause, checkConflict: true)
    try library.apply(pause, checkConflict: true)
    #expect(library.prescription(record.id)?.pauseLog == [record.startDate])
    try library.apply(resume, checkConflict: true)
    #expect(throws: TrackerError.conflict) { try library.apply(pause, checkConflict: true) }
}
