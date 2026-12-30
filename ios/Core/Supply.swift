import Foundation

struct Supply: Equatable, Sendable {
    let remaining: Decimal
    let daysLeft: Int
    let lastDay: Day
    let orderDay: Day
    let startsLater: Bool
    let hasCoverage: Bool
    let gap: Bool
    let asOf: Day

    var orderIn: Int { asOf.distance(to: orderDay) }
    var exhausted: Bool { !hasCoverage || lastDay < asOf }
    var needsOrder: Bool { orderIn <= 0 || exhausted }

    var orderLabel: String {
        if exhausted { return "Out of stock" }
        switch orderIn {
        case ..<0: return "Order overdue by \(-orderIn) \(orderIn == -1 ? "day" : "days")"
        case 0: return "Order today"
        case 1: return "Order tomorrow"
        default: return "Order by \(orderDay.full)"
        }
    }
}

extension Prescription {
    // Stable sorting preserves the last entry on a repeated date, as on the web.
    var dosePhases: [DoseChange] {
        var phases = [DoseChange(effectiveDate: startDate, dailyDose: dailyDose)]
        for change in (doseChanges ?? []).sorted(by: { $0.effectiveDate < $1.effectiveDate }) {
            let date = max(startDate, change.effectiveDate)
            if phases.last?.effectiveDate == date { phases.removeLast() }
            phases.append(DoseChange(effectiveDate: date, dailyDose: change.dailyDose))
        }
        return phases
    }

    func activeDose(on date: Day) -> Decimal {
        let phases = dosePhases
        return phases.last { $0.effectiveDate <= date }?.dailyDose ?? phases[0].dailyDose
    }

    /// Calculate in segments between arrivals. A stock gap cannot consume a
    /// later pack. The delivery day's use comes out after the delivery.
    func supply(on today: Day) -> Supply? {
        guard !isAsNeeded else { return nil }
        var tally = Balance(self)
        for arrival in received.filter({ $0.date <= today }).sorted(by: { $0.date < $1.date }) {
            guard tally.receive(arrival) else { return nil }
        }
        return tally.estimate(on: today)
    }

    /// A paused balance is still visible, but has no actionable dates.
    func activeSupply(on today: Day) -> Supply? {
        isPaused ? nil : supply(on: today)
    }

    /// A future delivery never changes today's stock. To schedule notifications
    /// while the app is closed, compute the balance as of each arrival in one pass.
    func reminderForecast(from today: Day) -> [Supply] {
        guard !isAsNeeded, !isPaused else { return [] }
        var moments = [Supply]()
        var tally = Balance(self)
        var date = today
        for arrival in received.sorted(by: { $0.date < $1.date }) {
            if arrival.date > date {
                if let estimate = tally.estimate(on: date) { moments.append(estimate) }
                date = arrival.date
            }
            guard tally.receive(arrival) else { return moments }
        }
        if let estimate = tally.estimate(on: date) { moments.append(estimate) }
        return moments
    }

    private struct Balance {
        let record: Prescription
        let phases: [DoseChange]
        var stock: Decimal
        var cursor: Day
        var gap = false

        init(_ record: Prescription) {
            self.record = record
            phases = record.dosePhases
            stock = Decimal(record.startSupply)
            cursor = record.startDate
        }

        // Stock includes the pause day's dose. Skip the following days
        // through the resume date, even across deliveries and stock gaps.
        func activeDays(from begin: Day, until end: Day, asOf today: Day) -> Int {
            var count = max(0, begin.distance(to: end))
            let log = record.pauseLog ?? []
            for i in stride(from: 0, to: log.count, by: 2) {
                let start = max(begin, log[i].adding(1))
                let stop = min(end, (i + 1 < log.count ? log[i + 1] : today).adding(1))
                count -= max(0, start.distance(to: stop))
            }
            return count
        }

        func lastCovered(_ doses: Int, on today: Day) -> Day {
            guard doses > 0 else { return cursor }
            var last = cursor.adding(doses - 1)
            let log = record.pauseLog ?? []
            for i in stride(from: 0, to: log.count, by: 2) {
                let start = log[i].adding(1)
                if last < start { break }
                let stop = (i + 1 < log.count ? log[i + 1] : today).adding(1)
                last = last.adding(max(0, max(start, cursor).distance(to: stop)))
            }
            return last
        }

        /// Total required from the last arrival up to (but excluding) end.
        func required(before end: Day) -> Decimal {
            var total: Decimal = 0
            var until = end
            for phase in phases.reversed() where phase.effectiveDate < end {
                let start = max(cursor, phase.effectiveDate)
                guard start < until else { break }
                total += Decimal(activeDays(from: start, until: until, asOf: end)) * phase.dailyDose
                if start == cursor { break }
                until = start
            }
            return total
        }

        mutating func receive(_ arrival: Delivery) -> Bool {
            guard arrival.quantity > 0 else { return false }
            let consumed = required(before: arrival.date)
            gap = gap || consumed > stock
            stock = max(0, stock - consumed) + Decimal(arrival.quantity)
            cursor = max(cursor, arrival.date)
            return true
        }

        // Stop at the first uncovered dose, even if a later dose would fit.
        func coveredDays(on today: Day) -> Int? {
            var available = stock
            var days = 0
            for (index, phase) in phases.enumerated() {
                let start = max(cursor, phase.effectiveDate)
                if index + 1 < phases.count {
                    let length = activeDays(from: start, until: phases[index + 1].effectiveDate, asOf: today)
                    guard length > 0 else { continue }
                    let needed = Decimal(length) * phase.dailyDose
                    if available >= needed {
                        available -= needed
                        days += length
                        continue
                    }
                }
                var quotient = available / phase.dailyDose
                guard !quotient.isNaN, quotient >= 0, quotient <= Decimal(3_000_000 - days) else { return nil }
                var rounded = Decimal()
                NSDecimalRound(&rounded, &quotient, 0, .down)
                return days + NSDecimalNumber(decimal: rounded).intValue
            }
            return nil
        }

