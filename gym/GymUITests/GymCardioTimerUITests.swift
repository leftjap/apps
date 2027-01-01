import XCTest

// 유산소 타이머 (사용자 2026-12-30, 시안 A) — 실제 앱에서 시작·유지·저장·되돌리기·종료를 확인한다.
// 카드 안 Text 는 식별자가 전부 "cardio-card" 로 덮이므로 타이머는 접근성 라벨로 찾는다.
final class GymCardioTimerUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func timer(_ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "유산소 타이머")).firstMatch
    }
    /// "1시간 2분 3초" → 초. 타이머가 없으면 nil.
    private func seconds(_ app: XCUIApplication) -> Int? {
        let t = timer(app)
        guard t.exists, let v = t.value as? String else { return nil }
        return v.split(separator: " ").reduce(0) { sum, part in
            let n = Int(part.filter(\.isNumber)) ?? 0
            return sum + (part.hasSuffix("시간") ? n * 3600 : part.hasSuffix("분") ? n * 60 : n)
        }
    }
    private func texts(_ app: XCUIApplication) -> [XCUIElement] {
        app.staticTexts.allElementsBoundByIndex.filter { $0.identifier == "cardio-card" }
    }
    private func hero(_ app: XCUIApplication) -> (label: String, frame: CGRect) {
        texts(app).map { ($0.label, $0.frame) }.max { $0.1.height < $1.1.height } ?? ("(none)", .zero)
    }
    private func label(_ app: XCUIApplication) -> String {
        texts(app).first { $0.label.hasPrefix("시간") && $0.frame.height < 40 }?.label ?? "(none)"
    }
    private func tapHero(_ app: XCUIApplication, x: CGFloat? = nil) {
        let f = hero(app).frame
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x ?? f.midX, dy: f.midY)).tap()
    }
    private func shot(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot()); a.name = name; a.lifetime = .keepAlways; add(a)
    }
    private func finish(_ app: XCUIApplication) {
        app.staticTexts["session-end"].tap()
        XCTAssertTrue(app.buttons["action-finish"].waitForExistence(timeout: 5))
        app.buttons["action-finish"].tap()
        XCTAssertTrue(app.staticTexts["TOTAL"].waitForExistence(timeout: 5))
    }
    private func launchRunning(_ sec: Int) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--reset", "--fake-signin", "--route", "session",
                               "--demo-cardio", "--cardio-timer", "\(sec)"]
        app.launch()
        XCTAssertTrue(timer(app).waitForExistence(timeout: 15))
        return app
    }

    func testTimerStartsOnCardAndSurvivesHomeBackgroundAndRelaunch() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--reset", "--fake-signin", "--empty-session"]
        app.launch()
        XCTAssertTrue(app.staticTexts["NEW SESSION"].waitForExistence(timeout: 15))
        app.buttons["유산소"].tap()
        XCTAssertTrue(app.buttons["addex-treadmill"].waitForExistence(timeout: 5))
        app.buttons["addex-treadmill"].tap()
        let picked = Date()
        app.finishPickingExercises()
        XCTAssertTrue(timer(app).waitForExistence(timeout: 5), "카드가 나오면 누르지 않아도 타이머가 돈다")
        XCTAssertEqual(label(app), "시간 · 미입력")

        // 벽시계와의 차이가 끝까지 일정해야 한다 (화면을 떠난 동안에도 센다).
        // 값을 읽기 전후 시각 사이에 있으면 맞는 것으로 본다.
        let before = Date().timeIntervalSince(picked)
        let first = try XCTUnwrap(seconds(app))
        XCTAssertLessThanOrEqual(Double(first), Date().timeIntervalSince(picked) + 1)
        let lag = before - Double(first)
        func assertInStep(_ what: String) throws {
            let lo = Date().timeIntervalSince(picked)
            let v = Double(try XCTUnwrap(seconds(app), what))
            let hi = Date().timeIntervalSince(picked)
            XCTAssertGreaterThanOrEqual(v, lo - lag - 2, what)
            XCTAssertLessThanOrEqual(v, hi - lag + 2, what)
        }
        Thread.sleep(forTimeInterval: 3)
        try assertInStep("같은 화면")
        shot(app, "timer-just-started")

        app.buttons["session-home"].firstMatch.tap()
        XCTAssertTrue(app.buttons["home-resume"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 3)
        app.buttons["home-resume"].tap()
        XCTAssertTrue(timer(app).waitForExistence(timeout: 5))
        try assertInStep("홈에 다녀옴")

        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 5)
        app.activate()
        XCTAssertTrue(timer(app).waitForExistence(timeout: 5))
        try assertInStep("다른 앱에 다녀옴")

        app.terminate()
        Thread.sleep(forTimeInterval: 3)
        app.launchArguments = ["--fake-signin", "--route", "session"]
        app.launch()
        XCTAssertTrue(timer(app).waitForExistence(timeout: 15))
        try assertInStep("앱을 다시 켬")
    }

    // 직전 기록(15분)이 있을 때: 1분 전에는 직전 기록이 회색으로 보이고, 1분이 지나면 타이머를 따라간다.
    func testPreviousRecordGivesWayToTimerAfterOneMinute() {
        let app = launchRunning(40)
        XCTAssertEqual(label(app), "시간 · 직전 기록")
        XCTAssertEqual(hero(app).label, "15")
        shot(app, "timer-previous-record")
        let y = hero(app).frame.midY
        let deadline = Date().addingTimeInterval(30)
        while label(app) != "시간 · 타이머", Date() < deadline { Thread.sleep(forTimeInterval: 0.5) }
        XCTAssertEqual(label(app), "시간 · 타이머")
        XCTAssertEqual(hero(app).label, "1")
        XCTAssertEqual(hero(app).frame.midY, y, accuracy: 0.5)
    }

    func testTimerValueIsSavedWithoutLayoutShiftAndUndoContinues() throws {
        let app = launchRunning(1094)
        XCTAssertEqual(label(app), "시간 · 타이머")
        XCTAssertEqual(hero(app).label, "18")
        shot(app, "timer-running")
        let heroFrame = hero(app).frame
        let card = app.otherElements["cardio-card"].firstMatch

        card.swipeLeft(); Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(label(app), "시간 · 저장됨")
        XCTAssertEqual(hero(app).label, "18")
        XCTAssertTrue(texts(app).contains { $0.label == "+3분" }, "타이머 자리에 직전(15분) 대비 칩")
        XCTAssertFalse(timer(app).exists, "저장하면 타이머가 사라진다")
        XCTAssertEqual(hero(app).frame.midY, heroFrame.midY, accuracy: 0.5, "저장할 때 숫자가 움직이지 않는다")
        shot(app, "timer-saved")

        Thread.sleep(forTimeInterval: 8)
        card.swipeRight()
        XCTAssertTrue(timer(app).waitForExistence(timeout: 5))
        let resumed = try XCTUnwrap(seconds(app))
        XCTAssertGreaterThanOrEqual(resumed, 1094)
        Thread.sleep(forTimeInterval: 2)
        XCTAssertGreaterThan(try XCTUnwrap(seconds(app)), resumed, "되돌리면 이어서 잰다")
        XCTAssertEqual(label(app), "시간 · 타이머")
        XCTAssertEqual(hero(app).frame.midY, heroFrame.midY, accuracy: 0.5)
    }

    func testTypedTimeWinsWhileTimerKeepsRunning() throws {
        let app = launchRunning(724)
        // 키패드를 열었다 그대로 닫으면 입력이 아니다 — 큰 숫자가 계속 타이머를 따라간다.
        tapHero(app)
        XCTAssertTrue(app.buttons["keypad-done"].waitForExistence(timeout: 5))
        app.buttons["keypad-done"].tap()
        Thread.sleep(forTimeInterval: 0.8)
        XCTAssertEqual(label(app), "시간 · 타이머")

        // ± 는 보이는 값에서 1분
        tapHero(app, x: app.windows.firstMatch.frame.width - 24)
        Thread.sleep(forTimeInterval: 0.8)
        XCTAssertEqual(hero(app).label, "13")
        XCTAssertEqual(label(app), "시간")

        tapHero(app)
        XCTAssertTrue(app.buttons["keypad-done"].waitForExistence(timeout: 5))
        for k in ["1", "8"] { app.buttons["keypad-key-\(k)"].tap() }
        app.buttons["keypad-done"].tap()
        Thread.sleep(forTimeInterval: 0.8)
        XCTAssertEqual(hero(app).label, "18")
        let a = try XCTUnwrap(seconds(app)); Thread.sleep(forTimeInterval: 2)
        XCTAssertGreaterThan(try XCTUnwrap(seconds(app)), a, "직접 넣어도 타이머는 돈다")
        shot(app, "timer-typed")

        finish(app)
        XCTAssertTrue(app.staticTexts["18분"].exists, "직접 넣은 값은 저장하지 않고 종료해도 남는다")
    }

    func testEndingWithoutSavingLeavesNoCardioRecord() {
        let app = launchRunning(1500)
        XCTAssertEqual(hero(app).label, "25")
        // 남길 기록이 없으면 그렇다고 알리고, 빈 요약 대신 홈으로 간다.
        app.staticTexts["session-end"].tap()
        XCTAssertTrue(app.staticTexts["완료한 기록이 없어 저장되지 않습니다"].waitForExistence(timeout: 5))
        app.buttons["action-finish"].tap()
        XCTAssertTrue(app.buttons["home-stats"].waitForExistence(timeout: 5))
        shot(app, "timer-discarded-home")
        XCTAssertFalse(app.staticTexts["TOTAL"].exists, "타이머만 돈 시간은 기록이 아니다")
        XCTAssertFalse(app.buttons["home-resume"].exists)
    }

    func testTimerPastAnHourFitsTheCard() throws {
        let app = launchRunning(6129)
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(seconds(app)), 6129)
        XCTAssertEqual(hero(app).label, "102")
        let t = timer(app).frame, w = app.windows.firstMatch.frame.width
        XCTAssertGreaterThan(t.minX, 24); XCTAssertLessThan(t.maxX, w - 24)
        XCTAssertGreaterThanOrEqual(t.minY, hero(app).frame.maxY - 30)
        shot(app, "timer-over-hour")
    }
}
