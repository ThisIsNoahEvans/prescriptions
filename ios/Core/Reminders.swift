import Foundation

/// Keep the values first displayed by the sheet even if an account listener
/// replaces the defaults while the user is editing.
struct ReminderDaysDraft: Equatable {
    let original: [Int]
    var days: [Int]

    init(_ current: [Int]) {
        original = current
        days = current
    }

    func change(to next: [Int]) -> Change? {
        next == original ? nil : .defaults(before: original, after: next)
    }
}

struct ReminderSettings: Codable, Equatable, Sendable {
    var enabled = false
    var hour = 9
    var minute = 0
}

struct ReminderPlan: Equatable, Sendable {
    struct Request: Equatable, Sendable {
        let day: Day
        let time: Date
        let count: Int
        var includesExpiry = false
        var id: String { "stock-" + day.iso }
        // Do not put medication names, IDs or account details on the Lock Screen.
        var body: String {
            if includesExpiry { return "Check your expiry dates and supply." }
            return count == 1 ? "Check your supply and next order date." : "Check your supplies and upcoming orders."
        }
    }

    let requests: [Request]
    let omitted: Int

    init(library: Library, settings: ReminderSettings, now: Date, zone: TimeZone = .current, limit: Int = 60) {
        let calendar = Day.calendar(in: zone)
        let today = Day(local: now, zone: zone)
        var dates = [Day: Set<String>]()
        var expiryDays = Set<Day>()
        if settings.enabled {
            for record in library.prescriptions where !record.isPaused {
                if let expiry = record.expiryDate {
                    for day in [expiry.adding(-7), expiry] where day >= today {
                        expiryDays.insert(day)
                        dates[day, default: []].insert(record.id)
                    }
                }
                let forecast = record.reminderForecast(from: today)
                let offsets = Thresholds.effective(record.thresholds, defaults: library.defaults)
                for (index, supply) in forecast.enumerated() {
                    var days: Set<Day> = [supply.orderDay, supply.lastDay]
                    for offset in offsets { days.insert(supply.lastDay.adding(-offset)) }
                    if supply.orderDay < supply.asOf && supply.lastDay >= supply.asOf { days.insert(supply.asOf) }
                    let next = forecast.indices.contains(index + 1) ? forecast[index + 1].asOf : nil
                    for day in days where day >= supply.asOf {
                        if let next, day >= next { continue }
                        // An order on its way quiets reorder prompts, not the last covered day.
                        if day != supply.lastDay && record.orderCovers(day) { continue }
                        dates[day, default: []].insert(record.id)
                    }
                }
            }
        }
        let candidates = dates.keys.sorted().compactMap { day -> Request? in
            guard let time = calendar.date(bySettingHour: settings.hour, minute: settings.minute, second: 0,
                                           of: day.localDate(in: zone), matchingPolicy: .nextTime),
                  Day(local: time, zone: zone) == day, time > now else { return nil }
            return Request(day: day, time: time, count: dates[day]?.count ?? 0,
                           includesExpiry: expiryDays.contains(day))
        }
        requests = Array(candidates.prefix(max(0, limit)))
        omitted = candidates.count - requests.count
    }
}
