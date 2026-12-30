import Foundation
@preconcurrency import FirebaseAuth
@preconcurrency import FirebaseCore
@preconcurrency import FirebaseFirestore
@preconcurrency import FirebaseStorage

@MainActor
final class FirebaseBackend: AccountBackend {
    private let auth: Auth
    private let db: Firestore
    private let storage: Storage
    private let codec: CloudCodec
    private let user: DocumentReference
    private var prescriptions: CollectionReference { user.collection("prescriptions") }
    private var categories: CollectionReference { user.collection("categories") }
    private var settings: DocumentReference { user.collection("settings").document("email") }
    private var listeners: [ListenerRegistration] = []

    init(auth: Auth, db: Firestore, storage: Storage, uid: String, bucket: String) throws {
        guard Input.safeID(uid), let owner = auth.currentUser, owner.uid == uid, owner.isEmailVerified,
              !bucket.isEmpty else { throw TrackerError.noAccount }
        self.auth = auth
        self.db = db
        self.storage = storage
        codec = CloudCodec(owner: uid, bucket: bucket)
        user = db.collection("users").document(uid)
    }

    private var currentOwner: User? {
        guard let owner = auth.currentUser, owner.uid == codec.owner, owner.isEmailVerified else { return nil }
        return owner
    }

    private func requireOwner() throws {
        try Task.checkCancellation()
        guard currentOwner != nil else { throw TrackerError.noAccount }
    }

    func stop() {
        for listener in listeners { listener.remove() }
        listeners.removeAll()
    }

    func listen(_ receive: @escaping @MainActor (RemoteEvent) -> Void) {
        stop()
        let codec = self.codec
        for (collection, feed) in [(prescriptions, Feed.prescriptions), (categories, Feed.categories)] {
            listeners.append(collection.addSnapshotListener(includeMetadataChanges: true) { snapshot, _ in
                let event: RemoteEvent
                if let snapshot {
                    guard !snapshot.metadata.hasPendingWrites else { return }
                    if snapshot.metadata.isFromCache {
                        event = .cache(feed)
                    } else if feed == .prescriptions {
                        let items = snapshot.documents.compactMap { try? codec.prescription(id: $0.documentID, data: $0.data()) }
                        event = .prescriptions(items, invalid: snapshot.count - items.count)
                    } else {
                        let items = snapshot.documents.compactMap { try? codec.category(id: $0.documentID, data: $0.data()) }
                        event = .categories(items, invalid: snapshot.count - items.count)
                    }
                } else {
                    event = .failed(feed)
                }
                Task { @MainActor in receive(event) }
            })
        }
        listeners.append(settings.addSnapshotListener(includeMetadataChanges: true) { snapshot, _ in
            let event: RemoteEvent
            if let snapshot {
                guard !snapshot.metadata.hasPendingWrites else { return }
                event = snapshot.metadata.isFromCache ? .cache(.defaults) :
                    .defaults(codec.offsets(snapshot.data()?["defaultEmailThresholds"]) ?? Thresholds.fallback)
            } else {
                event = .failed(.defaults)
            }
            Task { @MainActor in receive(event) }
        })
    }

