import Foundation

enum DataExport {
    static let jsonVersion = 1

    /// Escapes a single CSV cell according to RFC 4180 and neutralises spreadsheet
    /// formula injection for string values starting with =, +, -, @, tab, or CR.
    static func csvCell(_ value: String, isNumeric: Bool = false) -> String {
        var text = value
        if !isNumeric, let first = text.first, "=+-\t\r@".contains(first) {
            text = "'\(text)"
        }
        if text.contains(where: { ",\"\n\r".contains($0) }) {
            let escaped = text.replacingOccurrences(of: "\"", with: "\"\"")
            return "\"\(escaped)\""
        }
        return text
    }

    private static func csvRow(_ cells: [(String, Bool)]) -> String {
        cells.map { csvCell($0.0, isNumeric: $0.1) }.joined(separator: ",")
    }

    private static func textCell(_ value: String) -> (String, Bool) { (value, false) }
    private static func numCell(_ value: String) -> (String, Bool) { (value, true) }

    static func isoTimestamp(_ date: Date) -> String {
        date.formatted(.iso8601.year().month().day().time(includingFractionalSeconds: true).timeZone(separator: .omitted))
    }

    static func sortedPrescriptions(_ prescriptions: [Prescription]) -> [Prescription] {
        prescriptions.sorted {
            $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending
        }
    }

    static func prescriptionsCSV(from library: Library, on today: Day) -> String {
        let header = csvRow([
            "Name",
            "Category",
            "Type",
            "Daily Dose",
            "Current Supply",
            "Days Remaining",
            "Run Out Date",
            "Reorder Date",
            "Reorder Lead Time (Days)",
            "Pack Size",
            "Start Date",
            "Start Supply",
            "Active Deliveries",
            "Last Delivery Date",
            "Reminder Thresholds (Days)",
            "Daily Reminders",
            "Notes"
        ].map(textCell))

        let rows = sortedPrescriptions(library.prescriptions).map { prescription -> String in
            let stock = prescription.supply(on: today)
            let supply = prescription.isPaused ? nil : stock
            let active = prescription.received
            let lastDelivery = active.map(\.date).max()?.iso ?? ""
            let category = library.category(prescription.categoryID)?.name ?? ""
            let dailyDose = prescription.isAsNeeded ? "0" : prescription.dailyDose.display
            let thresholds = prescription.thresholds.map { $0.map(String.init).joined(separator: "; ") } ?? ""

            return csvRow([
                textCell(prescription.name),
                textCell(category),
                textCell(prescription.isPaused ? "Paused" : prescription.isAsNeeded ? "As needed" : "Daily"),
                numCell(dailyDose),
                numCell(stock.map { $0.remaining.display } ?? ""),
                numCell(supply.map { String($0.daysLeft) } ?? ""),
                textCell(supply.flatMap { $0.hasCoverage ? $0.lastDay.iso : nil } ?? ""),
                textCell(supply?.orderDay.iso ?? ""),
                numCell(String(prescription.bufferDays)),
                numCell(String(prescription.packSize)),
                textCell(prescription.startDate.iso),
                numCell(String(prescription.startSupply)),
                numCell(String(active.count)),
                textCell(lastDelivery),
                textCell(thresholds),
                textCell(""),
                textCell(prescription.notes)
            ])
        }

        return ([header] + rows).joined(separator: "\r\n") + "\r\n"
    }

    static func deliveriesCSV(from library: Library) -> String {
        let header = csvRow([
            "Prescription",
            "Status",
            "Date",
            "Quantity",
            "Original Date",
            "Original Quantity",
            "Corrected At"
        ].map(textCell))

        struct Row {
            let prescriptionName: String
            let status: String
            let date: String
            let quantity: Int
            let originalDate: String
            let originalQuantity: Int
            let correctedAt: String
        }

        var entries: [Row] = []
        for prescription in library.prescriptions {
            for record in prescription.history {
                let status: String
                if record.removed {
                    status = "Removed"
                } else if record.correction != nil {
                    status = "Corrected"
                } else {
                    status = "Active"
                }
                entries.append(Row(
                    prescriptionName: prescription.name,
                    status: status,
                    date: record.date.iso,
                    quantity: record.current?.quantity ?? 0,
                    originalDate: record.original.date.iso,
                    originalQuantity: record.original.quantity,
                    correctedAt: record.correction.map { isoTimestamp($0.correctedAt) } ?? ""
                ))
            }
        }

        entries.sort { lhs, rhs in
            if lhs.date != rhs.date { return lhs.date > rhs.date }
            return lhs.prescriptionName.localizedCaseInsensitiveCompare(rhs.prescriptionName) == .orderedAscending
        }

        let rows = entries.map { row in
            csvRow([
                textCell(row.prescriptionName),
                textCell(row.status),
                textCell(row.date),
                numCell(String(row.quantity)),
                textCell(row.originalDate),
                numCell(String(row.originalQuantity)),
                textCell(row.correctedAt)
            ])
        }

        return ([header] + rows).joined(separator: "\r\n") + "\r\n"
    }

    struct JSONPayload: Codable, Sendable {
        struct ExportCategory: Codable, Sendable {
            let id: String
            let name: String
            let color: String
            let createdAt: String
        }

        struct ExportSupplyLog: Codable, Sendable {
            let eventId: String?
            let date: String
            let quantity: Int
        }

        struct ExportCorrection: Codable, Sendable {
            let correctionId: String
            let deliveryId: String
            let date: String
            let quantity: Int
            let correctedAt: String
        }

