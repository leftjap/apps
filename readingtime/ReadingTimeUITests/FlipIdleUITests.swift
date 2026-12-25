import XCTest

// 엎기 대기 만료 — 멈춘 채 앱을 떠나 제한 시간(기본 30분, 여기선 --flip-idle 4초)이 지나면 센서와 백그라운드 위치 세션을 끈다.
// 앱을 다시 열면 꺼 둔 센서가 살아나 엎기로 이어져야 한다 (2026-12-25 점검에서 추가).
// 합성 모션은 엔진이 센서를 켤 때마다 0초부터 다시 흐른다: 1초 엎기 → 3초 들기.
final class FlipIdleUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    func testSensorComesBackAfterIdleExpiry() {
        let app = XCUIApplication()
        app.launchArguments = ["--seq", "login,demoCards,start", "--sim-motion", "1:0.95,3:0.2", "--flip-idle", "4"]
        app.launch()
        let deny = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["허용 안 함"]
        if deny.waitForExistence(timeout: 4) { deny.tap() }

        let hint = app.staticTexts["탭하여 이어 읽기"]
        XCTAssertTrue(hint.waitForExistence(timeout: 15), "3초 들기 뒤 일시정지 화면이 안 뜸\n\(app.debugDescription)")
        let before = timerLabel(app)

        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 8)      // 4초 제한이 지나게 둔다
        app.activate()

        // 다시 열면 센서가 처음부터 → 1초 뒤 엎힘(기록 중, 검은 덮개) → 3초 뒤 들기(다시 일시정지, 시간이 늘어 있다)
        XCTAssertTrue(hint.waitForExistence(timeout: 5), "다시 연 화면이 일시정지가 아님")
        let deadline = Date().addingTimeInterval(12)
        while Date() < deadline, !(hint.exists && timerLabel(app) != before) { Thread.sleep(forTimeInterval: 0.3) }
        XCTAssertNotEqual(timerLabel(app), before, "앱을 다시 연 뒤 엎어도 기록이 이어지지 않음 — 센서가 꺼진 채다")
    }

    private func timerLabel(_ app: XCUIApplication) -> String {
        let t = app.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "^[0-9]+:[0-9]{2}:[0-9]{2}$")).firstMatch
        return t.exists ? t.label : ""
    }
}
