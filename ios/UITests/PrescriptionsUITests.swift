import XCTest

/// Use an isolated temporary library, even in a locally configured build.
/// These tests never sign in, access someone’s prescriptions or request alerts.
@MainActor
final class PrescriptionsUITests: XCTestCase {
    private func launch(_ options: [String] = [], reset: Bool = true) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-isolated-ui-tests"] + (reset ? ["-reset-library"] : []) + options
        app.launch()
        return app
    }

    private func tap(_ item: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(item.waitForExistence(timeout: 8), "Expected \(item)", file: file, line: line)
        item.tap()
    }

    private func enter(_ value: String, in id: String, app: XCUIApplication) {
        let field = app.textFields[id]
        tap(field)
        field.typeText(value)
    }

    private func add(_ name: String, supply: String = "28", app: XCUIApplication) {
        tap(app.buttons["prescription.add"])
        enter(name, in: "prescription.name", app: app)
        enter("28", in: "prescription.pack", app: app)
        enter("1", in: "prescription.daily", app: app)
        enter(supply, in: "prescription.amount", app: app)
        tap(app.buttons["prescription.save"])
        XCTAssertTrue(app.buttons["prescription.row"].firstMatch.waitForExistence(timeout: 8))
    }

    func testSupplyAndDuplicateDeliverySurviveRelaunch() {
        let app = launch()
        add("Example pack", app: app)
        tap(app.buttons["prescription.row"].firstMatch)
        let amount = app.staticTexts["stock.amount"]
        XCTAssertTrue(amount.waitForExistence(timeout: 5))
        XCTAssertEqual(amount.label, "27")
        tap(app.buttons["delivery.add"])
        tap(app.buttons["delivery.save"])
        XCTAssertTrue(app.buttons["delivery.add"].waitForExistence(timeout: 5))
        XCTAssertEqual(amount.label, "55")
        tap(app.buttons["delivery.add"])
        tap(app.buttons["delivery.save"])
        tap(app.alerts.buttons["Cancel"])
        tap(app.navigationBars.buttons["Cancel"])
        app.terminate()
        let relaunched = launch(reset: false)
        tap(relaunched.buttons["prescription.row"].firstMatch)
        XCTAssertTrue(relaunched.staticTexts["stock.amount"].waitForExistence(timeout: 5))
        XCTAssertEqual(relaunched.staticTexts["stock.amount"].label, "55")
    }

    func testUndoCorrectAndRemoveDelivery() {
        let app = launch()
        add("Example pack", app: app)
        tap(app.buttons["prescription.row"].firstMatch)
        let amount = app.staticTexts["stock.amount"]
        func expectStock(_ value: String, line: UInt = #line) {
            let matches = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", value), object: amount)
            XCTAssertEqual(XCTWaiter.wait(for: [matches], timeout: 8), .completed, "Expected \(value)", line: line)
        }
        expectStock("27")
        tap(app.buttons["delivery.add"])
        tap(app.buttons["delivery.save"])
        expectStock("55")
        tap(app.buttons["delivery.undo"])
        expectStock("27")
        XCTAssertFalse(app.buttons["delivery.undo"].exists)

        tap(app.buttons["delivery.add"])
        tap(app.buttons["delivery.save"])
        expectStock("55")
        let entry = app.buttons["delivery.entry"]
        for _ in 0..<6 where !entry.exists || !entry.isHittable { app.swipeUp() }
        attach("history", app: app)
        tap(entry)
        tap(app.buttons["2 packs"])
        attach("correct", app: app)
        tap(app.buttons["delivery.save"])
        for _ in 0..<6 where !amount.exists || !amount.isHittable { app.swipeDown() }
        expectStock("83")

        for _ in 0..<6 where !entry.exists || !entry.isHittable { app.swipeUp() }
        tap(entry)
        let remove = app.buttons["delivery.remove"]
        for _ in 0..<3 where !remove.exists || !remove.isHittable { app.swipeUp() }
        tap(remove)
        tap(app.alerts.buttons["Remove"])
        XCTAssertTrue(entry.waitForNonExistence(timeout: 8))
        attach("removed", app: app)
        for _ in 0..<6 where !amount.exists || !amount.isHittable { app.swipeDown() }
        expectStock("27")
    }

    func testMarkOrderedUntilTheDeliveryArrives() {
        let app = launch()
        add("Example pack", app: app)
        tap(app.buttons["prescription.row"].firstMatch)
        let mark = app.buttons["order.add"]
        tap(mark)
        XCTAssertTrue(app.buttons["order.cancel"].waitForExistence(timeout: 8))
        attach("ordered", app: app)
        tap(app.buttons["order.cancel"])
        XCTAssertTrue(mark.waitForExistence(timeout: 8))

        tap(mark)
        tap(app.navigationBars.buttons["Prescriptions"])
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Ordered")).firstMatch
            .waitForExistence(timeout: 8))
        attach("ordered-list", app: app)
        tap(app.buttons["prescription.row"].firstMatch)
        tap(app.buttons["delivery.add"])
        tap(app.buttons["delivery.save"])
        XCTAssertTrue(mark.waitForExistence(timeout: 8))
        // Undoing the delivery reopens the order.
        tap(app.buttons["delivery.undo"])
        XCTAssertTrue(app.buttons["order.cancel"].waitForExistence(timeout: 8))
    }

    private func attach(_ name: String, app: XCUIApplication) {
        let picture = XCTAttachment(screenshot: app.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }

    func testCalendarAndSettingsFromDeviceWelcome() {
        let app = launch(["-show-welcome"])
        tap(app.buttons["use-device"])
        tap(app.tabBars.buttons["Calendar"])
        XCTAssertTrue(app.buttons["Today"].waitForExistence(timeout: 5))
        tap(app.tabBars.buttons["Settings"])
        tap(app.buttons["Categories"])
        tap(app.buttons["New Category"].firstMatch)
        enter("Regular", in: "category.name", app: app)
        tap(app.navigationBars.buttons["Save"])
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Regular")).firstMatch.waitForExistence(timeout: 5))
    }

    func testIncompleteEntryCannotCreateAndCancelDiscards() {
        let app = launch()
        tap(app.buttons["prescription.add"])
        enter("Example pack", in: "prescription.name", app: app)
        tap(app.buttons["prescription.save"])
        tap(app.alerts.buttons["OK"])
        tap(app.navigationBars.buttons["Cancel"])
        tap(app.buttons["Discard Changes"])
        XCTAssertTrue(app.buttons["prescription.add"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["prescription.row"].firstMatch.exists)
    }

    func testSearchSortAndFilter() {
        let app = launch()
        add("Zinc pack", supply: "5", app: app)
        add("Apple pack", app: app)
        let rows = app.buttons.matching(identifier: "prescription.row")
        func expectRows(_ names: [String], line: UInt = #line) {
            let matches = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                let labels = rows.allElementsBoundByIndex.map(\.label)
                return labels.count == names.count && zip(labels, names).allSatisfy { $0.hasPrefix($1) }
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [matches], timeout: 8), .completed,
                           "Expected \(names)", line: line)
        }
        // Order date puts the pack that is running out first; name does not.
        expectRows(["Zinc pack", "Apple pack"])
        tap(app.buttons["Filter and Sort"])
        tap(app.buttons["Name"])
        expectRows(["Apple pack", "Zinc pack"])

        tap(app.buttons["Filter and Sort"])
        tap(app.buttons["Due to order"].firstMatch)
        expectRows(["Zinc pack"])
        tap(app.buttons["Filter and Sort"])
        tap(app.buttons["Clear Filters"])
        expectRows(["Apple pack", "Zinc pack"])

        let search = app.searchFields.firstMatch
        tap(search)
        search.typeText("appl")
        expectRows(["Apple pack"])
        search.typeText("zz")
        XCTAssertTrue(app.staticTexts["No matches"].waitForExistence(timeout: 5))
        tap(app.buttons["Clear Filters"])
        expectRows(["Apple pack", "Zinc pack"])
    }

    func testLargeTextDarkModeAndReorderPreview() {
        let app = launch(["-AppleInterfaceStyle", "Dark", "-UIPreferredContentSizeCategoryName",
                          "UICTContentSizeCategoryAccessibilityL"])
        add("Evening pack", app: app)
        tap(app.buttons["Reorder List"])
        tap(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Evening pack")).firstMatch)
        XCTAssertTrue(app.buttons["Share Reorder List"].waitForExistence(timeout: 5))
        tap(app.buttons["Done"])
    }
}
