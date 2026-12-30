import Foundation
import Testing
import FirebaseFirestore
import FirebaseStorage
import FirebaseAuth

private let codec = CloudCodec(owner: "demo", bucket: "example.test")

@Test func renewalTimestampRoundTrip() throws {
    let start = Day()
    let due = start.adding(60)
    let record = Prescription(name: "Example", packSize: 14, dailyDose: 1, startDate: start, startSupply: 14,
                              renewalDate: due, createdAt: start.webDate)
    let data = try codec.newPrescription(record)
    #expect((data["renewalDate"] as? Timestamp)?.dateValue() == due.webDate)
    #expect(try codec.prescription(id: record.id, data: data) == record)
    let remove = codec.edit(.renewalDate(from: due, to: nil))
    #expect(remove["renewalDate"] is FieldValue)
}

@Test func webDataRoundTripAndLegacyDeliveries() throws {
    let start = Day(webDate: Date(timeIntervalSince1970: 1_786_060_800))
    let record = Prescription(name: "Example", packSize: 14, dailyDose: 0.1, startDate: start, startSupply: 14,
                              createdAt: start.webDate)
    var payload = try codec.newPrescription(record)
    #expect(Set(payload.keys) == ["name", "packSize", "dailyDose", "startDate", "startSupply", "createdAt",
                                  "reorderBufferDays", "supplyLog", "photoUrls"])
    #expect(payload["startSupply"] is Int)
    #expect(payload["dailyDose"] is Double)
    #expect(try codec.prescription(id: record.id, data: payload) == record)
    payload.removeValue(forKey: "photoUrls")
    payload["id"] = "ignored"
    payload["emailThresholds"] = [7, 7, 0, -1, 2]
    payload["reorderBufferDays"] = 0
    let legacy: [String: Any] = ["date": Timestamp(date: start.webDate), "quantity": 14]
    payload["supplyLog"] = [legacy, legacy]
    let restored = try codec.prescription(id: record.id, data: payload)
    #expect(restored.id == record.id)
    #expect(restored.thresholds == [7, 2])
    #expect(restored.bufferDays == 10)
    #expect(Set(restored.deliveries.map(\.id)).count == 2)
    #expect(restored.photos.isEmpty)
    // The website refers to entries without an eventId by their position.
    let fix = DeliveryCorrection(deliveryID: "legacy-1", date: start.adding(1), quantity: 7)
    let removal = DeliveryCorrection.removing(restored.deliveries[0])
    payload["supplyCorrections"] = [codec.correction(fix), codec.correction(removal)]
    let corrected = try codec.prescription(id: record.id, data: payload)
    #expect(corrected.corrections == [fix, removal])
    #expect(corrected.received == [Delivery(id: "legacy-1", date: start.adding(1), quantity: 7)])
    #expect(corrected.deliveries == restored.deliveries)
    payload["supplyCorrections"] = [["deliveryId": "legacy-1"]]
    #expect(throws: TrackerError.self) { try codec.prescription(id: record.id, data: payload) }
}

@Test func rejectMalformedAndUnsafeValues() throws {
    let record = Prescription(name: "Example", packSize: 30, dailyDose: 1, startDate: Day(), startSupply: 0)
    var payload = try codec.newPrescription(record)
    for amount: Any in [false, Double.nan, Double.infinity, -1, 0.5, "bad"] as [Any] {
        payload["startSupply"] = amount
        #expect(throws: TrackerError.self) { try codec.prescription(id: "id", data: payload) }
    }
    payload["startSupply"] = 1
    payload["photoUrls"] = ["https://example.com/image.jpg"]
    let restored = try codec.prescription(id: "id", data: payload)
    #expect(restored.photos.first?.unavailable == true)
    #expect(restored.photos.first?.remoteURL == "https://example.com/image.jpg")
    #expect(Change.remove(restored).cleanupAfterCommit == nil)
    payload["photoUrls"] = Array(repeating: "unexpected", count: 6)
    let overflow = try codec.prescription(id: "id", data: payload)
    #expect(overflow.photos.count == 6)
    #expect(codec.edit(.category(from: "id", to: nil))["categoryId"] is FieldValue)
    #expect(codec.edit(.thresholds(from: nil, to: [10])).keys.sorted() == ["emailThresholds"])
    #expect(codec.edit(.order(from: nil, to: nil))["order"] is FieldValue)
    let placed = PurchaseOrder(date: Day(webDate: Date(timeIntervalSince1970: 1_772_323_200)), logCount: 2)
    #expect(codec.order(codec.edit(.order(from: nil, to: placed))["order"]) == placed)
    #expect(codec.order(true) == nil)
}

