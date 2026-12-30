import Foundation

struct TrackerError: LocalizedError, Equatable, Sendable {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }

    static let missing = Self("This record is no longer available. Refresh your prescriptions.")
    static let conflict = Self("This record changed on another device. Check the latest version before trying again.")
    static let invalidPhoto = Self("This photo does not belong to this prescription or is no longer available.")
    static let tooManyPhotos = Self("A prescription can have up to five photos.")
    static let noAccount = Self("Sign in again to continue.")
    static let invalidData = Self("Some saved data could not be read. Your records have not been replaced.")
    static let storage = Self("Couldn’t save on this device. Check the available space and try again.")
}

enum Input {
    static func tidy(_ value: String) -> String {
        value.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func decimal(_ value: String, locale: Locale = .current) -> Decimal? {
        let separator = locale.decimalSeparator ?? "."
        let text = tidy(value).replacingOccurrences(of: separator, with: ".")
        guard text.wholeMatch(of: /(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)/) != nil else { return nil }
        return Decimal(string: text, locale: Locale(identifier: "en_US_POSIX"))
    }

    static func whole(_ value: String) -> Int? {
        let text = tidy(value)
        guard text.wholeMatch(of: /[0-9]+/) != nil else { return nil }
        return Int(text)
    }

    static func safeID(_ value: String) -> Bool {
        !value.isEmpty && !value.contains("/") && !value.contains("\0") &&
            value != "." && value != ".." && value.utf8.count <= 1500
    }
}

enum Thresholds {
    static let fallback = [10]
    static let range = 1...3650

    static func cleaned(_ offsets: [Int]?) -> [Int]? {
        guard let offsets else { return nil }
        let valid = Set(offsets.filter(range.contains))
        return (1...10).contains(valid.count) ? valid.sorted(by: >) : nil
    }

    static func effective(_ custom: [Int]?, defaults: [Int]) -> [Int] {
        cleaned(custom) ?? cleaned(defaults) ?? fallback
    }
}

struct Category: Identifiable, Codable, Equatable, Sendable {
    var id = UUID().uuidString
    var name: String
    var color: String
    var createdAt = Date.now

    static let palette = [
        "#2563EB", "#059669", "#D97706", "#DC2626", "#7C3AED",
        "#DB2777", "#0891B2", "#65A30D", "#EA580C", "#4F46E5"
    ]

    func validate() throws {
        guard Input.safeID(id), !Input.tidy(name).isEmpty, name.count <= 100,
              color.wholeMatch(of: /#[0-9a-fA-F]{6}/) != nil else {
            throw TrackerError("Enter a category name of up to 100 characters and choose a colour.")
        }
    }
}

struct Delivery: Identifiable, Codable, Equatable, Sendable {
    static let quantityRange = 1...1_000_000
    var id = UUID().uuidString
    var date: Day
    var quantity: Int
}

/// The new date and quantity of a logged delivery. Quantity 0 removes it.
/// Corrections are appended and the last one for a delivery wins, so the log
/// keeps what was first entered. src/utils/deliveryCorrections.ts matches this.
struct DeliveryCorrection: Identifiable, Codable, Equatable, Sendable {
    var id = UUID().uuidString
    var deliveryID: String
    var date: Day
    var quantity: Int
    // Whole seconds survive the round trip through Firestore unchanged.
    var correctedAt = Date(timeIntervalSince1970: Date.now.timeIntervalSince1970.rounded(.down))

    /// The delivery as corrected, or nil if this removes it.
    var delivery: Delivery? {
        quantity == 0 ? nil : Delivery(id: deliveryID, date: date, quantity: quantity)
    }

    static func removing(_ delivery: Delivery) -> DeliveryCorrection {
        DeliveryCorrection(deliveryID: delivery.id, date: delivery.date, quantity: 0)
    }
}

/// One line of the delivery history: what was logged and what counts now.
struct DeliveryRecord: Identifiable, Equatable, Sendable {
    let original: Delivery
    let correction: DeliveryCorrection?
    var id: String { original.id }
    var removed: Bool { current == nil }
    var date: Day { correction?.date ?? original.date }

    /// Nil once the delivery has been removed.
    var current: Delivery? { correction.map(\.delivery) ?? original }
}

extension KeyedDecodingContainer {
    /// Libraries saved before corrections existed have no such key. The
    /// synthesised decoder of `Prescription` picks up this overload.
    func decode(_ type: [DeliveryCorrection].Type, forKey key: Key) throws -> [DeliveryCorrection] {
        try decodeIfPresent(type, forKey: key) ?? []
    }
}

struct PackPhoto: Identifiable, Codable, Equatable, Sendable {
    static let limit = 5
    static let byteLimit = 5 * 1024 * 1024
    var id = UUID().uuidString + ".jpg"
    var remoteURL: String?
    // An unavailable reference can be round-tripped, never used as an object path.
    var unavailable: Bool { !Input.safeID(id) }

    static func unavailable(_ value: String, index: Int) -> PackPhoto {
        PackPhoto(id: "unavailable/\(index)", remoteURL: value)
    }

