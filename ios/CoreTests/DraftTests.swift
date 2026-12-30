import Foundation
import Testing
@testable import PrescriptionsCore

@Test func newDraftRequiresExplicitAmountsAndInheritsDefaults() throws {
    var draft = PrescriptionDraft(today: Day(), defaults: [10, 5])
    draft.name = "  Test pack  "
    draft.pack = "28"
    draft.daily = "0.5"
    #expect(throws: TrackerError.self) { try draft.validated() }
    draft.amount = "0"
    let record = try draft.validated()
    #expect(record.name == "Test pack" && record.startSupply == 0 && record.dailyDose == 0.5)
    #expect(record.thresholds == nil && draft.thresholds == [10, 5])
    draft.inherit = false
    draft.thresholds = []
    #expect(throws: TrackerError.self) { try draft.validated() }
    draft.thresholds = [12, 1]
    #expect(try draft.validated().thresholds == [12, 1])
    for text in ["0", "-1", "1e9", "35.5", "  "] {
        draft.pack = text
        #expect(throws: TrackerError.self) { try draft.validated() }
    }
}

@Test func editingOneFieldKeepsChangesThatArrivedDuringEntry() throws {
    let record = example()
    var form = PrescriptionDraft(original: record, today: Day(), defaults: [10])
    #expect(try form.changes().isEmpty)
    form.notes = "After breakfast"
    #expect(try form.changes() == [.edit(record.id, .notes(from: "", to: form.notes))])
    var changed = record
    changed.bufferDays = 8
    changed.deliveries = [Delivery(date: Day(), quantity: 15)]
    var journal = Journal(confirmed: Library(prescriptions: [changed]))
    try journal.enqueue(form.changes(), cloud: true)
    #expect(journal.visible.prescriptions[0].deliveries == changed.deliveries)
    #expect(journal.visible.prescriptions[0].bufferDays == 8)
    #expect(journal.visible.prescriptions[0].notes == form.notes)
    form.buffer = "2"
    #expect(throws: TrackerError.conflict) { try journal.enqueue(form.changes(), cloud: true) }
}

@Test func leadTimeCanBeChangedWithoutChangingReminderDays() throws {
    var record = example()
    record.thresholds = [9, 4]
    var draft = PrescriptionDraft(original: record, today: Day(), defaults: [7])
    draft.buffer = "3"
    draft.category = "test"
    draft.inherit = true
    #expect(try draft.changes() == [
        .edit(record.id, .category(from: nil, to: "test")),
        .edit(record.id, .buffer(from: 10, to: 3)),
        .edit(record.id, .thresholds(from: [9, 4], to: nil))
    ])
}

@Test func asNeededKeepsDeliveriesWithoutForecasts() throws {
    let today = Day()
    var draft = PrescriptionDraft(today: today, defaults: [10])
    draft.name = "Example"
    draft.pack = "20"
    draft.amount = "5"
    draft.daily = "0"
    #expect(throws: TrackerError.self) { try draft.validated() }
    draft.asNeeded = true
    draft.buffer = ""
    draft.inherit = false
    draft.thresholds = []
    var record = try draft.validated()
    #expect(record.isAsNeeded && record.dailyDose == 0 && record.thresholds == nil)
    record.deliveries = [Delivery(date: today.adding(1), quantity: 20)]
    #expect(record.supply(on: today) == nil)
    #expect(record.reminderForecast(from: today).isEmpty)
    let events = Library(prescriptions: [record]).agenda(on: today)
    #expect(events.map(\.kind) == [.delivery(record.deliveries[0])])
    var edit = PrescriptionDraft(original: record, today: today, defaults: [10])
    edit.notes = "Updated"
    #expect(try edit.changes() == [.edit(record.id, .notes(from: "", to: "Updated"))])
}

@Test func scheduleDraftSortsValidatesAndClearsWithConflictProtection() throws {
    let start = day("2026-05-01")
    var draft = PrescriptionDraft(today: start, defaults: [10])
    draft.name = "Pack"
    draft.pack = "28"
    draft.amount = "28"
    draft.daily = "2"
    draft.addDoseChange(today: start)
    #expect(draft.schedule.first?.date == start.adding(7))
    #expect(throws: TrackerError.self) { try draft.validated() }
    draft.schedule[0].amount = "0.5"
    draft.schedule.append(.init(date: start.adding(3), amount: "1"))
    let record = try draft.validated()
    #expect(record.doseChanges?.map(\.dailyDose) == [1, 0.5])
    var edit = PrescriptionDraft(original: record, today: start.adding(4), defaults: [10])
    #expect(try edit.changes().isEmpty)
    edit.schedule[0].amount = "1.25"
    #expect(try edit.validated().activeDose(on: start.adding(4)) == 1.25)
    edit.schedule.removeAll()
    let clear = FieldEdit.doseChanges(from: record.doseChanges, to: nil)
    #expect(try edit.changes() == [.edit(record.id, clear)])
    var concurrent = record
    concurrent.doseChanges?.removeLast()
    #expect(throws: TrackerError.self) { try clear.apply(to: &concurrent, checkConflict: true) }
    for invalid in [start, start.adding(-1), start.adding(7)] {
        draft.schedule[1].date = invalid
        #expect(throws: TrackerError.self) { try draft.validated() }
    }
    draft.schedule = (1...11).map { .init(date: start.adding($0), amount: "1") }
    #expect(throws: TrackerError.self) { try draft.validated() }
    draft.asNeeded = true
    #expect(try draft.validated().doseChanges == nil)
}

@Test func changingDoseExpiryAndRenewalTogetherProducesSeparateWrites() throws {
    let record = example()
    let expiry = record.startDate.adding(30)
    let change = DoseChange(effectiveDate: record.startDate.adding(7), dailyDose: 0.5)
    var draft = PrescriptionDraft(original: record, today: record.startDate, defaults: [10])
    let renewal = record.startDate.adding(21)
    draft.renewalDate = renewal
    draft.expiryDate = expiry
    draft.schedule = [.init(date: change.effectiveDate, amount: "0.5")]
    let edits = try draft.changes()
    #expect(edits.count == 3)
    #expect(edits.contains(.edit(record.id, .renewalDate(from: nil, to: renewal))))
    #expect(edits.contains(.edit(record.id, .expiryDate(from: nil, to: expiry))))
    #expect(edits.contains(.edit(record.id, .doseChanges(from: nil, to: [change]))))
}
