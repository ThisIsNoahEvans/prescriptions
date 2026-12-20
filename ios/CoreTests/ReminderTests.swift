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
    #expect(plan.requests.map(\.day.iso) == ["2026-05-08", "2026-05-10", "2026-05-13", "2026-05-20"])
    #expect(plan.requests.map(\.count) == [1, 2, 1, 2])
    #expect(plan.requests.allSatisfy { !$0.body.contains(first.name) && !$0.id.contains(first.id) })
    #expect(ReminderPlan(library: library, settings: settings, now: now, zone: utc, limit: 2).omitted == 2)
    #expect(ReminderPlan(library: library, settings: ReminderSettings(), now: now, zone: utc).requests.isEmpty)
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