    func commit(_ change: Change, jpeg: Data?) async throws -> Change {
        do {
            try requireOwner()
            switch change {
            case .cleanup(let id, let files):
                let current = try await prescriptions.document(id).getDocument(source: .server)
                let linked = try codec.photos(current.data() ?? [:], id: id)
                for name in files where !linked.contains(where: { $0.id == name }) {
                    try await deletePhoto(id, name)
                }
                return change
            case .deleteCategory(let id):
                try await deleteCategory(id)
                return change
            case .attach(let id, let photo):
                let uploaded = try await upload(photo, for: id, jpeg: jpeg)
                let result = Change.attach(id, uploaded)
                try await write(result)
                return result
            default:
                try await write(change)
                return change
            }
        } catch let error as TrackerError {
            // Auth callbacks and failed requests can arrive in either order.
            // Keep a revoked session's operation retryable for the next sign-in.
            if error == .noAccount || currentOwner == nil { throw TransferError.offline }
            throw TransferError.rejected(error)
        } catch {
            let value = error as NSError
            guard let owner = currentOwner else { throw TransferError.offline }
            if (value.domain == FirestoreErrorDomain && [7, 16].contains(value.code)) ||
                (value.domain == StorageErrorDomain && [StorageErrorCode.unauthenticated.rawValue,
                                                        StorageErrorCode.unauthorized.rawValue].contains(value.code)) {
                // Separate revoked credentials from a genuine rules rejection.
                do { _ = try await owner.getIDToken(forcingRefresh: true) }
                catch { throw TransferError.offline }
                guard currentOwner != nil else { throw TransferError.offline }
            }
            if value.domain == Self.validationDomain {
                throw TransferError.rejected(TrackerError(value.localizedDescription))
            }
            if Self.isTransient(value) {
                throw TransferError.offline
            }
            throw TransferError.rejected(TrackerError("The server couldn’t save this change. Check your account and try again."))
        }
    }

    nonisolated static func isTransient(_ error: NSError) -> Bool {
        if error.domain == NSURLErrorDomain { return true }
        if error.domain == AuthErrors.domain { return error.code == AuthErrorCode.networkError.rawValue }
        if error.domain == FirestoreErrorDomain { return [4, 10, 14].contains(error.code) }
        guard error.domain == StorageErrorDomain else { return false }
        let underlying = error.userInfo[NSUnderlyingErrorKey] as? NSError
        if underlying?.domain == AuthErrors.domain && underlying?.code == AuthErrorCode.networkError.rawValue {
            return true
        }
        if error.code == StorageErrorCode.retryLimitExceeded.rawValue ||
            underlying?.domain == NSURLErrorDomain ||
            error.userInfo["ResponseErrorDomain"] as? String == NSURLErrorDomain { return true }
        let status = error.userInfo["ResponseErrorCode"] as? Int ?? underlying?.code ?? 0
        return [408, 429].contains(status) || (500...599).contains(status)
    }

    func readCreatedRecord(for change: Change) async throws -> Change? {
        try requireOwner()
        switch change {
        case .create(let original):
            let snapshot = try await prescriptions.document(original.id).getDocument(source: .server)
            guard let data = snapshot.data() else { return nil }
            return .create(try codec.prescription(id: original.id, data: data))
        case .category(before: nil, after: let original):
            let snapshot = try await categories.document(original.id).getDocument(source: .server)
            guard let data = snapshot.data() else { return nil }
            return .category(before: nil, after: try codec.category(id: original.id, data: data))
        default: return nil
        }
    }

    private static let validationDomain = "Prescriptions.Change"
    private func transaction(_ action: @escaping @Sendable (Transaction) throws -> Void) async throws {
        try requireOwner()
        let domain = Self.validationDomain
        _ = try await db.runTransaction { @Sendable transaction, errorPointer in
            do {
                try action(transaction)
            } catch let error as TrackerError {
                errorPointer?.pointee = NSError(domain: domain, code: 1,
                                               userInfo: [NSLocalizedDescriptionKey: error.message])
            } catch {
                errorPointer?.pointee = error as NSError
            }
            return nil
        }
    }

