import SwiftUI
import UIKit

struct ExportScreen: View {
    @Environment(Tracker.self) private var tracker
    @State private var shareFile: ExportFile?
    @State private var error: String?

    private var deliveryCount: Int {
        tracker.library.prescriptions.reduce(0) { $0 + $1.deliveries.count }
    }

    private var hasAnyData: Bool {
        !tracker.library.prescriptions.isEmpty || !tracker.library.categories.isEmpty
    }

    var body: some View {
        let library = tracker.library
        Form {
            Section {
                LabeledContent("Prescriptions", value: "\(library.prescriptions.count)")
                LabeledContent("Categories", value: "\(library.categories.count)")
                LabeledContent("Deliveries", value: "\(deliveryCount)")
            }

            Section {
                Button {
                    exportPDF()
                } label: {
                    ActionLabel("PDF Report", systemImage: "doc.richtext")
                }
                .disabled(library.prescriptions.isEmpty)

                Button {
                    exportPrescriptionsCSV()
                } label: {
                    ActionLabel("Prescriptions CSV", systemImage: "tablecells")
                }
                .disabled(library.prescriptions.isEmpty)

                Button {
                    exportDeliveriesCSV()
                } label: {
                    ActionLabel("Deliveries CSV", systemImage: "shippingbox")
                }
                .disabled(deliveryCount == 0)

                Button {
                    exportJSON()
                } label: {
                    ActionLabel("JSON Backup", systemImage: "curlybraces")
                }
                .disabled(!hasAnyData)
            } header: {
                Text("Formats")
            } footer: {
                Text("Pack photos are not included in exports. Supply is an estimate based on recorded quantities and deliveries.")
            }
        }
        .navigationTitle("Export Data")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $shareFile) { file in
            ActivitySheet(url: file.url)
        }
        .notice($error, title: "Export Data")
    }

    private func writeTempFile(name: String, data: Data) throws -> ExportFile {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(name)
        try data.write(to: url, options: .atomic)
        return ExportFile(url: url)
    }

    private func exportPDF() {
        do {
            let today = Day()
            let report = DataExport.report(from: tracker.library, on: today)
            let data = ExportPDFRenderer.render(report)
            shareFile = try writeTempFile(name: "prescriptions-\(today.iso).pdf", data: data)
        } catch {
            self.error = friendlyError(error)
        }
    }

    private func exportPrescriptionsCSV() {
        do {
            let today = Day()
            let csv = DataExport.prescriptionsCSV(from: tracker.library, on: today)
            guard let data = csv.data(using: .utf8) else { throw TrackerError("Could not encode CSV export.") }
            shareFile = try writeTempFile(name: "prescriptions-\(today.iso).csv", data: data)
        } catch {
            self.error = friendlyError(error)
        }
    }

    private func exportDeliveriesCSV() {
        do {
            let today = Day()
            let csv = DataExport.deliveriesCSV(from: tracker.library)
            guard let data = csv.data(using: .utf8) else { throw TrackerError("Could not encode CSV export.") }
            shareFile = try writeTempFile(name: "deliveries-\(today.iso).csv", data: data)
        } catch {
            self.error = friendlyError(error)
        }
    }

    private func exportJSON() {
        do {
            let today = Day()
            let data = try DataExport.json(from: tracker.library)
            shareFile = try writeTempFile(name: "prescriptions-backup-\(today.iso).json", data: data)
        } catch {
            self.error = friendlyError(error)
        }
    }
}

private struct ExportFile: Identifiable {
    let url: URL
    var id: String { url.absoluteString }
}

private struct ActivitySheet: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [url], applicationActivities: nil)
    }

    func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}

private enum ExportPDFRenderer {
    static let pageSize = CGRect(x: 0, y: 0, width: 595, height: 842) // A4 at 72 dpi
    static let margin: CGFloat = 40
    static let contentWidth: CGFloat = 595 - 80

