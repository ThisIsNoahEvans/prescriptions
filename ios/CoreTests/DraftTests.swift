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