        func estimate(on today: Day) -> Supply? {
            guard phases.allSatisfy({ !$0.dailyDose.isNaN && $0.dailyDose > 0 }),
                  record.startSupply >= 0, Thresholds.range.contains(record.bufferDays),
                  let fullDays = coveredDays(on: today) else { return nil }
            let elapsed = activeDays(from: cursor, until: today.adding(1), asOf: today)
            let last = lastCovered(fullDays, on: today)
            guard let year = last.components.year, (1...9999).contains(year) else { return nil }
            return Supply(
                remaining: max(0, stock - required(before: today.adding(1))),
                daysLeft: max(0, fullDays - elapsed),
                lastDay: last, orderDay: last.adding(-record.bufferDays),
                startsLater: today < record.startDate, hasCoverage: fullDays > 0, gap: gap, asOf: today
            )
        }
    }
}

/// An order still waiting for its delivery. src/utils/purchaseOrder.ts matches this.
struct OpenOrder: Equatable, Sendable {
    let ordered: Day
    /// Last day the delivery is expected. Nil without a lead time (as needed).
    let expected: Day?
    /// True once `expected` has passed with nothing logged.
    let late: Bool
}

extension Prescription {
    /// True if a delivery logged after the order, and dated from the order day, is in by `day`.
    private func orderArrived(_ order: PurchaseOrder, by day: Day) -> Bool {
        history.dropFirst(max(0, order.logCount)).contains { entry in
            guard let delivery = entry.current else { return false }
            return delivery.date >= order.date && delivery.date <= day
        }
    }

    func openOrder(on today: Day) -> OpenOrder? {
        guard let order, !orderArrived(order, by: today) else { return nil }
        let expected = isAsNeeded ? nil : order.date.adding(bufferDays)
        return OpenOrder(ordered: order.date, expected: expected, late: expected.map { today > $0 } ?? false)
    }

    /// An order placed on `day`, completed by the next delivery logged.
    func newOrder(on day: Day) -> PurchaseOrder {
        PurchaseOrder(date: day, logCount: deliveries.count)
    }

    /// An order on its way that has not become late.
    func awaitsDelivery(on today: Day) -> Bool {
        openOrder(on: today).map { !$0.late } ?? false
    }

    /// Whether the order covers a reorder prompt dated `day`: it falls within
    /// the lead time and the delivery has not arrived by then.
    func orderCovers(_ day: Day) -> Bool {
        guard let order, !isAsNeeded else { return false }
        return day <= order.date.adding(bufferDays) && !orderArrived(order, by: day)
    }
}

struct AgendaEvent: Identifiable, Equatable, Sendable {
    enum Kind: Equatable, Sendable {
        case delivery(Delivery), reorder, runOut, expiry, renewal
        var title: String {
            switch self {
            case .delivery(let entry): return "Delivery · \(entry.quantity) tablets"
            case .reorder: return "Reorder"
            case .expiry: return "Expiry date"
            case .renewal: return "Renew with doctor"
            case .runOut: return "Last covered day"
            }
        }

        var symbol: String {
            switch self {
            case .delivery: return "shippingbox.fill"
            case .reorder: return "cart.fill"
            case .expiry: return "hourglass"
            case .renewal: return "stethoscope"
            case .runOut: return "calendar.badge.clock"
            }
        }
    }

    let date: Day
    let prescriptionID: String
    let kind: Kind
    var usesFutureDelivery = false
    var id: String {
        switch kind {
        case .delivery(let entry): return "\(prescriptionID):delivery:\(entry.id)"
        case .reorder: return "\(prescriptionID):reorder:\(date.iso)"
        case .expiry: return "\(prescriptionID):expiry:\(date.iso)"
        case .renewal: return "\(prescriptionID):renewal:\(date.iso)"
        case .runOut: return "\(prescriptionID):last:\(date.iso)"
        }
    }
}

extension Library {
    func agenda(on today: Day) -> [AgendaEvent] {
        prescriptions.flatMap { prescription -> [AgendaEvent] in
            let id = prescription.id
            var events = prescription.received.map {
                AgendaEvent(date: $0.date, prescriptionID: id, kind: .delivery($0))
            }
            if let expiry = prescription.expiryDate {
                events.append(.init(date: expiry, prescriptionID: id, kind: .expiry))
            }
            if let renewal = prescription.renewalDate {
                events.append(.init(date: renewal, prescriptionID: id, kind: .renewal))
            }
            let forecast = prescription.reminderForecast(from: today)
            for (index, supply) in forecast.enumerated() {
                let next = forecast.indices.contains(index + 1) ? forecast[index + 1].asOf : nil
                func belongs(_ date: Day) -> Bool {
                    if index > 0 && date < supply.asOf { return false }
                    if let next, date >= next { return false }
                    return true
                }
                if belongs(supply.orderDay) && !prescription.orderCovers(supply.orderDay) {
                    events.append(.init(date: supply.orderDay, prescriptionID: id,
                                        kind: .reorder, usesFutureDelivery: index > 0))
                }
                if supply.hasCoverage && belongs(supply.lastDay) {
                    events.append(.init(date: supply.lastDay, prescriptionID: id,
                                        kind: .runOut, usesFutureDelivery: index > 0))
                }
            }
            return events
        }.sorted { ($0.date, $0.id) < ($1.date, $1.id) }
    }
}
