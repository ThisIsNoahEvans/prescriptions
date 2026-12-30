import Foundation

/// Each remote edit touches one field allowed by the deployed rules. The prior
/// value guards against overwriting a newer edit after a long time offline.
enum FieldEdit: Codable, Equatable, Sendable {
    case notes(from: String, to: String)
    case category(from: String?, to: String?)
    case doseChanges(from: [DoseChange]?, to: [DoseChange]?)
    case thresholds(from: [Int]?, to: [Int]?)
    case expiryDate(from: Day?, to: Day?)
    case renewalDate(from: Day?, to: Day?)
    case tabletIcon(from: TabletIcon?, to: TabletIcon?)
    case buffer(from: Int, to: Int)
    case tracking(from: [Day]?, on: Day)
    case order(from: PurchaseOrder?, to: PurchaseOrder?)

    func apply(to record: inout Prescription, checkConflict: Bool) throws {
        func assign<T: Equatable>(_ value: inout T, _ before: T, _ after: T) throws {
            if checkConflict && value != before && value != after { throw TrackerError.conflict }
            value = after
        }
        switch self {
        case .notes(let before, let after): try assign(&record.notes, before, after)
        case .category(let before, let after): try assign(&record.categoryID, before, after)
        case .doseChanges(let before, let after): try assign(&record.doseChanges, before, after)
        case .thresholds(let before, let after): try assign(&record.thresholds, before, after)
        case .expiryDate(let before, let after): try assign(&record.expiryDate, before, after)
        case .renewalDate(let before, let after): try assign(&record.renewalDate, before, after)
        case .tabletIcon(let before, let after): try assign(&record.tabletIcon, before, after)
        case .buffer(let before, let after): try assign(&record.bufferDays, before, after)
        case .tracking(let before, let date):
            try assign(&record.pauseLog, before, (before ?? []) + [date])
        case .order(let before, let after): try assign(&record.order, before, after)
        }
    }
}

enum Change: Codable, Equatable, Sendable {
    case create(Prescription)
    case edit(String, FieldEdit)
    case deliver(String, Delivery)
    /// `from` is the delivery the person was looking at when they changed it.
    case correct(String, from: Delivery, DeliveryCorrection)
    case attach(String, PackPhoto)
    case detach(String, PackPhoto)
    case remove(Prescription)
    case category(before: Category?, after: Category)
    case deleteCategory(String)
    case defaults(before: [Int], after: [Int])
    case cleanup(String, [String])

    var title: String {
        switch self {
        case .create: "Add prescription"
        case .edit(_, .tracking(let log, _)): (log?.count ?? 0) % 2 == 0 ? "Pause tracking" : "Resume tracking"
        case .edit(_, .order(_, let order)): order == nil ? "Cancel order" : "Mark as ordered"
        case .edit: "Edit prescription"
        case .deliver: "Log delivery"
        case .correct(_, _, let correction): correction.quantity == 0 ? "Remove delivery" : "Correct delivery"
        case .attach: "Upload photo"
        case .detach: "Remove photo"
        case .remove: "Delete prescription"
        case .category: "Save category"
        case .deleteCategory: "Delete category"
        case .defaults: "Save reminder settings"
        case .cleanup: "Remove unlinked photos"
        }
    }

    func description(in library: Library) -> String {
        let label: String?
        switch self {
        case .create(let record), .remove(let record): label = record.name
        case .edit(let id, _), .attach(let id, _), .detach(let id, _):
            label = library.prescription(id)?.name
        case .deliver(let id, let delivery):
            label = [library.prescription(id)?.name, "\(delivery.quantity) tablets", delivery.date.full]
                .compactMap { $0 }.joined(separator: " · ")
        case .correct(let id, let before, let correction):
            let entry = correction.delivery ?? before
            label = [library.prescription(id)?.name, "\(entry.quantity) tablets", entry.date.full]
                .compactMap { $0 }.joined(separator: " · ")
        case .category(_, let after): label = after.name
        case .deleteCategory(let id): label = library.category(id)?.name
        case .defaults, .cleanup: label = nil
        }
        return label.map { "\(title) · \($0)" } ?? title
    }

    var cleanupAfterCommit: Change? {
        switch self {
        case .detach(let id, let photo) where !photo.unavailable: .cleanup(id, [photo.id])
        case .remove(let previous):
            previous.photos.allSatisfy(\.unavailable) ? nil :
                .cleanup(previous.id, previous.photos.filter { !$0.unavailable }.map(\.id))
        default: nil
        }
    }

