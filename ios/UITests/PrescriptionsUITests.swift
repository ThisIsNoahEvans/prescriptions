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

    private func dismissKeyboard(in app: XCUIApplication) {
        let dismiss = app.toolbars.buttons["Done"]
        if dismiss.exists && dismiss.isHittable { dismiss.tap() }
    }

    private func reveal(_ field: XCUIElement, in app: XCUIApplication) {
        let list = app.collectionViews.firstMatch
        let from = list.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.72))
        let to = list.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35))
        for _ in 0..<10 {
            if field.exists && field.isHittable { return }
            from.press(forDuration: 0.05, thenDragTo: to)
        }
    }

    // A hosted accessibility lookup can itself consume the entire waiter deadline.
    // Read the result synchronously first, then allow a pending transition to finish.
    private func waitForFocus(_ focused: Bool, on field: XCUIElement) -> Bool {
        let predicate = NSPredicate(format: "hasKeyboardFocus == %@", NSNumber(value: focused))
        if predicate.evaluate(with: field) { return true }
        let expectation = XCTNSPredicateExpectation(predicate: predicate, object: field)
        return XCTWaiter.wait(for: [expectation], timeout: 15) == .completed
    }

    private func expectFocus(_ field: XCUIElement, _ message: String,
                             file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(waitForFocus(true, on: field), message, file: file, line: line)
    }

    private func enter(_ value: String, in id: String, app: XCUIApplication) {
        let field = app.textFields[id]
        // The software keyboard can cover the next row even when XCTest finds it.
        dismissKeyboard(in: app)
        if !field.exists || !field.isHittable { reveal(field, in: app) }
        tap(field)
        expectFocus(field, "Expected \(id) to gain focus")
        field.typeText(value)
    }

    private func openNewPrescription(in app: XCUIApplication,
                                     file: StaticString = #filePath, line: UInt = #line) {
        let button = app.buttons["prescription.add"]
        let name = app.textFields["prescription.name"]
        func fail(_ reason: String) {
            attach(reason, app: app)
            let hierarchy = XCTAttachment(string: app.debugDescription)
            hierarchy.name = "Add Prescription hierarchy"
            hierarchy.lifetime = .keepAlways
            add(hierarchy)
            XCTFail(reason, file: file, line: line)
        }

        guard button.waitForExistence(timeout: 15),
              button.wait(for: \.isEnabled, toEqual: true, timeout: 15),
              button.wait(for: \.isHittable, toEqual: true, timeout: 15) else {
            return fail("Add Prescription was not ready")
        }

        // A cold launch can swallow the toolbar tap. Never retry over a sheet
        // or let reveal() scroll the underlying list while it is presenting.
        for attempt in 1...2 {
            button.tap()
            if name.waitForExistence(timeout: 15) { return }
            if app.navigationBars["New Prescription"].exists || app.buttons["prescription.save"].exists {
                if name.exists { return }
                return fail("New Prescription opened without the name field")
            }
            guard app.navigationBars["Prescriptions"].exists,
                  button.exists, button.isEnabled, button.isHittable else {
                if name.exists { return }
                return fail("Add Prescription left the list without a usable editor")
            }
            if attempt == 2 { return fail("Still on the Prescriptions list after two Add taps") }
        }
    }

    private func add(_ name: String, supply: String = "28", app: XCUIApplication) {
        openNewPrescription(in: app)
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

    func testPauseSurvivesRelaunchAndResumesWithTheSameBalance() {
        let app = launch()
        add("Test pack", app: app)
        tap(app.buttons["prescription.row"].firstMatch)
        tap(app.buttons["tracking.pause"])
        XCTAssertTrue(app.buttons["tracking.resume"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["order.add"].exists)
        app.terminate()
        let reopened = launch(reset: false)
        tap(reopened.buttons["prescription.row"].firstMatch)
        tap(reopened.buttons["tracking.resume"])
        XCTAssertTrue(reopened.buttons["order.add"].waitForExistence(timeout: 8))
        XCTAssertEqual(reopened.staticTexts["stock.amount"].label, "27")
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
        func failCorrection(_ reason: String, line: UInt = #line) {
            attach(reason, app: app)
            let hierarchy = XCTAttachment(string: app.debugDescription)
            hierarchy.name = "Delivery accessibility hierarchy"
            hierarchy.lifetime = .keepAlways
            add(hierarchy)
            XCTFail(reason, line: line)
        }

        func openCorrection() {
            for _ in 0..<6 {
                if entry.exists && entry.isHittable { break }
                app.swipeUp()
            }
            guard entry.exists && entry.isHittable else {
                return failCorrection("Delivery history row not hittable after scrolling")
            }
            attach("history", app: app)
            entry.tap()
            let editor = app.navigationBars["Correct Delivery"]
            guard editor.exists || editor.waitForExistence(timeout: 8) else {
                return failCorrection("Correct Delivery did not open after tapping history")
            }
        }

        openCorrection()
        let twoPacks = app.buttons["2 packs"]
        guard twoPacks.exists || twoPacks.waitForExistence(timeout: 8),
              twoPacks.isHittable || twoPacks.wait(for: \.isHittable, toEqual: true, timeout: 8) else {
            return failCorrection("Correct Delivery opened but 2 packs was not hittable")
        }
        twoPacks.tap()
        attach("correct", app: app)
        tap(app.buttons["delivery.save"])
        for _ in 0..<6 where !amount.exists || !amount.isHittable { app.swipeDown() }
        expectStock("83")

        openCorrection()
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
        openNewPrescription(in: app)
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
        func selectMenuItem(_ title: String, line: UInt = #line) {
            tap(app.buttons["Filter and Sort"], line: line)
            let item = app.buttons[title].firstMatch
            XCTAssertTrue(item.waitForExistence(timeout: 8), line: line)
            XCTAssertTrue(item.wait(for: \.isHittable, toEqual: true, timeout: 8), line: line)
            item.tap()
            // A missed hosted tap leaves the menu open. Never reopen a dismissed
            // menu or toggle an already applied due filter back off.
            if !item.waitForNonExistence(timeout: 4), item.isHittable,
               title != "Due to order" || !app.buttons["Clear Filters"].exists {
                item.tap()
            }
            XCTAssertTrue(item.waitForNonExistence(timeout: 8), "Menu stayed open after \(title)", line: line)
        }

        selectMenuItem("Name")
        expectRows(["Apple pack", "Zinc pack"])

        let summary = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "1 to reorder")).firstMatch
        selectMenuItem("Due to order")
        XCTAssertEqual(summary.value as? String, "Filtering")
        expectRows(["Zinc pack"])
        selectMenuItem("Clear Filters")
        XCTAssertEqual(summary.value as? String, "Showing all")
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
        let device = XCUIDevice.shared
        let originalAppearance = device.appearance
        defer { device.appearance = originalAppearance }
        device.appearance = .dark
        let app = launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"])
        XCTAssertEqual(device.appearance, .dark)
        add("Evening pack", app: app)
        tap(app.buttons["Reorder List"])
        // The library behind the sheet also has a button named for this pack.
        let form = app.collectionViews.containing(.switch, identifier: "Include estimated order dates")
        let row = form.buttons.element(matching: NSPredicate(format: "label BEGINSWITH %@", "Evening pack"))
        let preview = form.staticTexts.element(matching: NSPredicate(format: "label CONTAINS %@", "Evening pack (28 per pack)"))
        let share = form.buttons["Share Reorder List"]

        func setSelected(_ selected: Bool, line: UInt = #line) {
            XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: 8), line: line)
            XCTAssertEqual(row.isSelected, !selected, line: line)
            // The hosted simulator missed 50 ms taps inside this row in both
            // directions. Give it one deliberate press, never a second toggle.
            row.press(forDuration: 0.2)
            XCTAssertTrue(row.wait(for: \.isSelected, toEqual: selected, timeout: 5),
                          "Expected reorder row selection to become \(selected)", line: line)
        }

        setSelected(true)
        XCTAssertTrue(preview.waitForExistence(timeout: 5))
        XCTAssertTrue(share.waitForExistence(timeout: 5))
        attach("large-text-dark-reorder-preview", app: app)

        setSelected(false)
        XCTAssertTrue(preview.waitForNonExistence(timeout: 5))
        XCTAssertTrue(share.waitForNonExistence(timeout: 5))
        tap(app.buttons["Done"])
    }

    func testNumberRowLabelsAtDefaultTextSize() {
        assertNumberRowLabels(launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL"]))
    }

    func testNumberRowLabelsAtAccessibilityLargeTextSize() {
        assertNumberRowLabels(launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]))
    }

    private func assertNumberRowLabels(_ app: XCUIApplication) {
        func enterAndCheck(_ value: String, in identifier: String, label: String,
                           file: StaticString = #filePath, line: UInt = #line) {
            enter(value, in: identifier, app: app)
            assertLabel(label, for: identifier, app: app, file: file, line: line)
        }

        openNewPrescription(in: app)
        enter("Example pack", in: "prescription.name", app: app)
        enterAndCheck("28", in: "prescription.pack", label: "Tablets per pack")
        enterAndCheck("1", in: "prescription.daily", label: "Tablets per day")
        enterAndCheck("28", in: "prescription.amount", label: "Starting tablets")
        let dismiss = app.toolbars.buttons["Done"]
        if dismiss.exists && dismiss.isHittable { dismiss.tap() }
        assertLabel("Days to reorder", for: "prescription.buffer", app: app)
        tap(app.buttons["prescription.save"])

        tap(app.buttons["prescription.row"].firstMatch)
        tap(app.buttons["delivery.add"])
        assertLabel("Tablets received", for: "delivery.quantity", app: app)
    }

    private func assertLabel(_ label: String, for identifier: String, app: XCUIApplication,
                             file: StaticString = #filePath, line: UInt = #line) {
        let field = app.textFields[identifier]
        for _ in 0..<10 where !field.exists { app.collectionViews.firstMatch.swipeUp() }
        XCTAssertTrue(field.waitForExistence(timeout: 8), "Expected \(identifier)", file: file, line: line)
        XCTAssertEqual(field.label, label, file: file, line: line)
    }

    private func revealTap(_ field: XCUIElement, offset: CGVector, in app: XCUIApplication) -> Bool {
        let list = app.collectionViews.firstMatch
        let keyboard = app.keyboards.firstMatch
        let done = app.toolbars.buttons["Done"]
        let navigation = app.navigationBars.firstMatch
        for attempt in 0...10 {
            let viewport = list.frame.intersection(app.frame)
            var top = viewport.minY
            var bottom = viewport.maxY
            if navigation.exists { top = max(top, navigation.frame.maxY) }
            if keyboard.exists { bottom = min(bottom, keyboard.frame.minY) }
            if done.exists { bottom = min(bottom, done.frame.minY) }
            guard bottom > top else { return false }

            // A partially visible field can be hittable while its value is clipped.
            var scrollBack = false
            if field.exists {
                let point = field.coordinate(withNormalizedOffset: offset).screenPoint
                if point.y > top && point.y < bottom && field.isHittable { return true }
                scrollBack = point.y <= top
            }
            guard attempt < 10 else { break }
            let middle = (top + bottom) / 2
            let distance = (bottom - top) * (scrollBack ? -0.18 : 0.18)
            let origin = app.coordinate(withNormalizedOffset: .zero)
            let start = origin.withOffset(CGVector(dx: viewport.midX, dy: middle + distance))
            let end = origin.withOffset(CGVector(dx: viewport.midX, dy: middle - distance))
            start.press(forDuration: 0.05, thenDragTo: end)
        }
        return false
    }

    func testLargeTextNumberRowsFocusAnywhere() {
        let app = launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"])
        openNewPrescription(in: app)

        func assertTapsFocus(_ id: String, app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
            let field = app.textFields[id]
            let keyboard = app.keyboards.firstMatch
            let offsets: [(String, CGFloat)] = [("label", 0.15), ("middle", 0.5), ("value", 0.85)]
            for (part, dy) in offsets {
                let offset = CGVector(dx: 0.5, dy: dy)
                let context = "\(id) \(part) \(offset), \(ProcessInfo.processInfo.operatingSystemVersionString)"
                func fail(_ reason: String) {
                    attach(context, app: app)
                    XCTFail("\(context): \(reason), keyboard visible: \(keyboard.exists)", file: file, line: line)
                }

                // Keep the original name-to-pack transition. Every other tap starts fresh.
                if part != "label" || id != "prescription.pack" {
                    dismissKeyboard(in: app)
                    // On iOS 26.5 a Done tap can leave the decimal pad and its
                    // toolbar in place. Retry only dismissal, never the field tap.
                    if !keyboard.waitForNonExistence(timeout: 4) {
                        dismissKeyboard(in: app)
                        guard keyboard.waitForNonExistence(timeout: 4) else {
                            return fail("Keyboard did not dismiss")
                        }
                    }
                    // The accessory can outlive the keyboard during dismissal.
                    guard app.toolbars.buttons["Done"].waitForNonExistence(timeout: 4) else {
                        return fail("Keyboard toolbar did not dismiss")
                    }
                }
                guard revealTap(field, offset: offset, in: app) else {
                    return fail("Tap position is outside the visible form")
                }
                guard waitForFocus(false, on: field) else {
                    return fail("Field already focused before tap")
                }
                let target = field.coordinate(withNormalizedOffset: offset)
                let point = target.screenPoint
                let frame = field.frame
                guard frame.contains(point) else {
                    return fail("Tap at \(point) moved outside field \(frame)")
                }
                let hadKeyboard = keyboard.exists
                target.tap()
                guard waitForFocus(true, on: field) else {
                    return fail("No focus after tap at \(point), keyboard before: \(hadKeyboard), " +
                                "field before: \(frame), after: \(field.frame)")
                }
            }
        }

        // Start focused on the name field to match the original failure condition.
        enter("Evening pack", in: "prescription.name", app: app)
        assertTapsFocus("prescription.pack", app: app)
        app.textFields["prescription.pack"].typeText("28")
        assertTapsFocus("prescription.daily", app: app)
        app.textFields["prescription.daily"].typeText("1")
        assertTapsFocus("prescription.amount", app: app)
        app.textFields["prescription.amount"].typeText("28")
        assertTapsFocus("prescription.buffer", app: app)
        tap(app.buttons["prescription.save"])

        tap(app.buttons["prescription.row"].firstMatch)
        tap(app.buttons["delivery.add"])
        assertTapsFocus("delivery.quantity", app: app)
    }
}