    private func write(_ change: Change) async throws {
        let codec = self.codec
        let root = user
        try await transaction { tx in
            let prescriptions = root.collection("prescriptions")
            let categories = root.collection("categories")
            switch change {
            case .create(let record):
                let ref = prescriptions.document(record.id)
                let existing = try tx.getDocument(ref)
                if let data = existing.data() {
                    guard let created = data["createdAt"] as? Timestamp,
                          abs(created.dateValue().timeIntervalSince(record.createdAt)) < 0.001 else {
                        throw TrackerError.conflict
                    }
                    return
                }
                if let category = record.categoryID {
                    guard try tx.getDocument(categories.document(category)).exists else { throw TrackerError.conflict }
                }
                tx.setData(try codec.newPrescription(record), forDocument: ref)
            case .defaults(let before, let after):
                let ref = root.collection("settings").document("email")
                let data = try tx.getDocument(ref).data()
                let current = codec.offsets(data?["defaultEmailThresholds"]) ?? Thresholds.fallback
                guard current == before || current == after else { throw TrackerError.conflict }
                tx.setData(["defaultEmailThresholds": after], forDocument: ref, merge: true)
            case .category(let before, let after):
                let ref = categories.document(after.id)
                let existing = try tx.getDocument(ref)
                var payload: [String: Any] = ["name": after.name, "color": after.color]
                if let data = existing.data() {
                    let current = try codec.category(id: after.id, data: data)
                    if current.name == after.name && current.color == after.color { return }
                    guard current.name == before?.name && current.color == before?.color else { throw TrackerError.conflict }
                    tx.updateData(payload, forDocument: ref)
                } else {
                    guard before == nil else { throw TrackerError.missing }
                    payload["createdAt"] = Timestamp(date: after.createdAt)
                    tx.setData(payload, forDocument: ref)
                }
            case .remove(let previous):
                let ref = prescriptions.document(previous.id)
                guard let data = try tx.getDocument(ref).data() else { return }
                let current = try codec.prescription(id: previous.id, data: data)
                guard current.matchesForDeletion(previous) else { throw TrackerError.conflict }
                tx.deleteDocument(ref)
            case .deliver(let id, _), .correct(let id, _, _), .edit(let id, _), .attach(let id, _), .detach(let id, _):
                let ref = prescriptions.document(id)
                guard let data = try tx.getDocument(ref).data() else { throw TrackerError.missing }
                let current = try codec.prescription(id: id, data: data)
                var state = Library(prescriptions: [current])
                try state.apply(change, checkConflict: true)
                let updated = state.prescriptions[0]
                if current == updated { return }
                switch change {
                case .edit(_, let field):
                    if case .category(_, let category?) = field {
                        guard try tx.getDocument(categories.document(category)).exists else { throw TrackerError.conflict }
                    }
                    tx.updateData(codec.edit(field), forDocument: ref)
                case .deliver(_, let delivery):
                    tx.updateData(["supplyLog": FieldValue.arrayUnion([codec.delivery(delivery)])], forDocument: ref)
                case .correct(_, _, let correction):
                    tx.updateData(["supplyCorrections": FieldValue.arrayUnion([codec.correction(correction)])],
                                  forDocument: ref)
                case .attach, .detach:
                    let urls = updated.photos.compactMap(\.remoteURL)
                    guard urls.count == updated.photos.count else { throw TrackerError.invalidPhoto }
                    tx.updateData(["photoUrls": urls], forDocument: ref)
                default: throw TrackerError.invalidData
                }
            case .deleteCategory, .cleanup: throw TrackerError.invalidData
            }
        }
    }

    private func deleteCategory(_ id: String) async throws {
        // Delete first, so a concurrent iOS assignment transaction cannot attach
        // a now-deleted category while its old references are being cleared.
        let ref = categories.document(id)
        try await transaction { tx in
            if try tx.getDocument(ref).exists { tx.deleteDocument(ref) }
        }
        let linked = try await prescriptions.whereField("categoryId", isEqualTo: id).getDocuments(source: .server)
        for doc in linked.documents {
            let reference = doc.reference
            try await transaction { tx in
                if try tx.getDocument(reference).data()?["categoryId"] as? String == id {
                    tx.updateData(["categoryId": FieldValue.delete()], forDocument: reference)
                }
            }
        }
    }

    private func file(_ id: String, _ name: String) throws -> StorageReference {
        try requireOwner()
        guard Input.safeID(id), Input.safeID(name) else { throw TrackerError.invalidPhoto }
        return storage.reference().child("prescriptions/\(codec.owner)/\(id)/\(name)")
    }