        struct ExportPrescription: Codable, Sendable {
            let id: String
            let name: String
            let categoryId: String?
            let categoryName: String?
            let packSize: Int
            let dailyDose: Double
            let asNeeded: Bool
            let pauseLog: [String]
            let startDate: String
            let startSupply: Int
            let reorderBufferDays: Int
            let emailThresholds: [Int]?
            let notes: String
            let supplyLog: [ExportSupplyLog]
            let supplyCorrections: [ExportCorrection]
            let createdAt: String
        }

        let version: Int
        let exportedAt: String
        let defaultReminderDays: [Int]
        let categories: [ExportCategory]
        let prescriptions: [ExportPrescription]
    }

    static func json(from library: Library, exportedAt: Date = .now) throws -> Data {
        let sortedCategories = library.categories.sorted {
            $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending
        }

        let payload = JSONPayload(
            version: jsonVersion,
            exportedAt: isoTimestamp(exportedAt),
            defaultReminderDays: library.defaults,
            categories: sortedCategories.map {
                JSONPayload.ExportCategory(
                    id: $0.id,
                    name: $0.name,
                    color: $0.color,
                    createdAt: isoTimestamp($0.createdAt)
                )
            },
            prescriptions: sortedPrescriptions(library.prescriptions).map { p in
                JSONPayload.ExportPrescription(
                    id: p.id,
                    name: p.name,
                    categoryId: p.categoryID,
                    categoryName: library.category(p.categoryID)?.name,
                    packSize: p.packSize,
                    dailyDose: NSDecimalNumber(decimal: p.dailyDose).doubleValue,
                    asNeeded: p.isAsNeeded,
                    pauseLog: (p.pauseLog ?? []).map(\.iso),
                    startDate: p.startDate.iso,
                    startSupply: p.startSupply,
                    reorderBufferDays: p.bufferDays,
                    emailThresholds: p.thresholds,
                    notes: p.notes,
                    supplyLog: p.deliveries.map {
                        JSONPayload.ExportSupplyLog(
                            eventId: $0.id,
                            date: $0.date.iso,
                            quantity: $0.quantity
                        )
                    },
                    supplyCorrections: p.corrections.map {
                        JSONPayload.ExportCorrection(
                            correctionId: $0.id,
                            deliveryId: $0.deliveryID,
                            date: $0.date.iso,
                            quantity: $0.quantity,
                            correctedAt: isoTimestamp($0.correctedAt)
                        )
                    },
                    createdAt: isoTimestamp(p.createdAt)
                )
            }
        )

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return try encoder.encode(payload)
    }

    struct Report: Equatable, Sendable {
        struct PrescriptionRow: Equatable, Sendable {
            let name: String
            let category: String
            let dose: String
            let supply: String
            let reorderDate: String
            let lastCoveredDate: String
            let leadTime: String
            let isDue: Bool
            let notes: String
        }

        struct DeliveryRow: Equatable, Sendable {
            let date: String
            let prescriptionName: String
            let quantity: String
            let status: String
        }

        let dateStamp: String
        let prescriptionCount: Int
        let dueCount: Int
        let prescriptions: [PrescriptionRow]
        let deliveries: [DeliveryRow]
    }

    static func report(from library: Library, on today: Day) -> Report {
        let items = sortedPrescriptions(library.prescriptions)
        var dueCount = 0

        let prescriptionRows = items.map { p -> Report.PrescriptionRow in
            let stock = p.supply(on: today)
            let supply = p.isPaused ? nil : stock
            let isDue = supply?.needsOrder ?? false
            if isDue { dueCount += 1 }
            let category = library.category(p.categoryID)?.name ?? ""
            let dose = p.isPaused ? "Paused" : p.isAsNeeded ? "As needed" : "\(p.dailyDose.display) / day"
            let supplyText = p.isPaused ? (stock?.remaining.display ?? "—") : p.isAsNeeded
                ? "—"
                : supply.map { "\($0.remaining.display) (\($0.daysLeft)d)" } ?? "—"
            let lastCovered = supply.flatMap { $0.hasCoverage ? $0.lastDay.iso : nil } ?? "—"
            let reorder = supply?.orderDay.iso ?? "—"

            return Report.PrescriptionRow(
                name: p.name,
                category: category,
                dose: dose,
                supply: supplyText,
                reorderDate: reorder,
                lastCoveredDate: lastCovered,
                leadTime: "\(p.bufferDays)d",
                isDue: isDue,
                notes: p.notes
            )
        }

        var deliveries: [Report.DeliveryRow] = []
        for p in items {
            for record in p.history {
                let status: String
                if record.removed {
                    status = "Removed"
                } else if record.correction != nil {
                    status = "Corrected"
                } else {
                    status = "Active"
                }
                deliveries.append(Report.DeliveryRow(
                    date: record.date.iso,
                    prescriptionName: p.name,
                    quantity: String(record.current?.quantity ?? 0),
                    status: status
                ))
            }
        }
        deliveries.sort { lhs, rhs in
            if lhs.date != rhs.date { return lhs.date > rhs.date }
            return lhs.prescriptionName.localizedCaseInsensitiveCompare(rhs.prescriptionName) == .orderedAscending
        }

        return Report(
            dateStamp: today.iso,
            prescriptionCount: items.count,
            dueCount: dueCount,
            prescriptions: prescriptionRows,
            deliveries: deliveries
        )
    }
}
