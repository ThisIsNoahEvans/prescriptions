import Foundation
import Testing
@testable import PrescriptionsCore

@Suite("DataExport")
struct DataExportTests {
    private static func day(_ iso: String) -> Day {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withFullDate]
        return Day(webDate: formatter.date(from: iso)!)
    }

    private static let sampleTime = ISO8601DateFormatter().date(from: "2026-01-10T12:00:00Z")!

    private static func sampleLibrary() -> Library {
        let category = Category(id: "cat-1", name: "Heart", color: "#2563EB", createdAt: sampleTime)
        let aspirin = Prescription(
            id: "rx-a",
            name: "Aspirin",
            packSize: 28,
            dailyDose: 1,
            startDate: day("2026-01-01"),
            startSupply: 10,
            deliveries: [
                Delivery(id: "del-1", date: day("2026-01-05"), quantity: 28),
                Delivery(id: "del-2", date: day("2026-01-20"), quantity: 28)
            ],
            corrections: [
                DeliveryCorrection(id: "cor-1", deliveryID: "del-1", date: day("2026-01-06"), quantity: 30, correctedAt: sampleTime),
                DeliveryCorrection(id: "cor-2", deliveryID: "del-2", date: day("2026-01-20"), quantity: 0, correctedAt: sampleTime)
            ],
            categoryID: "cat-1",
            notes: "=SUM(A1:A2)",
            thresholds: [14, 7],
            bufferDays: 7,
            createdAt: sampleTime
        )
        let zyrtec = Prescription(
            id: "rx-b",
            name: "Zyrtec, 10mg",
            packSize: 30,
            dailyDose: 0,
            asNeeded: true,
            startDate: day("2026-01-01"),
            startSupply: 15,
            notes: "For allergies\nTake when needed",
            createdAt: sampleTime
        )
        return Library(prescriptions: [zyrtec, aspirin], categories: [category], defaults: [10])
    }

    @Test("csvCell escapes RFC 4180 characters and neutralises formula prefixes")
    func csvEscaping() {
        #expect(DataExport.csvCell("plain") == "plain")
        #expect(DataExport.csvCell("a,b") == "\"a,b\"")
        #expect(DataExport.csvCell("say \"hi\"") == "\"say \"\"hi\"\"\"")
        #expect(DataExport.csvCell("line1\nline2") == "\"line1\nline2\"")
        #expect(DataExport.csvCell("=1+1") == "'=1+1")
        #expect(DataExport.csvCell("+cmd") == "'+cmd")
        #expect(DataExport.csvCell("-cmd") == "'-cmd")
        #expect(DataExport.csvCell("@cmd") == "'@cmd")
        #expect(DataExport.csvCell("-5", isNumeric: true) == "-5")
    }

    @Test("prescriptionsCSV sorts by name, resolves categories, and handles as-needed")
    func prescriptionsCSV() {
        let csv = DataExport.prescriptionsCSV(from: Self.sampleLibrary(), on: Self.day("2026-01-10"))
        let lines = csv.trimmingCharacters(in: .whitespacesAndNewlines).components(separatedBy: "\r\n")
        #expect(lines.count == 3)
        #expect(lines[0].hasPrefix("Name,Category,Type,Daily Dose,Current Supply,Days Remaining,"))
        #expect(lines[1].hasPrefix("Aspirin,Heart,Daily,1,"))
        #expect(lines[1].contains(",1,2026-01-06,"))
        #expect(lines[1].contains(",14; 7,,"))
        #expect(lines[1].hasSuffix(",'=SUM(A1:A2)"))
        #expect(lines[2].hasPrefix("\"Zyrtec, 10mg\",,As needed,0,,,,"))
        #expect(lines[2].hasSuffix("\"For allergies\nTake when needed\""))
    }

    @Test("deliveriesCSV includes Corrected and Removed entries with originals")
    func deliveriesCSV() {
        let csv = DataExport.deliveriesCSV(from: Self.sampleLibrary())
        let lines = csv.trimmingCharacters(in: .whitespacesAndNewlines).components(separatedBy: "\r\n")
        #expect(lines.count == 3)
        #expect(lines[0] == "Prescription,Status,Date,Quantity,Original Date,Original Quantity,Corrected At")
        #expect(lines[1].hasPrefix("Aspirin,Removed,2026-01-20,0,2026-01-20,28,"))
        #expect(lines[2].hasPrefix("Aspirin,Corrected,2026-01-06,30,2026-01-05,28,"))
    }

    @Test("json outputs versioned structured backup")
    func jsonExport() throws {
        let data = try DataExport.json(from: Self.sampleLibrary(), exportedAt: Self.sampleTime)
        let decoded = try JSONDecoder().decode(DataExport.JSONPayload.self, from: data)
        #expect(decoded.version == 1)
        #expect(decoded.defaultReminderDays == [10])
        #expect(decoded.categories.count == 1)
        #expect(decoded.categories[0].name == "Heart")
        #expect(decoded.prescriptions.count == 2)
        #expect(decoded.prescriptions[0].name == "Aspirin")
        #expect(decoded.prescriptions[0].categoryName == "Heart")
        #expect(decoded.prescriptions[0].supplyLog.count == 2)
        #expect(decoded.prescriptions[0].supplyCorrections.count == 2)
    }

    @Test("report summarises prescriptions and deliveries")
    func reportSummary() {
        let report = DataExport.report(from: Self.sampleLibrary(), on: Self.day("2026-01-10"))
        #expect(report.dateStamp == "2026-01-10")
        #expect(report.prescriptionCount == 2)
        #expect(report.prescriptions[0].name == "Aspirin")
        #expect(report.prescriptions[0].category == "Heart")
        #expect(report.prescriptions[1].dose == "As needed")
        #expect(report.deliveries.count == 2)
        #expect(report.deliveries[0].status == "Removed")
        #expect(report.deliveries[1].status == "Corrected")
    }
}

@Test func pausedExportsKeepStockAndOmitDates() throws {
    var record = example()
    record.pauseLog = [record.startDate]
    let library = Library(prescriptions: [record])
    let today = record.startDate.adding(25)
    #expect(DataExport.prescriptionsCSV(from: library, on: today).contains(",Paused,1,9,,,,10,"))
    #expect(DataExport.report(from: library, on: today).dueCount == 0)
    let json = try DataExport.json(from: library)
    let payload = try JSONDecoder().decode(DataExport.JSONPayload.self, from: json)
    #expect(payload.prescriptions.first?.pauseLog == [record.startDate.iso])
}