    /// Never follow a free-form URL from a document. Read and delete via authenticated Storage.
    static func remote(_ value: String, bucket: String, owner: String, prescription: String) throws -> PackPhoto {
        guard let url = URLComponents(string: value), url.scheme == "https", url.port == nil,
              url.user == nil, url.password == nil, url.host == "firebasestorage.googleapis.com",
              url.fragment == nil, Input.safeID(owner), Input.safeID(prescription),
              let decoded = url.percentEncodedPath.removingPercentEncoding else { throw TrackerError.invalidPhoto }
        let prefix = "/v0/b/\(bucket)/o/prescriptions/\(owner)/\(prescription)/"
        guard decoded.hasPrefix(prefix) else { throw TrackerError.invalidPhoto }
        let filename = String(decoded.dropFirst(prefix.count))
        guard Input.safeID(filename) else { throw TrackerError.invalidPhoto }
        return PackPhoto(id: filename, remoteURL: value)
    }
}

/// The latest order placed. `logCount` is the number of deliveries logged when
/// it was marked, so only one logged afterwards can complete it.
struct PurchaseOrder: Codable, Equatable, Sendable {
    var date: Day
    var logCount: Int
}

struct TabletIcon: Codable, Equatable, Sendable {
    enum Shape: String, Codable, CaseIterable, Sendable {
        case round, oval, capsule, oblong, square, diamond, triangle

        var supportsScore: Bool { self != .capsule && self != .triangle }
    }

    enum Size: String, Codable, CaseIterable, Sendable {
        case small, medium, large
    }

    var shape: Shape = .round
    var size: Size = .medium
    var color = "#FFFFFF"
    var scored = false

    func validate() throws {
        guard color.wholeMatch(of: /#[0-9a-fA-F]{6}/) != nil else { throw TrackerError.invalidData }
    }
}

struct DoseChange: Codable, Equatable, Sendable {
    static let limit = 10
    let effectiveDate: Day
    let dailyDose: Decimal
}

struct Prescription: Identifiable, Codable, Equatable, Sendable {
    var id = UUID().uuidString
    var name: String
    var packSize: Int
    var dailyDose: Decimal
    var doseChanges: [DoseChange]?
    var asNeeded: Bool? // Absent on daily prescriptions, including older saved libraries.
    var isAsNeeded: Bool { asNeeded == true }
    var startDate: Day
    var startSupply: Int
    /// The log as first entered. Use `received` for stock and dates.
    var deliveries: [Delivery] = []
    var corrections: [DeliveryCorrection] = []
    var photos: [PackPhoto] = []
    var categoryID: String?
    var notes = ""
    var thresholds: [Int]?
    var bufferDays = 10
    var expiryDate: Day?
    var renewalDate: Day?
    var tabletIcon: TabletIcon?
    var order: PurchaseOrder?
    /// Alternating pause and resume dates, absent in older libraries.
    var pauseLog: [Day]?
    var isPaused: Bool { (pauseLog?.count ?? 0) % 2 == 1 }
    var createdAt = Date.now

    /// Every logged delivery with its latest correction, in log order.
    var history: [DeliveryRecord] {
        let latest = Dictionary(corrections.map { ($0.deliveryID, $0) }, uniquingKeysWith: { $1 })
        return deliveries.map { DeliveryRecord(original: $0, correction: latest[$0.id]) }
    }

    /// The deliveries that count: corrected, without removed ones.
    var received: [Delivery] { history.compactMap(\.current) }

    func validate() throws {
        try tabletIcon?.validate()
        guard Input.safeID(id), !Input.tidy(name).isEmpty, name.count <= 250 else {
            throw TrackerError("Enter a medication name of up to 250 characters.")
        }
        guard (1...1_000_000).contains(packSize), (0...1_000_000).contains(startSupply) else {
            throw TrackerError("Enter a whole pack size and a starting quantity of zero or more, up to 1,000,000.")
        }
        guard !dailyDose.isNaN, (isAsNeeded ? dailyDose == 0 : dailyDose > 0), dailyDose <= 1_000_000, dailyDose.exponent >= -6 else {
            throw TrackerError("Enter the daily amount as a positive number with up to six decimal places.")
        }
        if let changes = doseChanges {
            guard !isAsNeeded, changes.count <= DoseChange.limit else {
                throw TrackerError("Only daily prescriptions can have dose changes, up to ten per prescription.")
            }
            guard changes.allSatisfy({ !$0.dailyDose.isNaN && $0.dailyDose > 0 &&
                $0.dailyDose <= 1_000_000 && $0.dailyDose.exponent >= -6 }) else {
                throw TrackerError("Enter positive daily amounts up to 1,000,000 with up to six decimal places.")
            }
        }
        guard Thresholds.range.contains(bufferDays) else {
            throw TrackerError("Enter a reorder lead time between 1 and 3,650 days.")
        }
        guard thresholds == nil || Thresholds.cleaned(thresholds) == thresholds else {
            throw TrackerError("Choose up to ten different reminder days.")
        }
        guard notes.utf8.count <= 100_000, categoryID.map(Input.safeID) ?? true else {
            throw TrackerError("Shorten your notes or check the selected category.")
        }
        // A correction can repair a logged quantity that is out of range.
        guard received.allSatisfy({ Delivery.quantityRange.contains($0.quantity) }),
              Set(corrections.map(\.id)).count == corrections.count,
              Set(deliveries.map(\.id)).count == deliveries.count else { throw TrackerError.invalidData }
        guard (photos.count <= PackPhoto.limit || photos.allSatisfy({ $0.remoteURL != nil })),
              Set(photos.map(\.id)).count == photos.count else {
            throw TrackerError.tooManyPhotos
        }
    }
}

struct Library: Equatable, Codable, Sendable {
    var prescriptions: [Prescription] = []
    var categories: [Category] = []
    var defaults = Thresholds.fallback

    func prescription(_ id: String) -> Prescription? {
        prescriptions.first { $0.id == id }
    }

    func category(_ id: String?) -> Category? {
        categories.first { $0.id == id }
    }
}

extension Decimal {
    var display: String { formatted(.number.precision(.fractionLength(0...6)).grouping(.never)) }
}
