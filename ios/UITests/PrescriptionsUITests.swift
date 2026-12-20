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

    private func add(_ name: String, app: XCUIApplication) {
        tap(app.buttons["prescription.add"])
        enter(name, in: "prescription.name", app: app)
        enter("28", in: "prescription.pack", app: app)
        enter("1", in: "prescription.daily", app: app)
        enter("28", in: "prescription.amount", app: app)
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
