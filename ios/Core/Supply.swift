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
    /// Calculate in segments between arrivals, not once per elapsed day. A gap cannot
    /// consume a later pack. The delivery day's use comes out after the delivery.
    func supply(on today: Day) -> Supply? {
        guard dailyDose > 0, !dailyDose.isNaN, startSupply >= 0, Thresholds.range.contains(bufferDays) else {
            return nil
        }
        var stock = Decimal(startSupply)
        var cursor = startDate
        var gap = false
        for arrival in deliveries.filter({ $0.date <= today }).sorted(by: { $0.date < $1.date }) {
            guard arrival.quantity > 0 else { return nil }
            let elapsed = max(0, cursor.distance(to: arrival.date))
            let consumed = Decimal(elapsed) * dailyDose
            gap = gap || consumed > stock
            stock = max(0, stock - consumed) + Decimal(arrival.quantity)
            cursor = max(cursor, arrival.date)
        }
        var quotient = stock / dailyDose
        guard !quotient.isNaN, quotient >= 0, quotient <= 3_000_000 else { return nil }
        var rounded = Decimal()
        NSDecimalRound(&rounded, &quotient, 0, .down)
        let fullDays = NSDecimalNumber(decimal: rounded).intValue
        let elapsed = max(0, cursor.distance(to: today) + 1)
        let last = cursor.adding(max(0, fullDays - 1))
        guard let year = last.components.year, (1...9999).contains(year) else { return nil }
        return Supply(
            remaining: max(0, stock - Decimal(elapsed) * dailyDose),
            daysLeft: max(0, fullDays - elapsed),
            lastDay: last, orderDay: last.adding(-bufferDays),
            startsLater: today < startDate, hasCoverage: fullDays > 0, gap: gap, asOf: today
        )
    }
}

struct AgendaEvent: Identifiable, Equatable, Sendable {
    enum Kind: Equatable, Sendable {
        case delivery(Delivery), reorder, runOut
        var title: String {
            switch self {
            case .delivery(let entry): return "Delivery · \(entry.quantity) tablets"
            case .reorder: return "Reorder"
            case .runOut: return "Last covered day"
            }
        }

        var symbol: String {
            switch self {
            case .delivery: return "shippingbox.fill"
            case .reorder: return "cart.fill"
            case .runOut: return "calendar.badge.clock"
            }
        }
    }

    let date: Day
    let prescriptionID: String
    let kind: Kind
    var id: String {
        switch kind {
        case .delivery(let entry): return "\(prescriptionID):delivery:\(entry.id)"
        case .reorder: return "\(prescriptionID):reorder"
        case .runOut: return "\(prescriptionID):last"
        }
    }
}

extension Library {
    func agenda(on today: Day) -> [AgendaEvent] {
        prescriptions.flatMap { prescription -> [AgendaEvent] in
            let id = prescription.id
            var events = prescription.deliveries.map {
                AgendaEvent(date: $0.date, prescriptionID: id, kind: .delivery($0))
            }
            if let supply = prescription.supply(on: today) {
                events.append(.init(date: supply.orderDay, prescriptionID: id, kind: .reorder))
                if supply.hasCoverage {
                    events.append(.init(date: supply.lastDay, prescriptionID: id, kind: .runOut))
                }
            }
            return events
        }.sorted { ($0.date, $0.id) < ($1.date, $1.id) }
    }
}
