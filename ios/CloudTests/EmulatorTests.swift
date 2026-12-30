import Foundation
import Testing
@testable import FirebaseAuth
import FirebaseCore
import FirebaseFirestore
import FirebaseStorage

// Unsigned macOS XCTest runners have no Keychain entitlement. Use the SDK’s
// test storage seam only for the disposable emulator user, never in the app.
private struct EphemeralKeychain: AuthKeychainStorage {
    func get(query: [String: Any], result: inout AnyObject?) -> OSStatus { errSecItemNotFound }
    func add(query: [String: Any]) -> OSStatus { errSecSuccess }
    func update(query: [String: Any], attributes: [String: Any]) -> OSStatus { errSecSuccess }
    func delete(query: [String: Any]) -> OSStatus { errSecSuccess }
}

/// Run via Scripts/test-cloud.sh. No project IDs, keys or hostnames come from the app.
@MainActor
@Test(.enabled(if: ProcessInfo.processInfo.environment["RUN_FIREBASE_TESTS"] == "YES"))
func accountAndStorageRoundTrip() async throws {
    let project = "demo-prescriptions"
    let bucket = project + ".appspot.com"
    let options = FirebaseOptions(googleAppID: "1:1234567890:ios:abcdef1234567890", gcmSenderID: "1234567890")
    options.projectID = project
    options.storageBucket = bucket
    options.apiKey = "local-emulator-only"
    let name = "Tests" + UUID().uuidString
    FirebaseApp.configure(name: name, options: options)
    let app = try #require(FirebaseApp.app(name: name))
    let auth = Auth.auth(app: app)
    auth.useEmulator(withHost: "127.0.0.1", port: 19699)
    let db = Firestore.firestore(app: app, database: "prescriptions")
    let settings = db.settings
    settings.cacheSettings = MemoryCacheSettings()
    settings.host = "127.0.0.1:18680"
    settings.isSSLEnabled = false // Local demo Firestore emulator only.
    db.settings = settings
    let storage = Storage.storage(app: app)
    storage.useEmulator(withHost: "127.0.0.1", port: 19619)
    storage.maxDownloadRetryTime = 3
    storage.maxUploadRetryTime = 3
    storage.maxOperationRetryTime = 3
    let email = "test-\(UUID().uuidString.lowercased())@example.invalid"
    let password = UUID().uuidString
    func logDose(in root: DocumentReference, time: String) async throws {
        let id = "pack_2026-04-03_" + time.replacingOccurrences(of: ":", with: "")
        try await root.collection("doseLogs").document(id).setData([
            "prescriptionId": "pack", "prescriptionName": "Test pack", "date": "2026-04-03",
            "scheduledTime": time, "status": "taken", "loggedAt": Timestamp(date: Date())
        ])
    }

    func verificationCode(for email: String) async throws -> String {
        // The local Auth emulator exposes verification links for synthetic users.
        // Never send a real email or depend on an external account.
        struct VerificationLinks: Decodable {
            struct Link: Decodable { let email: String; let oobCode: String }
            let oobCodes: [Link]
        }
        let inbox = try #require(URL(string: "http://127.0.0.1:19699/emulator/v1/projects/demo-prescriptions/oobCodes"))
        let (data, _) = try await URLSession.shared.data(from: inbox)
        let links = try JSONDecoder().decode(VerificationLinks.self, from: data)
        return try #require(links.oobCodes.first(where: { $0.email == email })?.oobCode)
    }

    let second = Auth(app: app, keychainStorageProvider: EphemeralKeychain())
    second.useEmulator(withHost: "127.0.0.1", port: 19699)
    let secondEmail = "second-\(UUID().uuidString.lowercased())@example.invalid"
    let secondUser = try await second.createUser(withEmail: secondEmail, password: UUID().uuidString).user
    try await secondUser.sendEmailVerification()
    try await second.applyActionCode(verificationCode(for: secondEmail))
    try await secondUser.reload()
    let secondVerified = secondUser.isEmailVerified
    #expect(secondVerified)
    _ = try await secondUser.getIDToken(forcingRefresh: true)
    try auth.updateCurrentUser(secondUser, byForce: false, savingToDisk: false)
    let secondRoot = db.collection("users").document(secondUser.uid)
    try await logDose(in: secondRoot, time: "08:00")

    let session = Auth(app: app, keychainStorageProvider: EphemeralKeychain())
    session.useEmulator(withHost: "127.0.0.1", port: 19699)
    let user = try await session.createUser(withEmail: email, password: password).user
    try auth.updateCurrentUser(user, byForce: false, savingToDisk: false)
    defer { try? auth.updateCurrentUser(nil, byForce: false, savingToDisk: false) }
    let uid = user.uid
    let initiallyVerified = user.isEmailVerified
    #expect(!initiallyVerified)
    #expect(throws: TrackerError.noAccount) {
        _ = try FirebaseBackend(auth: auth, db: db, storage: storage, uid: uid, bucket: bucket)
    }
    try await user.sendEmailVerification()
    try await session.applyActionCode(verificationCode(for: email))
    try await user.reload()
    let nowVerified = user.isEmailVerified
    #expect(nowVerified)
    _ = try await user.getIDToken(forcingRefresh: true)
    let backend = try FirebaseBackend(auth: auth, db: db, storage: storage, uid: uid, bucket: bucket)
    let codec = CloudCodec(owner: user.uid, bucket: bucket)
    let root = db.collection("users").document(user.uid)
    let category = Category(name: "Regular", color: "#2563EB")
    let record = Prescription(name: "Test pack", packSize: 14, dailyDose: 0.5, startDate: Day(),
                              startSupply: 10, categoryID: category.id)
    let ref = root.collection("prescriptions").document(record.id)
    let delivery = Delivery(date: Day(), quantity: 14)
    let other = Delivery(date: Day(), quantity: 14)
    _ = try await backend.commit(.category(before: nil, after: category), jpeg: nil)
    _ = try await backend.commit(.create(record), jpeg: nil)
    async let one = backend.commit(.deliver(record.id, delivery), jpeg: nil)
    async let two = backend.commit(.deliver(record.id, other), jpeg: nil)
    _ = try await (one, two)
    _ = try await backend.commit(.create(record), jpeg: nil)
    _ = try await backend.commit(.deliver(record.id, delivery), jpeg: nil)
    _ = try await backend.commit(.edit(record.id, .notes(from: "", to: "A note")), jpeg: nil)
    _ = try await backend.commit(.edit(record.id, .thresholds(from: nil, to: [8, 4])), jpeg: nil)
    _ = try await backend.commit(.edit(record.id, .buffer(from: 10, to: 2)), jpeg: nil)
    let schedule = [DoseChange(effectiveDate: record.startDate.adding(7), dailyDose: 0.25)]
    _ = try await backend.commit(.edit(record.id, .doseChanges(from: nil, to: schedule)), jpeg: nil)
    let scheduled = try await ref.getDocument(source: .server)
    #expect(try codec.prescription(id: record.id, data: #require(scheduled.data())).doseChanges == schedule)
    _ = try await backend.commit(.edit(record.id, .doseChanges(from: schedule, to: nil)), jpeg: nil)
    let order = PurchaseOrder(date: record.startDate, logCount: 0)
    _ = try await backend.commit(.edit(record.id, .order(from: nil, to: order)), jpeg: nil)
    _ = try await backend.commit(.edit(record.id, .order(from: order, to: nil)), jpeg: nil)
    _ = try await backend.commit(.defaults(before: [10], after: [7, 2]), jpeg: nil)
    _ = try await backend.commit(.deleteCategory(category.id), jpeg: nil)
    let reflected = try await backend.readCreatedRecord(for: .create(record))
    guard case .create(let latest) = reflected else { throw TrackerError.missing }
    #expect(latest.deliveries.count == 2)
    let stored = try await ref.getDocument(source: .server)
    let decoded = try codec.prescription(id: stored.documentID, data: #require(stored.data()))
    #expect(decoded.doseChanges == nil)
    #expect(decoded.categoryID == nil)
    #expect(decoded.notes == "A note")
    let pause = decoded.toggleTracking(on: record.startDate)
    _ = try await backend.commit(pause, jpeg: nil)
    _ = try await backend.commit(pause, jpeg: nil)
    let snapshot = try await ref.getDocument(source: .server)
    let paused = try codec.prescription(id: record.id, data: #require(snapshot.data()))
    #expect(paused.isPaused && paused.deliveries == decoded.deliveries && paused.notes == decoded.notes)
    _ = try await backend.commit(paused.toggleTracking(on: record.startDate), jpeg: nil)
    #expect(decoded.bufferDays == 2 && decoded.thresholds == [8, 4])
    #expect(Set(decoded.deliveries.map(\.id)) == [delivery.id, other.id])
    do {
        _ = try await backend.commit(.edit(record.id, .notes(from: "stale", to: "overwrite")), jpeg: nil)
        Issue.record("A stale note replaced another client's update")
    } catch TransferError.rejected(let error) {
        #expect(error == .conflict)
    }
    do {
        _ = try await backend.commit(.remove(record), jpeg: nil)
        Issue.record("An old deletion removed newer deliveries")
    } catch TransferError.rejected(let error) {
        #expect(error == .conflict)
    }
    let fix = DeliveryCorrection(deliveryID: other.id, date: other.date.adding(-1), quantity: 7)
    let correct = Change.correct(record.id, from: other, fix)
    _ = try await backend.commit(correct, jpeg: nil)
    _ = try await backend.commit(correct, jpeg: nil)
    _ = try await backend.commit(.correct(record.id, from: delivery, .removing(delivery)), jpeg: nil)
    do {
        _ = try await backend.commit(.correct(record.id, from: other, .removing(other)), jpeg: nil)
        Issue.record("A stale correction replaced a newer one")
    } catch TransferError.rejected(let error) {
        #expect(error == .conflict)
    }
    let amended = try await ref.getDocument(source: .server)
    let result = try codec.prescription(id: record.id, data: #require(amended.data()))
    #expect(result.pauseLog == [record.startDate, record.startDate])
    #expect(result.deliveries == decoded.deliveries)
    #expect(result.corrections.count == 2)
    #expect(result.received == [Delivery(id: other.id, date: fix.date, quantity: 7)])
    let photo = PackPhoto()
    let bytes = Data([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9])
    let attached = try await backend.commit(.attach(record.id, photo), jpeg: bytes)
    guard case .attach(_, let saved) = attached else { throw TrackerError.invalidPhoto }
    let downloaded = try await backend.photo(saved, prescriptionID: record.id)
    #expect(downloaded == bytes)
    _ = try await backend.commit(.detach(record.id, saved), jpeg: nil)
    _ = try await backend.commit(.cleanup(record.id, [saved.id]), jpeg: nil)
    _ = try await backend.commit(.cleanup(record.id, [saved.id]), jpeg: nil)
    _ = try await backend.commit(.attach(record.id, PackPhoto()), jpeg: bytes)
    let external = "https://example.invalid/unmanaged"
    try await ref.updateData(["photoUrls": FieldValue.arrayUnion([external])])
    let additional = try await backend.commit(.attach(record.id, PackPhoto()), jpeg: bytes)
    guard case .attach(_, let additionalPhoto) = additional else { throw TrackerError.invalidPhoto }
    _ = try await backend.commit(.detach(record.id, additionalPhoto), jpeg: nil)
    _ = try await backend.commit(.cleanup(record.id, [additionalPhoto.id]), jpeg: nil)
    let snapshots = try await ref.getDocument(source: .server)
    let updated = try codec.prescription(id: record.id, data: #require(snapshots.data()))
    #expect(updated.photos.count == 2)
    #expect(updated.photos.last?.unavailable == true)
    #expect(updated.photos.last?.remoteURL == external)
    let another = Prescription(name: "Delete this", packSize: 20, dailyDose: 1, startDate: Day(), startSupply: 5)
    _ = try await backend.commit(.create(another), jpeg: nil)
    _ = try await backend.commit(.remove(another), jpeg: nil)
    try await logDose(in: root, time: "08:00")
    try await logDose(in: root, time: "12:00")
    let skipped = try await backend.deleteAllData()
    #expect(skipped == 1)
    for collection in ["settings", "prescriptions", "categories", "doseLogs"] {
        let docs = try await root.collection(collection).getDocuments(source: .server)
        #expect(docs.isEmpty)
    }
    // Simulate a web write after the deletion pass, before the final server reads.
    do {
        _ = try await backend.deleteAllData {
            try await logDose(in: root, time: "18:00")
        }
        Issue.record("Account cleanup succeeded with a late dose log")
    } catch let error as TrackerError {
        #expect(error == .conflict)
    }
    try await user.reload()
    #expect(session.currentUser?.uid == uid)
    try await backend.deleteAllData()
    let remaining = try await root.collection("doseLogs").getDocuments(source: .server)
    #expect(remaining.isEmpty)

    // A request can lose its session before the auth listener stops this
    // backend. It must not turn an unsent operation into a permanent failure.
    try auth.updateCurrentUser(nil, byForce: false, savingToDisk: false)
    do {
        _ = try await backend.commit(.defaults(before: [10], after: [3]), jpeg: nil)
        Issue.record("A signed-out session committed a change")
    } catch TransferError.offline { }
    try await user.delete()
    #expect(session.currentUser == nil)

    try auth.updateCurrentUser(secondUser, byForce: false, savingToDisk: false)
    let preserved = try await secondRoot.collection("doseLogs").getDocuments(source: .server)
    #expect(preserved.documents.map(\.documentID) == ["pack_2026-04-03_0800"])
    try await secondUser.delete()
}
