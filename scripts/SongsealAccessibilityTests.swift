import XCTest

final class SongsealAccessibilityTests: XCTestCase {
    func testAccessibleTabActivation() {
        let app = XCUIApplication(bundleIdentifier: "app.songseal.mobile")
        app.launch()
        let decrypt = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Decrypt")).allElementsBoundByIndex
        let control = decrypt.first { $0.isHittable && $0.isEnabled }
        XCTAssertNotNil(control, "Decrypt must be exposed as an actionable accessibility element")
        guard let control else { return }
        control.tap()
        let password = app.secureTextFields.firstMatch
        XCTAssertTrue(password.waitForExistence(timeout: 15), "Decrypt password field must be exposed")
        let encrypt = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Encrypt")).allElementsBoundByIndex.first { $0.isHittable && $0.isEnabled }
        XCTAssertNotNil(encrypt)
        guard let encrypt else { return }
        encrypt.tap()
        let demo = app.buttons["Generate Demo Track"]
        XCTAssertTrue(demo.waitForExistence(timeout: 15), "Encrypt demo control must be exposed")
        XCTAssertTrue(demo.isEnabled)
    }
}