@Test func storageRecognisesWrappedDisconnectsAndServerFailures() {
    let offline = NSError(domain: NSURLErrorDomain, code: NSURLErrorNotConnectedToInternet)
    func storage(_ info: [String: Any]) -> NSError {
        NSError(domain: StorageErrorDomain, code: StorageErrorCode.unknown.rawValue, userInfo: info)
    }
    #expect(FirebaseBackend.isTransient(storage([NSUnderlyingErrorKey: offline])))
    #expect(FirebaseBackend.isTransient(storage(["ResponseErrorDomain": NSURLErrorDomain])))
    for code in [408, 429, 500, 503] {
        #expect(FirebaseBackend.isTransient(storage(["ResponseErrorCode": code])))
    }
    let auth = NSError(domain: AuthErrors.domain, code: AuthErrorCode.networkError.rawValue)
    #expect(FirebaseBackend.isTransient(storage([NSUnderlyingErrorKey: auth])))
    #expect(!FirebaseBackend.isTransient(storage(["ResponseErrorCode": 403])))
}

@Test func asNeededRoundTripOmitsReminderSettings() throws {
    let record = Prescription(name: "Example", packSize: 10, dailyDose: 0, asNeeded: true,
                              startDate: Day(), startSupply: 5, createdAt: Date(timeIntervalSince1970: 100))
    let payload = try codec.newPrescription(record)
    #expect(payload["asNeeded"] as? Bool == true)
    #expect(payload["reorderBufferDays"] == nil && payload["emailThresholds"] == nil)
    #expect(try codec.prescription(id: record.id, data: payload) == record)
}

@Test func tabletIconCloudWrites() throws {
    var record = Prescription(name: "Example", packSize: 14, dailyDose: 1, startDate: Day(), startSupply: 14)
    for shape in TabletIcon.Shape.allCases {
        for size in TabletIcon.Size.allCases {
            let icon = TabletIcon(shape: shape, size: size, color: "#12ABCD", scored: shape.supportsScore)
            record.tabletIcon = icon
            let data = try codec.newPrescription(record)
            #expect(try codec.prescription(id: record.id, data: data).tabletIcon == icon)
            let update = codec.edit(.tabletIcon(from: nil, to: icon))
            #expect(Array(update.keys) == ["tabletIcon"])
            let map = try #require(update["tabletIcon"] as? [String: Any])
            #expect(map["shape"] as? String == shape.rawValue)
            #expect(map["size"] as? String == size.rawValue)
            #expect(map["color"] as? String == icon.color)
            #expect(map["scored"] as? Bool == (icon.scored ? true : nil))
        }
    }
    let cleared = codec.edit(.tabletIcon(from: record.tabletIcon, to: nil))
    #expect(cleared["tabletIcon"] is FieldValue)
    let capsule = TabletIcon(shape: .capsule, color: "#abcdef", scored: true)
    let update = codec.edit(.tabletIcon(from: nil, to: capsule))
    #expect(update["tabletIcon"] as? [String: String] == ["shape": "capsule", "size": "medium", "color": "#ABCDEF"])
}

