import Foundation
import FirebaseFirestore

/// The React client writes day fields as UTC timestamps, and createdAt as an instant.
struct CloudCodec: Sendable {
    let owner: String
    let bucket: String

    func photos(_ data: [String: Any], id: String) throws -> [PackPhoto] {
        guard let raw = data["photoUrls"] else { return [] }
        guard let urls = raw as? [String] else { throw TrackerError.invalidPhoto }
        var seen = Set<String>()
        return urls.enumerated().map { index, value in
            guard let photo = try? PackPhoto.remote(value, bucket: bucket, owner: owner, prescription: id),
                  seen.insert(photo.id).inserted else { return .unavailable(value, index: index) }
            return photo
        }
    }

    func prescription(id: String, data: [String: Any]) throws -> Prescription {
        guard let name = data["name"] as? String, let packSize = integer(data["packSize"]),
              let rawDose = number(data["dailyDose"]),
              let dose = Decimal(string: rawDose.stringValue, locale: Locale(identifier: "en_US_POSIX")),
              let start = data["startDate"] as? Timestamp, let amount = integer(data["startSupply"]),
              let created = data["createdAt"] as? Timestamp,
              let log = data["supplyLog"] as? [[String: Any]] else { throw TrackerError.invalidData }
        let entries = try log.enumerated().map { index, item -> Delivery in
            guard let date = item["date"] as? Timestamp, let quantity = integer(item["quantity"]) else {
                throw TrackerError.invalidData
            }
            let eventID = item["eventId"] as? String ?? "legacy-\(index)"
            return Delivery(id: eventID, date: Day(webDate: date.dateValue()), quantity: quantity)
        }
        guard let fixes = (data["supplyCorrections"] ?? [[String: Any]]()) as? [[String: Any]] else {
            throw TrackerError.invalidData
        }
        let corrections = try fixes.map { item -> DeliveryCorrection in
            guard let id = item["correctionId"] as? String, let deliveryID = item["deliveryId"] as? String,
                  let date = item["date"] as? Timestamp, let quantity = integer(item["quantity"]), quantity >= 0,
                  let correctedAt = item["correctedAt"] as? Timestamp else { throw TrackerError.invalidData }
            return DeliveryCorrection(id: id, deliveryID: deliveryID, date: Day(webDate: date.dateValue()),
                                      quantity: quantity, correctedAt: correctedAt.dateValue())
        }
        let buffer = integer(data["reorderBufferDays"]).flatMap { Thresholds.range.contains($0) ? $0 : nil }
        let record = Prescription(
            id: id, name: name, packSize: packSize, dailyDose: dose,
            asNeeded: data["asNeeded"] as? Bool, startDate: Day(webDate: start.dateValue()),
            startSupply: amount, deliveries: entries, corrections: corrections,
            photos: try photos(data, id: id),
            categoryID: data["categoryId"] as? String, notes: data["notes"] as? String ?? "",
            thresholds: offsets(data["emailThresholds"]), bufferDays: buffer ?? 10,
            order: order(data["order"]), createdAt: created.dateValue()
        )
        try record.validate()
        return record
    }

    func category(id: String, data: [String: Any]) throws -> Category {
        guard let name = data["name"] as? String, let color = data["color"] as? String,
              let created = data["createdAt"] as? Timestamp else { throw TrackerError.invalidData }
        let category = Category(id: id, name: name, color: color, createdAt: created.dateValue())
        try category.validate()
        return category
    }

    /// A malformed order is ignored: it must never hide the prescription.
    func order(_ value: Any?) -> PurchaseOrder? {
        guard let map = value as? [String: Any], let date = map["date"] as? Timestamp,
              let logCount = integer(map["logCount"]) else { return nil }
        return PurchaseOrder(date: Day(webDate: date.dateValue()), logCount: logCount)
    }

    func offsets(_ value: Any?) -> [Int]? {
        Thresholds.cleaned((value as? [Any])?.compactMap { integer($0) })
    }

    func delivery(_ delivery: Delivery) -> [String: Any] {
        ["eventId": delivery.id, "date": Timestamp(date: delivery.date.webDate), "quantity": delivery.quantity]
    }

    func correction(_ correction: DeliveryCorrection) -> [String: Any] {
        ["correctionId": correction.id, "deliveryId": correction.deliveryID,
         "date": Timestamp(date: correction.date.webDate), "quantity": correction.quantity,
         "correctedAt": Timestamp(date: correction.correctedAt)]
    }

    func newPrescription(_ record: Prescription) throws -> [String: Any] {
        try record.validate()
        guard record.photos.isEmpty, record.deliveries.isEmpty, record.corrections.isEmpty else { throw TrackerError.invalidData }
        var data: [String: Any] = [
            "name": record.name, "packSize": record.packSize,
            "dailyDose": NSDecimalNumber(decimal: record.dailyDose).doubleValue,
            "startDate": Timestamp(date: record.startDate.webDate), "startSupply": record.startSupply,
            "supplyLog": [[String: Any]](), "photoUrls": [String](),
            "createdAt": Timestamp(date: record.createdAt)
        ]
        if record.isAsNeeded {
            data["asNeeded"] = true
        } else {
            data["reorderBufferDays"] = record.bufferDays
            if let thresholds = record.thresholds { data["emailThresholds"] = thresholds }
        }
        if let id = record.categoryID { data["categoryId"] = id }
        if !record.notes.isEmpty { data["notes"] = record.notes }
        return data
    }

    func edit(_ field: FieldEdit) -> [String: Any] {
        switch field {
        case .notes(_, let value): return ["notes": value.isEmpty ? FieldValue.delete() as Any : value]
        case .category(_, let value): return ["categoryId": value.map { $0 as Any } ?? FieldValue.delete()]
        case .thresholds(_, let value): return ["emailThresholds": value.map { $0 as Any } ?? FieldValue.delete()]
        case .buffer(_, let value): return ["reorderBufferDays": value]
        case .order(_, let value):
            return ["order": value.map {
                ["date": Timestamp(date: $0.date.webDate), "logCount": $0.logCount] as [String: Any] as Any
            } ?? FieldValue.delete()]
        }
    }

    private func number(_ raw: Any?) -> NSNumber? {
        guard let number = raw as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              number.doubleValue.isFinite else { return nil }
        return number
    }

    private func integer(_ raw: Any?) -> Int? {
        guard let number = number(raw) else { return nil }
        return Int(exactly: number.doubleValue)
    }
}
