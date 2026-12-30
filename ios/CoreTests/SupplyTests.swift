import Foundation
import Testing
@testable import PrescriptionsCore

func day(_ value: String) -> Day {
    Day(webDate: ISO8601DateFormatter().date(from: value + "T00:00:00Z")!)
}

func example(_ start: String = "2026-05-01", stock: Int = 10, use: Decimal = 1) -> Prescription {
    Prescription(name: "Example pack", packSize: 28, dailyDose: use, startDate: day(start), startSupply: stock)
}

@Test func webParityAndDaysLeftAfterToday() throws {
    var record = example()
    let supply = try #require(record.supply(on: day("2026-05-03")))
    #expect(supply.remaining == 7)
    #expect(supply.daysLeft == 7)
    #expect(supply.lastDay == day("2026-05-10"))
    #expect(supply.orderDay == day("2026-04-30"))
    #expect(supply.orderIn == -3)
    record.thresholds = [7, 5]
    record.bufferDays = 2
    #expect(record.supply(on: day("2026-05-08"))?.orderLabel == "Order today")
    #expect(record.supply(on: day("2026-05-10"))?.exhausted == false)
    #expect(record.supply(on: day("2026-05-11"))?.exhausted == true)
    #expect(record.supply(on: day("2027-05-11"))?.lastDay == supply.lastDay)
}

@Test func futureStartAndFutureDeliveryAreNotConsumptionOrSupplyToday() throws {
    var record = example("2026-05-05")
    record.deliveries = [.init(date: day("2026-05-10"), quantity: 30)]
    let supply = try #require(record.supply(on: day("2026-05-03")))
    #expect(supply.startsLater)
    #expect(supply.remaining == 10)
    #expect(supply.daysLeft == 10)
    #expect(supply.lastDay == day("2026-05-14"))
    #expect(record.supply(on: day("2026-05-10"))?.remaining == 34)
    #expect(record.supply(on: day("2026-05-10"))?.lastDay == day("2026-06-13"))
}

@Test func overlappingOutOfOrderAndMatchingDeliveries() throws {
    var record = example(stock: 2)
    record.deliveries = [
        .init(date: day("2026-05-08"), quantity: 10),
        .init(date: day("2026-05-02"), quantity: 2),
        .init(date: day("2026-05-02"), quantity: 2)
    ]
    let supply = try #require(record.supply(on: day("2026-05-08")))
    #expect(supply.remaining == 9)
    #expect(supply.lastDay == day("2026-05-17"))
    #expect(supply.gap)
    let events = Library(prescriptions: [record]).agenda(on: day("2026-05-08"))
    #expect(Set(events.map(\.id)).count == 5)
    #expect(events.map(\.date) == events.map(\.date).sorted())
}

@Test func zeroStockAndPartialDays() throws {
    let empty = try #require(example(stock: 0).supply(on: day("2026-05-01")))
    #expect(empty.exhausted && !empty.hasCoverage)
    #expect(empty.remaining == 0)
    let partial = try #require(example(stock: 5, use: 2).supply(on: day("2026-05-02")))
    #expect(partial.remaining == 1)
    #expect(partial.lastDay == day("2026-05-02"))
    #expect(partial.daysLeft == 0)
    #expect(example(stock: 3, use: 0.1).supply(on: day("2026-05-05"))?.lastDay == day("2026-05-30"))
    #expect(example(stock: 1, use: 0.25).supply(on: day("2026-05-01"))?.remaining == 0.75)
    #expect(example(use: 0).supply(on: day("2026-05-01")) == nil)
    #expect(example(use: -2).supply(on: day("2026-05-01")) == nil)
    #expect(example(use: Decimal.nan).supply(on: day("2026-05-01")) == nil)
}

@Test func datesSurviveSpringAutumnLeapDaysAndTravel() throws {
    for zoneName in ["Europe/London", "America/Los_Angeles", "Pacific/Auckland", "Asia/Kolkata"] {
        let zone = try #require(TimeZone(identifier: zoneName))
        for input in ["2026-03-29", "2026-10-25", "2026-03-08", "2026-11-01", "2028-02-29"] {
            let date = day(input)
            let noon = date.localDate(in: zone)
            #expect(Day(local: noon, zone: zone).iso == input)
            let dayAfter = Day(local: Day.calendar(in: zone).date(byAdding: .day, value: 1, to: noon)!, zone: zone)
            #expect(dayAfter == date.adding(1))
            #expect(dayAfter.distance(to: date) == -1)
            #expect(example(input).supply(on: dayAfter)?.remaining == 8)
        }
    }
    let zone = try #require(TimeZone(identifier: "America/Los_Angeles"))
    let timestamp = day("2026-05-01").webDate
    #expect(Day(local: timestamp, zone: zone) == day("2026-04-30"))
    #expect(Day(webDate: timestamp).iso == "2026-05-01")
}