    // For a create, a fresh snapshot where the document is absent may be a
    // later deletion. Other edits only need to compare the affected record.
    func affectedRecordChanged(from old: Library, to new: Library) -> Bool {
        switch self {
        case .create, .category(before: nil, after: _): return true
        case .edit(let id, _), .deliver(let id, _), .correct(let id, _, _), .attach(let id, _), .detach(let id, _):
            return old.prescription(id) != new.prescription(id)
        case .remove(let previous): return old.prescription(previous.id) != new.prescription(previous.id)
        case .category(_, let category): return old.category(category.id) != new.category(category.id)
        case .deleteCategory(let id): return old.category(id) != new.category(id)
        case .defaults: return old.defaults != new.defaults
        case .cleanup: return false
        }
    }

    func isMissingCreate(in library: Library) -> Bool {
        switch self {
        case .create(let record): library.prescription(record.id) == nil
        case .category(before: nil, after: let item): library.category(item.id) == nil
        default: false
        }
    }

    var feed: Feed {
        switch self {
        case .category, .deleteCategory: .categories
        case .defaults: .defaults
        default: .prescriptions
        }
    }
}

extension Prescription {
    func toggleTracking(on today: Day) -> Change {
        let date = max(today, pauseLog?.last ?? today)
        return .edit(id, .tracking(from: pauseLog, on: date))
    }

    // Compare the whole revision that the person confirmed. A locally queued
    // image can gain a download URL and Firestore truncates sub-microseconds.
    func matchesForDeletion(_ previous: Prescription) -> Bool {
        guard abs(createdAt.timeIntervalSince(previous.createdAt)) < 0.001,
              photos.map(\.id) == previous.photos.map(\.id),
              photos.filter(\.unavailable) == previous.photos.filter(\.unavailable) else { return false }
        var normalised = self
        normalised.createdAt = previous.createdAt
        normalised.photos = previous.photos
        return normalised == previous
    }
}

extension Library {
    /// Idempotent for listener echoes and retries. Preserve independent web changes.
    mutating func apply(_ change: Change, checkConflict: Bool = false) throws {
        switch change {
        case .create(let record):
            try record.validate()
            if prescription(record.id) == nil { prescriptions.append(record) }
        case .remove(let previous):
            if checkConflict, let current = prescription(previous.id), !current.matchesForDeletion(previous) {
                throw TrackerError.conflict
            }
            prescriptions.removeAll { $0.id == previous.id }
        case .category(let before, let after):
            try after.validate()
            if let index = categories.firstIndex(where: { $0.id == after.id }) {
                let current = categories[index]
                if checkConflict && current != before && current != after { throw TrackerError.conflict }
                categories[index] = after
            } else if checkConflict && before != nil {
                throw TrackerError.missing
            } else {
                categories.append(after)
            }
        case .deleteCategory(let id):
            categories.removeAll { $0.id == id }
            for i in prescriptions.indices where prescriptions[i].categoryID == id {
                prescriptions[i].categoryID = nil
            }
        case .defaults(let before, let after):
            guard Thresholds.cleaned(after) == after else { throw TrackerError.invalidData }
            if checkConflict && defaults != before && defaults != after { throw TrackerError.conflict }
            defaults = after
        case .cleanup: break
        case .edit(let id, _), .deliver(let id, _), .correct(let id, _, _), .attach(let id, _), .detach(let id, _):
            guard let index = prescriptions.firstIndex(where: { $0.id == id }) else { throw TrackerError.missing }
            var record = prescriptions[index]
            switch change {
            case .edit(_, let edit): try edit.apply(to: &record, checkConflict: checkConflict)
            case .deliver(_, let delivery):
                if let old = record.deliveries.first(where: { $0.id == delivery.id }) {
                    guard old == delivery else { throw TrackerError.conflict }
                } else {
                    record.deliveries.append(delivery)
                }
            case .correct(_, let before, let correction):
                guard !record.corrections.contains(where: { $0.id == correction.id }) else { break }
                guard let entry = record.history.first(where: { $0.id == correction.deliveryID }) else {
                    throw TrackerError.missing
                }
                if entry.current == correction.delivery { break }
                if checkConflict && entry.current != before { throw TrackerError.conflict }
                record.corrections.append(correction)
            case .attach(_, let photo):
                if let i = record.photos.firstIndex(where: { $0.id == photo.id }) {
                    if photo.remoteURL != nil { record.photos[i] = photo }
                } else {
                    guard record.photos.count < PackPhoto.limit else { throw TrackerError.tooManyPhotos }
                    record.photos.append(photo)
                }
            case .detach(_, let photo):
                if let index = record.photos.firstIndex(where: { $0.id == photo.id }) {
                    guard !photo.unavailable || record.photos[index].remoteURL == photo.remoteURL else {
                        throw TrackerError.conflict
                    }
                    record.photos.remove(at: index)
                }
            default: break
            }
            try record.validate()
            prescriptions[index] = record
        }
    }
}

