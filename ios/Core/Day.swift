import Foundation

/// A date on a calendar, independent of time zone. The web form stores YYYY-MM-DD at UTC midnight.
struct Day: Hashable, Comparable, Codable, Sendable, Identifiable {
    private static let utc = TimeZone(secondsFromGMT: 0)!
    private let midnight: Date
    var id: Date { midnight }
    var webDate: Date { midnight }

    static func calendar(in zone: TimeZone = .current) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar
    }

    init(webDate: Date) {
        midnight = Self.calendar(in: Self.utc).startOfDay(for: webDate)
    }

    init(local date: Date = .now, zone: TimeZone = .current) {
        let parts = Self.calendar(in: zone).dateComponents([.year, .month, .day], from: date)
        midnight = Self.calendar(in: Self.utc).date(from: parts)!
    }

    var components: DateComponents {
        Self.calendar(in: Self.utc).dateComponents([.year, .month, .day], from: midnight)
    }

    /// Noon avoids a skipped local midnight when the clock changes.
    func localDate(in zone: TimeZone = .current) -> Date {
        var parts = components
        parts.hour = 12
        return Self.calendar(in: zone).date(from: parts) ?? midnight
    }

    func adding(_ days: Int) -> Day {
        // Only UTC midnights are involved in this arithmetic.
        Day(webDate: midnight.addingTimeInterval(TimeInterval(days) * 86_400))
    }

    func distance(to other: Day) -> Int {
        Int((other.midnight.timeIntervalSince(midnight) / 86_400).rounded())
    }

    static func < (lhs: Day, rhs: Day) -> Bool { lhs.midnight < rhs.midnight }

    var short: String { localDate().formatted(.dateTime.day().month(.abbreviated)) }
    var full: String { localDate().formatted(date: .abbreviated, time: .omitted) }
    var iso: String {
        let c = components
        return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
    }
}
