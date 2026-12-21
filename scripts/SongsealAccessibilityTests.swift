import XCTest

final class SongsealAccessibilityTests: XCTestCase {
    func testAccessibleTabActivation() {
        let app = XCUIApplication(bundleIdentifier: "app.songseal.mobile")
        app.launch()
        let decrypt = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Decrypt"))
        let deadline = Date().addingTimeInterval(30)
        var control: XCUIElement?
        repeat {
            control = decrypt.allElementsBoundByIndex.first { $0.isHittable && $0.isEnabled }
            if control != nil { break }
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        } while Date() < deadline
        if control == nil {
            let evidence = XCTAttachment(string: app.debugDescription)
            evidence.lifetime = .keepAlways
            add(evidence)
        }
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
