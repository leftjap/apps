import XCTest

// 1분 미만 세션 — 저장하기를 누르면 저장할지 묻는다. 취소하면 완료 화면에 남고, 저장하지 않기를 고르면 기록 없이 홈으로
// 간다 (2026-12-25 점검: 저장된 세션 61개 중 10개가 1분 미만이었다).
final class ShortSessionUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    func testSavingUnderOneMinuteAsksFirst() {
        let app = XCUIApplication()
        app.launchArguments = ["--seq", "login,demoCards,simFlip,endSession"]
        app.launch()
        let save = app.staticTexts["저장하기"]
        XCTAssertTrue(save.waitForExistence(timeout: 10), "완료(06) 화면이 안 뜸\n\(app.debugDescription)")

        save.tap()
        XCTAssertTrue(app.alerts["1분이 안 되는 기록이에요"].waitForExistence(timeout: 5), "묻지 않고 저장함\n\(app.debugDescription)")
        for b in ["저장하지 않기", "저장하기", "취소"] {
            XCTAssertTrue(app.alerts.buttons[b].exists, "'\(b)' 버튼이 없음\n\(app.debugDescription)")
        }
        app.alerts.buttons["취소"].tap()
        XCTAssertTrue(app.staticTexts["이만큼 읽었어요"].waitForExistence(timeout: 3), "취소했는데 완료 화면을 벗어남")

        save.tap()
        app.alerts.buttons["저장하지 않기"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["home.avatar"].waitForExistence(timeout: 5), "저장하지 않기 뒤 홈이 아님\n\(app.debugDescription)")
    }
}
