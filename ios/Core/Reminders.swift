import Foundation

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
        var id: String { "stock-" + day.iso }
        // Do not put medication names, IDs or account details on the Lock Screen.
        var body: String { count == 1 ? "Check your supply and next order date." : "Check your supplies and upcoming orders." }
    }

    let requests: [Request]
    let omitted: Int

    init(library: Library, settings: ReminderSettings, now: Date, zone: TimeZone = .current, limit: Int = 60) {
        let calendar = Day.calendar(in: zone)
        let today = Day(local: now, zone: zone)
        var dates = [Day: Set<String>]()
        if settings.enabled {
            for record in library.prescriptions {
                guard let supply = record.supply(on: today) else { continue }
                var days: Set<Day> = [supply.orderDay, supply.lastDay]
                for offset in Thresholds.effective(record.thresholds, defaults: library.defaults) {
                    days.insert(supply.lastDay.adding(-offset))
                }
                if supply.orderDay < today && supply.lastDay >= today { days.insert(today) }
                for day in days where day >= today {
                    dates[day, default: []].insert(record.id)
                }
            }
        }
        let candidates = dates.keys.sorted().compactMap { day -> Request? in
            guard let time = calendar.date(bySettingHour: settings.hour, minute: settings.minute, second: 0,
                                           of: day.localDate(in: zone), matchingPolicy: .nextTime),
                  Day(local: time, zone: zone) == day, time > now else { return nil }
            return Request(day: day, time: time, count: dates[day]?.count ?? 0)
        }
        requests = Array(candidates.prefix(max(0, limit)))
        omitted = candidates.count - requests.count
    }
}
