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

enum WorkingDays {
    // GOV.UK England and Wales dates for first use offline.
    static let bundled = Set("""
    2025-01-01 2025-04-18 2025-04-21 2025-05-05 2025-05-26 2025-08-25 2025-12-25 2025-12-26
    2026-01-01 2026-04-03 2026-04-06 2026-05-04 2026-05-25 2026-08-31 2026-12-25 2026-12-28
    2027-01-01 2027-03-26 2027-03-29 2027-05-03 2027-05-31 2027-08-30 2027-12-27 2027-12-28
    2028-01-03 2028-04-14 2028-04-17 2028-05-01 2028-05-29 2028-08-28 2028-12-25 2028-12-26
    2029-01-01 2029-03-30 2029-04-02 2029-05-07 2029-05-28 2029-08-27 2029-12-25 2029-12-26
    """.split(whereSeparator: { $0.isWhitespace }).map(String.init))

    static func reminder(before lastDay: Day, offset: Int, holidays: Set<String> = bundled) -> Day {
        guard offset == 10 else { return lastDay.adding(-offset) }
        let calendar = Day.calendar(in: TimeZone(secondsFromGMT: 0)!)
        var day = lastDay
        var remaining = offset
        while remaining > 0 {
            day = day.adding(-1)
            let weekday = calendar.component(.weekday, from: day.webDate)
            if (2...6).contains(weekday) && !holidays.contains(day.iso) { remaining -= 1 }
        }
        return day
    }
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

    init(library: Library, settings: ReminderSettings, now: Date, zone: TimeZone = .current, limit: Int = 60,
         holidays: Set<String> = WorkingDays.bundled) {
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
                    for offset in offsets {
                        days.insert(WorkingDays.reminder(before: supply.lastDay, offset: offset, holidays: holidays))
                    }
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