struct Pending: Identifiable, Equatable, Codable, Sendable {
    var id = UUID()
    var change: Change
    var attempted = false
    var failure: String?
}

struct Journal: Codable, Equatable, Sendable {
    var confirmed = Library()
    var pending: [Pending] = []
    var cleanups: [Pending] = []
    var reminders = ReminderSettings()
    var lastSync: Date?
    var hasPrescriptionsSnapshot = false

    var visible: Library {
        var result = confirmed
        for item in pending {
            // Neither a rejected change nor the edits queued behind it are reliable.
            if item.failure != nil { break }
            // A concurrently deleted item is absent from the list. Its queued edit
            // remains in the journal until the server resolves it or reports a conflict.
            try? result.apply(item.change)
        }
        return result
    }

    mutating func enqueue(_ changes: [Change], cloud: Bool) throws {
        var result = visible
        for change in changes {
            try result.apply(change, checkConflict: true)
        }
        if cloud {
            // Recovery can put a held dependency behind ready work. An edit
            // accepted against the visible library belongs in the ready group.
            let index = pending.firstIndex { $0.failure != nil } ?? pending.endIndex
            pending.insert(contentsOf: changes.map { Pending(change: $0) }, at: index)
        } else {
            confirmed = result
        }
    }

    mutating func acknowledge(_ id: UUID, applied: Change, snapshotAdvanced: Bool = false) throws {
        guard pending.first?.id == id else { return }
        // Deliveries and corrections are append-only. The server's acknowledgement
        // proves this specific ID was committed, even if an unrelated snapshot
        // arrived during the transaction. Apply once, without recreating a
        // deleted record.
        if case .deliver = applied {
            do { try confirmed.apply(applied, checkConflict: true) }
            catch let error as TrackerError where error == .missing { }
        } else if case .correct = applied {
            // The server already checked for a conflict.
            do { try confirmed.apply(applied) }
            catch let error as TrackerError where error == .missing { }
        } else if !snapshotAdvanced {
            do {
                try confirmed.apply(applied, checkConflict: true)
            } catch let error as TrackerError where error == .missing || error == .conflict {
                // The next server snapshot resolves edits made while offline.
            }
        }
        pending.removeFirst()
        if let cleanup = applied.cleanupAfterCommit {
            cleanups.append(Pending(change: cleanup))
        }
        lastSync = .now
    }

    /// Drop only the operation the user confirmed. Replay valid entries in
    /// order and hold any whose original values or records no longer exist.
    /// A failed create can have photos or deliveries waiting behind it.
    mutating func discardFailure(_ id: UUID) throws {
        guard let failed = pending.first, failed.id == id, failed.failure != nil else {
            throw TrackerError.conflict
        }
        pending.removeFirst()
        scheduleCleanup(for: [failed])

        var state = confirmed
        var ready = [Pending]()
        var held = [Pending]()
        for var item in pending {
            do {
                if item.failure != nil { held.append(item); continue }
                // A missing new category cannot be assigned, even if the
                // prescription is otherwise valid. Keep the change for review.
                switch item.change {
                case .create(let record):
                    if let id = record.categoryID, state.category(id) == nil { throw TrackerError.missing }
                case .edit(_, .category(_, let id?)):
                    if state.category(id) == nil { throw TrackerError.missing }
                default: break
                }
                try state.apply(item.change, checkConflict: true)
                ready.append(item)
            } catch {
                item.failure = "This change depends on a record or value that is no longer available. Review it before retrying."
                held.append(item)
            }
        }
        pending = ready + held
    }

    mutating func discardEdits() {
        scheduleCleanup(for: pending)
        pending.removeAll()
    }

    private mutating func scheduleCleanup(for discarded: [Pending]) {
        // Storage and Firestore aren't one transaction. Only delete abandoned
        // uploads after the remote has confirmed that their paths are unlinked.
        cleanups += discarded.compactMap { item in
            guard item.attempted else { return nil }
            if case .attach(let id, let photo) = item.change {
                return Pending(change: .cleanup(id, [photo.id]))
            }
            return item.change.cleanupAfterCommit.map { Pending(change: $0) }
        }
    }

    var neededFiles: Set<String> {
        var ids = Set(confirmed.prescriptions.flatMap(\.photos).filter { $0.remoteURL == nil }.map(\.id))
        for entry in pending {
            if case .attach(_, let photo) = entry.change { ids.insert(photo.id) }
        }
        return ids
    }
}