    static func render(_ report: DataExport.Report) -> Data {
        let renderer = UIGraphicsPDFRenderer(bounds: pageSize)
        return renderer.pdfData { context in
            let titleFont = UIFont.systemFont(ofSize: 18, weight: .bold)
            let sectionFont = UIFont.systemFont(ofSize: 13, weight: .semibold)
            let headerFont = UIFont.systemFont(ofSize: 9.5, weight: .semibold)
            let bodyFont = UIFont.systemFont(ofSize: 9.5, weight: .regular)
            let boldBodyFont = UIFont.systemFont(ofSize: 9.5, weight: .semibold)
            let mutedFont = UIFont.systemFont(ofSize: 8.5, weight: .regular)

            let primaryColor = UIColor(white: 0.1, alpha: 1)
            let mutedColor = UIColor(white: 0.4, alpha: 1)
            let accentColor = UIColor(red: 0.11, green: 0.23, blue: 0.54, alpha: 1)
            let lineColor = UIColor(white: 0.82, alpha: 1)

            var y: CGFloat = margin

            func beginPage() {
                context.beginPage()
                y = margin
            }

            func ensureSpace(_ height: CGFloat) {
                if y + height > pageSize.height - margin - 24 {
                    beginPage()
                }
            }

            func drawText(_ text: String, x: CGFloat, y: CGFloat, width: CGFloat, font: UIFont, color: UIColor) -> CGFloat {
                let paragraph = NSMutableParagraphStyle()
                paragraph.lineBreakMode = .byWordWrapping
                let attrs: [NSAttributedString.Key: Any] = [
                    .font: font,
                    .foregroundColor: color,
                    .paragraphStyle: paragraph
                ]
                let rect = (text as NSString).boundingRect(
                    with: CGSize(width: width, height: .greatestFiniteMagnitude),
                    options: [.usesLineFragmentOrigin, .usesFontLeading],
                    attributes: attrs,
                    context: nil
                )
                (text as NSString).draw(
                    in: CGRect(x: x, y: y, width: width, height: ceil(rect.height)),
                    withAttributes: attrs
                )
                return ceil(rect.height)
            }

            func drawRule(at yPos: CGFloat, color: UIColor = lineColor, width: CGFloat = 0.5) {
                let path = UIBezierPath()
                path.move(to: CGPoint(x: margin, y: yPos))
                path.addLine(to: CGPoint(x: pageSize.width - margin, y: yPos))
                color.setStroke()
                path.lineWidth = width
                path.stroke()
            }

            beginPage()

            y += drawText("Prescription Tracker Summary", x: margin, y: y, width: contentWidth, font: titleFont, color: accentColor) + 4
            let dueSummary = report.dueCount > 0 ? " · \(report.dueCount) due to reorder" : ""
            let rxLabel = report.prescriptionCount == 1 ? "prescription" : "prescriptions"
            y += drawText("Exported \(report.dateStamp) · \(report.prescriptionCount) \(rxLabel)\(dueSummary)",
                          x: margin, y: y, width: contentWidth, font: mutedFont, color: mutedColor) + 10
            drawRule(at: y, color: accentColor, width: 1.5)
            y += 14

            // Prescriptions table
            let colMed: CGFloat = margin
            let wMed: CGFloat = 190
            let colDose: CGFloat = colMed + wMed + 6
            let wDose: CGFloat = 68
            let colSupply: CGFloat = colDose + wDose + 6
            let wSupply: CGFloat = 78
            let colReorder: CGFloat = colSupply + wSupply + 6
            let wReorder: CGFloat = 72
            let colLast: CGFloat = colReorder + wReorder + 6
            let wLast: CGFloat = 72

            _ = drawText("Medication", x: colMed, y: y, width: wMed, font: headerFont, color: mutedColor)
            _ = drawText("Dose", x: colDose, y: y, width: wDose, font: headerFont, color: mutedColor)
            _ = drawText("Supply", x: colSupply, y: y, width: wSupply, font: headerFont, color: mutedColor)
            _ = drawText("Reorder By", x: colReorder, y: y, width: wReorder, font: headerFont, color: mutedColor)
            _ = drawText("Last Day", x: colLast, y: y, width: wLast, font: headerFont, color: mutedColor)
            y += 16
            drawRule(at: y)
            y += 6

            for row in report.prescriptions {
                let subtitle = [row.category, row.notes].filter { !$0.isEmpty }.joined(separator: " — ")
                let estimatedHeight: CGFloat = subtitle.isEmpty ? 22 : 38
                ensureSpace(estimatedHeight)

                var leftHeight = drawText(row.name, x: colMed, y: y, width: wMed, font: boldBodyFont, color: primaryColor)
                if !subtitle.isEmpty {
                    leftHeight += 2 + drawText(subtitle, x: colMed, y: y + leftHeight + 2, width: wMed, font: mutedFont, color: mutedColor)
                }
                let reorderText = row.isDue ? "\(row.reorderDate) (Due)" : row.reorderDate
                let h2 = drawText(row.dose, x: colDose, y: y, width: wDose, font: bodyFont, color: primaryColor)
                let h3 = drawText(row.supply, x: colSupply, y: y, width: wSupply, font: bodyFont, color: primaryColor)
                let h4 = drawText(reorderText, x: colReorder, y: y, width: wReorder, font: row.isDue ? boldBodyFont : bodyFont, color: primaryColor)
                let h5 = drawText(row.lastCoveredDate, x: colLast, y: y, width: wLast, font: bodyFont, color: primaryColor)

                y += max(leftHeight, h2, h3, h4, h5) + 6
                drawRule(at: y)
                y += 6
            }

            if !report.deliveries.isEmpty {
                ensureSpace(50)
                y += 14
                y += drawText("Delivery History (\(report.deliveries.count))", x: margin, y: y, width: contentWidth, font: sectionFont, color: primaryColor) + 8

                let dDate: CGFloat = margin
                let wDate: CGFloat = 90
                let dMed: CGFloat = dDate + wDate + 8
                let wDMed: CGFloat = 250
                let dQty: CGFloat = dMed + wDMed + 8
                let wDQty: CGFloat = 75
                let dStatus: CGFloat = dQty + wDQty + 8
                let wDStatus: CGFloat = 76

                _ = drawText("Date", x: dDate, y: y, width: wDate, font: headerFont, color: mutedColor)
                _ = drawText("Prescription", x: dMed, y: y, width: wDMed, font: headerFont, color: mutedColor)
                _ = drawText("Quantity", x: dQty, y: y, width: wDQty, font: headerFont, color: mutedColor)
                _ = drawText("Status", x: dStatus, y: y, width: wDStatus, font: headerFont, color: mutedColor)
                y += 16
                drawRule(at: y)
                y += 6

                for row in report.deliveries {
                    ensureSpace(20)
                    let h1 = drawText(row.date, x: dDate, y: y, width: wDate, font: bodyFont, color: primaryColor)
                    let h2 = drawText(row.prescriptionName, x: dMed, y: y, width: wDMed, font: bodyFont, color: primaryColor)
                    let h3 = drawText(row.quantity, x: dQty, y: y, width: wDQty, font: bodyFont, color: primaryColor)
                    let h4 = drawText(row.status, x: dStatus, y: y, width: wDStatus, font: bodyFont, color: primaryColor)
                    y += max(h1, h2, h3, h4) + 5
                    drawRule(at: y)
                    y += 5
                }
            }

            ensureSpace(32)
            y += 14
            _ = drawText(
                "Supply is an estimate based on the quantities and deliveries recorded. Always check remaining tablets and follow your prescription label.",
                x: margin, y: y, width: contentWidth, font: mutedFont, color: mutedColor
            )
        }
    }
}
