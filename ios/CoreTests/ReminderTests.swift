import Foundation
import Testing
@testable import PrescriptionsCore

@Test func remindersGroupByDateStayPrivateAndRespectLimits() throws {
    let now = day("2026-05-01").webDate
    var first = example(stock: 20)
    first.thresholds = [12, 10]
    let second = example(stock: 20)
    let library = Library(prescriptions: [first, second], defaults: [7])
    let settings = ReminderSettings(enabled: true)
    let utc = try #require(TimeZone(secondsFromGMT: 0))
    let plan = ReminderPlan(library: library, settings: settings, now: now, zone: utc)
    #expect(plan.requests.map(\.day.iso) == ["2026-05-06", "2026-05-08", "2026-05-10", "2026-05-13", "2026-05-20"])
    #expect(plan.requests.map(\.count) == [1, 1, 2, 1, 2])
    #expect(plan.requests.allSatisfy { !$0.body.contains(first.name) && !$0.id.contains(first.id) })
    #expect(ReminderPlan(library: library, settings: settings, now: now, zone: utc, limit: 2).omitted == 3)
    #expect(ReminderPlan(library: library, settings: ReminderSettings(), now: now, zone: utc).requests.isEmpty)
}

@Test func workingDaysExcludeEasterAndSubstituteHolidays() {
    #expect(WorkingDays.reminder(before: day("2026-04-10"), offset: 10) == day("2026-03-25"))
    #expect(WorkingDays.reminder(before: day("2027-01-05"), offset: 10) == day("2026-12-17"))
    #expect(WorkingDays.reminder(before: day("2026-04-10"), offset: 5) == day("2026-04-05"))
    #expect(WorkingDays.reminder(before: day("2026-05-20"), offset: 10, holidays: ["2026-05-19"]) == day("2026-05-05"))
}

@Test func remindersUseWallClockAndExcludeElapsedTimes() throws {
    let zone = try #require(TimeZone(identifier: "Europe/London"))
    let record = example("2026-03-19", stock: 21)
    let library = Library(prescriptions: [record], defaults: [12, 9])
    let now = record.startDate.localDate(in: zone)
    let plan = ReminderPlan(library: library, settings: .init(enabled: true), now: now, zone: zone)
    let calendar = Day.calendar(in: zone)
    #expect(plan.requests.count == 4)
    #expect(plan.requests.allSatisfy { calendar.component(.hour, from: $0.time) == 9 && $0.time > now })
    let past = ReminderPlan(library: library, settings: .init(enabled: true), now: day("2026-04-09").localDate(in: zone), zone: zone)
    #expect(past.requests.isEmpty)
}

@Test func schedulePastFutureDeliveriesWithoutUsingThemInTodaysEstimate() throws {
    let utc = try #require(TimeZone(secondsFromGMT: 0))
    var record = example(stock: 12)
    record.bufferDays = 3
    record.deliveries = [
        Delivery(date: day("2026-05-07"), quantity: 4),
        Delivery(date: day("2026-05-07"), quantity: 3),
        Delivery(date: day("2026-05-25"), quantity: 10)
    ]
    let today = day("2026-05-01")
    #expect(record.supply(on: today)?.remaining == 11)
    let steps = record.reminderForecast(from: today)
    #expect(steps.map(\.asOf.iso) == ["2026-05-01", "2026-05-07", "2026-05-25"])
    #expect(steps.map(\.lastDay.iso) == ["2026-05-12", "2026-05-19", "2026-06-03"])
    for snapshot in steps { #expect(record.supply(on: snapshot.asOf) == snapshot) }
    let library = Library(prescriptions: [record], defaults: [8])
    let agenda = library.agenda(on: today)
    #expect(agenda.filter(\.usesFutureDelivery).map(\.date.iso) == [
        "2026-05-16", "2026-05-19", "2026-05-31", "2026-06-03"
    ])
    #expect(Set(agenda.map(\.id)).count == agenda.count)
    let plan = ReminderPlan(library: library, settings: .init(enabled: true), now: today.webDate, zone: utc)
    #expect(plan.requests.map(\.day.iso) == [
        "2026-05-04", "2026-05-11", "2026-05-16", "2026-05-19", "2026-05-26", "2026-05-31", "2026-06-03"
    ])
}

@Test func editingReminderDaysUsesTheValuesShownWhenTheFormOpened() throws {
    var journal = Journal()
    var draft = ReminderDaysDraft(journal.visible.defaults)
    draft.days = [7, 3]
    journal.confirmed.defaults = [14]
    let edit = try #require(draft.change(to: draft.days))
    #expect(throws: TrackerError.conflict) { try journal.enqueue([edit], cloud: true) }
    #expect(journal.visible.defaults == [14])
    #expect(journal.pending.isEmpty)
    #expect(draft.change(to: [10]) == nil)
}

@Test func expiryWorksWithoutStockAndClearingItRemovesLocalAlerts() throws {
    let today = day("2026-03-23")
    let expiry = today.adding(10)
    let utc = try #require(TimeZone(secondsFromGMT: 0))
    var draft = PrescriptionDraft(today: today, defaults: [10])
    draft.name = "Example"
    draft.pack = "10"
    draft.amount = "0"
    draft.asNeeded = true
    draft.expiryDate = expiry
    var journal = Journal()
    try journal.enqueue(draft.changes(), cloud: false)
    func plan(_ library: Library) -> ReminderPlan {
        ReminderPlan(library: library, settings: .init(enabled: true), now: today.webDate, zone: utc)
    }
    let record = try #require(journal.visible.prescriptions.first)
    #expect(journal.visible.agenda(on: today).map(\.kind) == [.expiry])
    let alerts = plan(journal.visible).requests
    #expect(alerts.map(\.day) == [expiry.adding(-7), expiry])
    #expect(alerts.allSatisfy { $0.includesExpiry && !$0.body.contains(record.name) })
    var edit = PrescriptionDraft(original: record, today: today, defaults: [10])
    edit.expiryDate = nil
    try journal.enqueue(edit.changes(), cloud: true)
    #expect(plan(journal.visible).requests.isEmpty)
    #expect(journal.visible.agenda(on: today).isEmpty)
}

@Test func pauseKeepsExpiryVisibleButSilencesAlertsUntilResume() throws {
    let today = day("2026-05-01")
    let utc = try #require(TimeZone(secondsFromGMT: 0))
    var record = Prescription(name: "Example", packSize: 30, dailyDose: 1, startDate: today, startSupply: 30)
    record.expiryDate = today.adding(10)
    record.pauseLog = [today]
    func plan(_ item: Prescription) -> ReminderPlan {
        ReminderPlan(library: Library(prescriptions: [item]), settings: .init(enabled: true), now: today.webDate, zone: utc)
    }
    #expect(Library(prescriptions: [record]).agenda(on: today).map(\.kind) == [.expiry])
    #expect(plan(record).requests.isEmpty)
    record.pauseLog = [today, today]
    #expect(plan(record).requests.filter { $0.includesExpiry }.count == 2)
}
