import Foundation

/// This is the entire payload of a user-initiated share. Keep the allow-list
/// small. No internal IDs, links, photos, sign-in info, categories or notes.
struct OrderList {
    let text: String

    init(library: Library, selected: Set<String>, today: Day, includeDates: Bool) {
        let rows = library.prescriptions.filter { selected.contains($0.id) }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
            .map { record in
                let name = record.name.split(whereSeparator: { $0.isNewline }).joined(separator: " ")
                var line = "• \(name) (\(record.packSize) per pack)"
                if includeDates, let order = record.openOrder(on: today), !order.late {
                    line += " · Ordered \(order.ordered.full)"
                } else if includeDates, let supply = record.activeSupply(on: today) {
                    if supply.exhausted { line += " · Check stock" }
                    else { line += " · Reorder by \(supply.orderDay.full)" }
                }
                return line
            }
        text = rows.isEmpty ? "" : (["Reorder list · \(today.full)", ""] + rows).joined(separator: "\n")
    }
}