    private func upload(_ photo: PackPhoto, for id: String, jpeg: Data?) async throws -> PackPhoto {
        guard let jpeg, !jpeg.isEmpty, jpeg.count < PackPhoto.byteLimit else { throw TrackerError.invalidPhoto }
        let ref = try file(id, photo.id)
        let current = try await prescriptions.document(id).getDocument(source: .server)
        guard let data = current.data() else { throw TrackerError.missing }
        let existing = try codec.photos(data, id: id)
        if let already = existing.first(where: { $0.id == photo.id }) { return already }
        guard existing.count < PackPhoto.limit else { throw TrackerError.tooManyPhotos }
        try requireOwner()
        let metadata = StorageMetadata()
        metadata.contentType = "image/jpeg"
        metadata.cacheControl = "private, no-store"
        _ = try await ref.putDataAsync(jpeg, metadata: metadata)
        try requireOwner()
        var url = try await ref.downloadURL().absoluteString
        #if os(macOS)
        // Only the test target uses a loopback emulator. Exercise the same URL
        // shape as production while all object I/O still uses its local SDK.
        if codec.bucket == "demo-prescriptions.appspot.com" {
            url = url.replacingOccurrences(of: "http://127.0.0.1:19619/", with: "https://firebasestorage.googleapis.com/",
                                           options: .anchored)
        }
        #endif
        return try .remote(url, bucket: codec.bucket, owner: codec.owner, prescription: id)
    }

    func photo(_ photo: PackPhoto, prescriptionID: String) async throws -> Data {
        guard let url = photo.remoteURL, try PackPhoto.remote(url, bucket: codec.bucket, owner: codec.owner,
                                                             prescription: prescriptionID) == photo else {
            throw TrackerError.invalidPhoto
        }
        return try await file(prescriptionID, photo.id).data(maxSize: Int64(PackPhoto.byteLimit))
    }

    private func deletePhoto(_ id: String, _ name: String) async throws {
        do { try await file(id, name).delete() }
        catch let error as NSError where error.domain == StorageErrorDomain &&
            error.code == StorageErrorCode.objectNotFound.rawValue { return }
    }

    @discardableResult
    func deleteAllData() async throws -> Int {
        try await deleteAllData(beforeVerification: {})
    }

    func deleteAllData(beforeVerification: () async throws -> Void) async throws -> Int {
        var skipped = 0
        try requireOwner()
        // List from the server, including records that an older schema cannot decode.
        // Keep the documents until every linked object has been removed for a safe retry.
        let records = try await prescriptions.getDocuments(source: .server)
        let collections = [categories, user.collection("settings"), user.collection("doseLogs")]
        var documents = [DocumentReference]()
        for collection in collections {
            try requireOwner()
            let snapshot = try await collection.getDocuments(source: .server)
            documents.append(contentsOf: snapshot.documents.map(\.reference))
        }
        for document in records.documents {
            let raw = document.data()["photoUrls"]
            let entries = (raw as? [Any]) ?? (raw == nil ? [] : [raw as Any])
            var deleted = Set<String>()
            for entry in entries {
                guard let value = entry as? String,
                      let photo = try? PackPhoto.remote(value, bucket: codec.bucket, owner: codec.owner,
                                                       prescription: document.documentID) else {
                    skipped += 1
                    continue
                }
                if deleted.insert(photo.id).inserted { try await deletePhoto(document.documentID, photo.id) }
            }
            let ref = document.reference
            try await transaction { tx in
                let current = try tx.getDocument(ref).data()
                guard let current else { return }
                guard NSDictionary(dictionary: current).isEqual(to: document.data()) else {
                    throw TrackerError.conflict
                }
                tx.deleteDocument(ref)
            }
        }
        for document in documents {
            try requireOwner()
            try await document.delete()
        }
        try await beforeVerification()
        for collection in [prescriptions] + collections {
            try requireOwner()
            guard try await collection.limit(to: 1).getDocuments(source: .server).isEmpty else {
                throw TrackerError.conflict
            }
        }
        return skipped
    }
}