@Test func invalidTabletIconsLeavePrescriptionReadable() throws {
    let record = Prescription(name: "Example", packSize: 14, dailyDose: 1, startDate: Day(), startSupply: 14)
    var data = try codec.newPrescription(record)
    #expect(data["tabletIcon"] == nil)
    #expect(try codec.prescription(id: record.id, data: data).tabletIcon == nil)
    let valid: [String: Any] = ["shape": "round", "size": "small", "color": "#aBcDef"]
    data["tabletIcon"] = valid
    #expect(try codec.prescription(id: record.id, data: data).tabletIcon == TabletIcon(size: .small, color: "#ABCDEF"))
    for (key, value) in ["shape": "future", "size": "tiny", "color": "#ABC", "scored": NSNumber(value: 1),
                         "future": true] as [String: Any] {
        var map = valid
        map[key] = value
        data["tabletIcon"] = map
        #expect(try codec.prescription(id: record.id, data: data).tabletIcon == nil)
    }
    for invalid in [NSNull(), "round", ["shape": "oval"]] as [Any] {
        data["tabletIcon"] = invalid
        #expect(try codec.prescription(id: record.id, data: data).tabletIcon == nil)
    }
}

@Test func expiryDateRoundTripsAsAStoredDay() throws {
    let expiry = Day().adding(10)
    var record = Prescription(name: "Example", packSize: 14, dailyDose: 1, startDate: Day(), startSupply: 14)
    record.expiryDate = expiry
    let data = try codec.newPrescription(record)
    #expect(try codec.prescription(id: record.id, data: data).expiryDate == expiry)
    let clear = codec.edit(.expiryDate(from: expiry, to: nil))
    #expect(clear["expiryDate"] is FieldValue)
}

@Test func trackingWritesOnlyThePauseHistoryAndReadsWebDates() throws {
    let start = Day(webDate: Date(timeIntervalSince1970: 1_786_060_800))
    let record = Prescription(name: "Test pack", packSize: 14, dailyDose: 1, startDate: start, startSupply: 14)
    var data = try codec.newPrescription(record)
    let update = codec.edit(.tracking(from: nil, on: start))
    #expect(Array(update.keys) == ["pauseLog"])
    data["pauseLog"] = update["pauseLog"]
    let paused = try codec.prescription(id: record.id, data: data)
    #expect(paused.isPaused && paused.pauseLog == [start])
    data["pauseLog"] = [Timestamp(date: start.webDate), Timestamp(date: start.adding(3).webDate)]
    let resumed = try codec.prescription(id: record.id, data: data)
    #expect(!resumed.isPaused)
    #expect(resumed.supply(on: start.adding(4))?.remaining == 12)
}

@Test func scheduledDoseRoundTripAndSingleFieldEdits() throws {
    let start = Day(webDate: Date(timeIntervalSince1970: 1_786_060_800))
    let change = DoseChange(effectiveDate: start.adding(7), dailyDose: 0.25)
    let record = Prescription(name: "Pack", packSize: 14, dailyDose: 2, doseChanges: [change],
                              startDate: start, startSupply: 14, createdAt: start.webDate)
    var payload = try codec.newPrescription(record)
    #expect(try codec.prescription(id: record.id, data: payload) == record)
    let edit = codec.edit(.doseChanges(from: nil, to: [change]))
    let entries = try #require(edit["doseChanges"] as? [[String: Any]])
    #expect(edit.count == 1 && entries.count == 1)
    #expect((entries[0]["effectiveDate"] as? Timestamp)?.dateValue() == change.effectiveDate.webDate)
    #expect(entries[0]["dailyDose"] as? Double == 0.25)
    #expect(codec.edit(.doseChanges(from: [change], to: nil))["doseChanges"] is FieldValue)
    for invalid: Any in [Array(repeating: entries[0], count: 11),
                         [["effectiveDate": "tomorrow", "dailyDose": 1]],
                         [entries[0].merging(["extra": 1]) { _, new in new }],
                         [entries[0].merging(["dailyDose": true]) { _, new in new }],
                         [entries[0].merging(["dailyDose": 0]) { _, new in new }]] {
        payload["doseChanges"] = invalid
        #expect(throws: TrackerError.self) { try codec.prescription(id: record.id, data: payload) }
    }
}