@Test func segmentCalculationMatchesDayByDayConsumption() throws {
    for seed in 1...120 {
        var record = example(stock: seed % 11, use: Decimal(seed % 9 + 1) / 4)
        let start = record.startDate
        for i in 0..<(seed % 12) {
            record.deliveries.append(.init(date: start.adding(i * seed % 47), quantity: 1 + (seed * i % 19)))
        }
        var stock = Decimal(record.startSupply)
        for i in 0..<50 {
            let date = start.adding(i)
            let received = record.deliveries.filter { $0.date == date }.reduce(0) { $0 + $1.quantity }
            stock = max(0, stock + Decimal(received) - record.dailyDose)
            let result = try #require(record.supply(on: date))
            #expect(result.remaining == stock)
            #expect(Decimal(result.daysLeft) * record.dailyDose <= stock)
            #expect(Decimal(result.daysLeft + 1) * record.dailyDose > stock)
            #expect(result.orderDay == result.lastDay.adding(-10))
        }
    }
}

@Test func validationAndLegacyThresholds() {
    #expect(Input.decimal(" 1,25 ", locale: Locale(identifier: "fr_FR")) == 1.25)
    #expect(Input.decimal("2 tablets") == nil)
    #expect(Input.decimal("0.5.5") == nil)
    #expect(Input.whole("1.5") == nil)
    #expect(Input.whole(" 0 ") == 0)
    #expect(Thresholds.effective([0, 3, 7, 3, -5], defaults: [5]) == [7, 3])
    #expect(Thresholds.effective([], defaults: [5]) == [5])
    #expect(Thresholds.effective([0], defaults: []) == [10])
    #expect(Thresholds.effective(Array(1...11), defaults: [3]) == [3])
    #expect(throws: TrackerError.self) { try example(stock: -1).validate() }
    #expect(throws: TrackerError.self) { try example(use: 0).validate() }
}

@Test func pausesHoldStockAcrossDeliveriesAndMoveOnlyFutureCoverage() throws {
    var record = example()
    record.deliveries = [Delivery(date: day("2026-05-05"), quantity: 4)]
    record.pauseLog = [day("2026-05-02")]
    #expect(record.supply(on: day("2026-05-04"))?.remaining == 8)
    #expect(record.supply(on: day("2026-05-24"))?.remaining == 12)
    #expect(record.activeSupply(on: day("2026-05-24")) == nil)
    let library = Library(prescriptions: [record])
    let today = day("2026-05-02")
    #expect(library.agenda(on: today).map(\.date) == [day("2026-05-05")])
    let plan = ReminderPlan(library: library, settings: .init(enabled: true), now: today.webDate)
    #expect(plan.requests.isEmpty)
    record.pauseLog = [2, 6, 7, 7, 8, 10].map { record.startDate.adding($0 - 1) }
    let supply = try #require(record.activeSupply(on: day("2026-05-12")))
    #expect(supply.remaining == 8)
    #expect(supply.daysLeft == 8)
    #expect(supply.lastDay == day("2026-05-20"))
    #expect(supply.orderDay == day("2026-05-10"))
    #expect(record.reminderForecast(from: day("2026-05-12")) == [supply])

    record.pauseLog = [day("2026-04-25"), day("2026-05-02")]
    #expect(record.supply(on: day("2026-05-02"))?.remaining == 10)
    record.pauseLog = [day("2026-05-03")]
    record.startSupply = 2
    #expect(record.supply(on: day("2026-05-04"))?.lastDay == day("2026-05-02"))
}

@Test func pausedPrescriptionKeepsDistinctRenewalAndExpiryEvents() {
    let today = day("2026-05-03")
    var record = example()
    record.pauseLog = [today]
    record.renewalDate = today.adding(7)
    record.expiryDate = record.renewalDate
    let events = Library(prescriptions: [record]).agenda(on: today)
    #expect(events.map(\.kind) == [.expiry, .renewal])
    #expect(Set(events.map(\.id)).count == 2)
    #expect(events.allSatisfy { $0.date == today.adding(7) })
}
