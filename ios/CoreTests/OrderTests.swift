import Foundation
import Testing
@testable import PrescriptionsCore

private func ordered(on date: String = "2026-05-10", after logCount: Int = 1) -> Prescription {
    var record = example(stock: 20)
    record.bufferDays = 5
    record.deliveries = [Delivery(id: "before", date: day("2026-04-01"), quantity: 1)]
    record.order = PurchaseOrder(date: day(date), logCount: logCount)
    return record
}

@Test func orderStaysOpenForTheLeadTimeThenIsLate() {
    let record = ordered()
    #expect(record.openOrder(on: day("2026-05-10")) ==
            OpenOrder(ordered: day("2026-05-10"), expected: day("2026-05-15"), late: false))
    #expect(record.awaitsDelivery(on: day("2026-05-15")))
    #expect(record.openOrder(on: day("2026-05-16"))?.late == true)
    #expect(!record.awaitsDelivery(on: day("2026-05-16")))
    var asNeeded = record
    asNeeded.asNeeded = true
    asNeeded.dailyDose = 0
    #expect(asNeeded.openOrder(on: day("2027-05-10")) ==
            OpenOrder(ordered: day("2026-05-10"), expected: nil, late: false))
}

@Test func onlyADeliveryLoggedAndDatedAfterTheOrderCompletesIt() {
    var record = ordered()
    record.deliveries.append(Delivery(id: "backdated", date: day("2026-05-09"), quantity: 28))
    record.deliveries.append(Delivery(id: "future", date: day("2026-05-13"), quantity: 28))
    #expect(record.awaitsDelivery(on: day("2026-05-12")))
    #expect(record.openOrder(on: day("2026-05-13")) == nil)
    record.corrections = [.removing(record.deliveries[2])]
    #expect(record.awaitsDelivery(on: day("2026-05-13")))

    // Already logged when the order was placed, even on the same day.
    var sameDay = ordered(after: 1)
    sameDay.deliveries = [Delivery(date: day("2026-05-10"), quantity: 28)]
    #expect(sameDay.awaitsDelivery(on: day("2026-05-10")))
}

@Test func anOrderQuietsReorderPromptsButKeepsTheLastCoveredDay() throws {
    let utc = try #require(TimeZone(secondsFromGMT: 0))
    var record = example(stock: 20)
    record.bufferDays = 5
    let today = day("2026-05-10")
    func plan(_ record: Prescription) -> [String] {
        ReminderPlan(library: Library(prescriptions: [record], defaults: [8, 2]),
                     settings: .init(enabled: true), now: today.webDate, zone: utc).requests.map(\.day.iso)
    }
    // Last covered day 20 May: prompts on the 12th, 15th and 18th, then the 20th.
    #expect(plan(record) == ["2026-05-12", "2026-05-15", "2026-05-18", "2026-05-20"])
    record.order = PurchaseOrder(date: today, logCount: 0)
    #expect(plan(record) == ["2026-05-18", "2026-05-20"])
    let agenda = Library(prescriptions: [record]).agenda(on: today)
    #expect(agenda.map(\.kind) == [.runOut])
}

@Test func orderEditsGuardAgainstAConcurrentChange() throws {
    var record = example()
    let first = PurchaseOrder(date: day("2026-05-02"), logCount: 0)
    let second = PurchaseOrder(date: day("2026-05-03"), logCount: 0)
    try FieldEdit.order(from: nil, to: first).apply(to: &record, checkConflict: true)
    #expect(record.order == first)
    // A retry of the same edit is accepted.
    try FieldEdit.order(from: nil, to: first).apply(to: &record, checkConflict: true)
    #expect(throws: TrackerError.conflict) {
        try FieldEdit.order(from: nil, to: second).apply(to: &record, checkConflict: true)
    }
    try FieldEdit.order(from: first, to: nil).apply(to: &record, checkConflict: true)
    #expect(record.order == nil)
    #expect(Change.edit(record.id, .order(from: nil, to: first)).title == "Mark as ordered")
}

@Test func librariesSavedBeforeOrdersStillLoad() throws {
    let data = try JSONEncoder().encode(example())
    #expect(try JSONDecoder().decode(Prescription.self, from: data).order == nil)
    var record = ordered()
    record = try JSONDecoder().decode(Prescription.self, from: JSONEncoder().encode(record))
    #expect(record.order == ordered().order)
}
