import Foundation
import Testing
@testable import PrescriptionsCore

@Test func orderListIncludesOnlySelectedFieldsAndNoPrivateReferences() {
    let today = day("2026-05-01")
    var pack = example(stock: 28)
    pack.name = "Morning\npack"
    pack.notes = "Sensitive notes"
    pack.categoryID = "private-category"
    pack.photos = [PackPhoto(remoteURL: "https://example.invalid/token")]
    let excluded = example()
    let library = Library(prescriptions: [pack, excluded])
    let plain = OrderList(library: library, selected: [pack.id], today: today, includeDates: false)
    #expect(plain.text == "Reorder list · \(today.full)\n\n• Morning pack (28 per pack)")
    let withDates = OrderList(library: library, selected: [pack.id], today: today, includeDates: true)
    #expect(withDates.text == plain.text + " · Reorder by \(day("2026-05-18").full)")
    #expect(OrderList(library: library, selected: [], today: today, includeDates: true).text.isEmpty)
}
