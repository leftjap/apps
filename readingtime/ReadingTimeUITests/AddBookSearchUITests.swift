import XCTest

// 책 추가 시트(13) 검색 상태 — 실기기 보고 2026-09-10: "서성이다" 검색이 무반응이었다
// (프록시 상류 무응답을 try? 가 삼켜 로딩·에러 표시 없이 끝남 → "검색 자체가 안 됨" 으로 보임).
// 여기선 시뮬레이터에서 키보드 리턴(제출) → "검색 중…" → 시간 초과 안내 + 다시 시도 → 재시도 성공 →
// 결과 행("서성이다 / 장강명 · 현대문학")까지 실제 렌더를 확인한다.
// 검색 스텁 = 앱 --stub-search (flaky: 첫 호출 URLError.timedOut, 둘째 성공). 실서버를 부르는 케이스는 RT_LIVE=1 일 때만 돈다.
// 스크린샷: XCTAttachment + RT_SHOT_DIR(테스트 러너 환경변수, CI 가 TEST_RUNNER_RT_SHOT_DIR 로 전달)에 PNG.
final class AddBookSearchUITests: XCTestCase {

    override func setUp() {
        continueAfterFailure = false
    }

    // 시간 초과 → 안내 문구 + 다시 시도 → 성공 → 결과 행
    func testTimeoutThenRetryShowsResult() {
        let app = XCUIApplication()
        app.launchArguments = ["--seq", "login,nav:12,sheet:addbook,query:서성이다", "--stub-search", "flaky"]
        app.launch()

        let field = app.textFields["addbook.search"]
        XCTAssertTrue(field.waitForExistence(timeout: 10), "책 추가 시트의 검색창이 없다\n\(app.debugDescription)")
        XCTAssertEqual(field.value as? String, "서성이다", "프리필된 검색어가 다르다: \(String(describing: field.value))")

        field.tap()
        field.typeText("\n")   // 키보드 리턴(검색) = onSubmit — 실기기에서 사용자가 누르는 그 키

        // ① 검색 중 표시 (스텁 1.2초 지연 동안)
        let count = app.staticTexts["addbook.count"]
        XCTAssertTrue(waitForLabel(count, "검색 중…", timeout: 5),
                      "리턴 뒤 '검색 중…' 이 안 뜸 (count exists=\(count.exists) label=\(count.exists ? count.label : "-"))\n\(app.debugDescription)")
        shot("01-searching")

        // ② 시간 초과 안내 + 다시 시도 버튼
        let error = app.staticTexts["addbook.error"]
        XCTAssertTrue(error.waitForExistence(timeout: 10), "실패 안내가 안 뜸\n\(app.debugDescription)")
        XCTAssertTrue(error.label.contains("응답하지 않아요"), "시간 초과 문구가 아님: \(error.label)")
        let retry = app.buttons["addbook.retry"]
        XCTAssertTrue(retry.exists, "다시 시도 버튼이 없다\n\(app.debugDescription)")
        XCTAssertFalse(count.exists && count.label == "검색 중…", "실패 뒤에도 '검색 중…' 이 남아 있다")
        shot("02-error")

        // ③ 다시 시도 → 검색 중 → 성공 → 결과 1건 + 행
        retry.tap()
        XCTAssertTrue(waitForLabel(count, "검색 중…", timeout: 5), "재시도 뒤 '검색 중…' 이 안 뜸")
        XCTAssertTrue(waitForLabel(count, "검색 결과 · 1건", timeout: 10),
                      "재시도 결과 카운트가 아님: \(count.exists ? count.label : "-")")
        XCTAssertTrue(app.staticTexts["서성이다"].waitForExistence(timeout: 5), "결과 행 '서성이다' 가 없다\n\(app.debugDescription)")
        let meta = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "장강명", "현대문학")).firstMatch
        XCTAssertTrue(meta.exists, "결과 행 메타(장강명 · 현대문학)가 없다\n\(app.debugDescription)")
        XCTAssertFalse(error.exists, "성공 뒤에도 실패 안내가 남아 있다")
        shot("03-result")
    }

    // 0건 → "검색 결과 · 0건" + 안내 (이력 없음(공란)과 구분)
    func testEmptyResultShowsZeroCount() {
        let app = XCUIApplication()
        app.launchArguments = ["--seq", "login,nav:12,sheet:addbook,query:없는책", "--stub-search", "empty"]
        app.launch()

        let field = app.textFields["addbook.search"]
        XCTAssertTrue(field.waitForExistence(timeout: 10), "검색창이 없다")
        field.tap()
        field.typeText("\n")

        let count = app.staticTexts["addbook.count"]
        XCTAssertTrue(waitForLabel(count, "검색 결과 · 0건", timeout: 10), "0건 카운트가 아님: \(count.exists ? count.label : "-")")
        XCTAssertTrue(app.staticTexts["addbook.empty"].exists, "0건 안내가 없다\n\(app.debugDescription)")
        XCTAssertFalse(app.staticTexts["addbook.error"].exists, "0건인데 실패 안내가 떴다")
        shot("04-empty")
    }

    // 라이브 프록시 — 결과든 실패 안내든 35초 안에 화면에 뜬다 (무반응 금지). 상류 상태에 따라 둘 중 하나.
    // 2026-09-10 상류 장애 중엔 20초 시간 초과 → 실패 안내가 기대값.
    // 실서버 상태에 결과가 달려 있어 옵트인이다(단위 테스트의 RT_LIVE 와 같은 규칙): TEST_RUNNER_RT_LIVE=1 xcodebuild test …
    // CI 는 이것을 빼고 돌고, 서버 상태는 data-sentinel 이 매일 본다 (2026-11-07~12-05 CI 가 이 테스트 하나로 12번 연속 실패).
    // XCUITest 는 실행 인자의 한글을 자모로 분해해(NFD) 넘긴다 — 앱이 합쳐 보내지 않으면 여기서 0건이 된다.
    func testLiveProxyNeverStaysSilent() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["RT_LIVE"] == "1", "실서버 테스트 — RT_LIVE=1 일 때만")
        let app = XCUIApplication()
        app.launchArguments = ["--seq", "login,nav:12,sheet:addbook,query:서성이다"]
        app.launch()

        let field = app.textFields["addbook.search"]
        XCTAssertTrue(field.waitForExistence(timeout: 10), "검색창이 없다")
        field.tap()
        field.typeText("\n")

        // '검색 중…' 은 여기서 보지 않는다 — 서버가 빠르면 폴링 사이에 지나간다. 표시 자체는 스텁 케이스가 본다.
        let count = app.staticTexts["addbook.count"]
        let error = app.staticTexts["addbook.error"]
        let deadline = Date().addingTimeInterval(35)
        var outcome = "none"
        while Date() < deadline {
            if error.exists { outcome = "error: \(error.label)"; break }
            if count.exists, count.label.hasPrefix("검색 결과") { outcome = "result: \(count.label)"; break }
            Thread.sleep(forTimeInterval: 0.5)
        }
        NSLog("RT-LIVE-OUTCOME %@", outcome)
        shot("05-live")
        XCTAssertNotEqual(outcome, "none", "라이브 검색이 35초 동안 무반응 (count=\(count.exists ? count.label : "-"))")
        XCTAssertNotEqual(outcome, "result: 검색 결과 · 0건", "있는 책인데 0건 — 검색어가 분해된 채 나갔거나 프록시 상류 이상")
    }

    // 시트를 열면 검색칸을 누르지 않아도 선택되고 키보드가 뜬다 (2026-11-08: 첫 탭 뒤 0.3~0.43초 무반응 —
    // iOS 의 첫 키보드 준비 시간 — 을 시트가 올라오는 동안에 치르게 한다)
    func testSheetOpensWithSearchFocused() {
        let app = XCUIApplication()
        app.launchArguments = ["--seq", "login,nav:12,sheet:addbook", "--stub-search", "ok"]
        app.launch()

        let field = app.textFields["addbook.search"]
        XCTAssertTrue(field.waitForExistence(timeout: 10), "검색창이 없다")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5),
                      "검색칸을 누르지 않았는데 키보드가 안 뜸\n\(app.debugDescription)")
        XCTAssertEqual(field.value(forKey: "hasKeyboardFocus") as? Bool, true, "검색칸이 선택되지 않았다")
        shot("06-autofocus")
    }

    // 키보드가 떠 있어도 결과 목록 끝까지 키보드 위로 스크롤된다 (최근 검색이 키보드에 가려지지 않게)
    func testResultsScrollAboveKeyboard() {
        let app = XCUIApplication()
        app.launchArguments = ["--seq", "login,nav:12,sheet:addbook,query:이기호", "--stub-search", "many"]
        app.launch()

        let field = app.textFields["addbook.search"]
        XCTAssertTrue(field.waitForExistence(timeout: 10), "검색창이 없다")
        field.tap()
        field.typeText("\n")
        let count = app.staticTexts["addbook.count"]
        XCTAssertTrue(waitForLabel(count, "검색 결과 · 10건", timeout: 10), "결과 10건이 아님: \(count.exists ? count.label : "-")")

        field.tap()   // 결과를 본 상태에서 다시 키보드를 올린다
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5), "키보드가 안 뜸")
        let last = app.staticTexts["책 10"]
        // 시트 목록 안(결과 카운트 아래)에서 위로 끈다 — scrollViews.firstMatch 는 시트 뒤 서재 목록일 수 있다
        for _ in 0..<5 where !(last.exists && last.frame.maxY <= keyboard.frame.minY) {
            let start = count.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).withOffset(CGVector(dx: 0, dy: 160))
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -140)))
        }
        shot("07-above-keyboard")
        XCTAssertTrue(last.exists, "마지막 결과 행이 없다\n\(app.debugDescription)")
        XCTAssertLessThanOrEqual(last.frame.maxY, keyboard.frame.minY,
                                 "마지막 결과가 키보드에 가려짐: 행 아래끝 \(last.frame.maxY) > 키보드 윗변 \(keyboard.frame.minY)")
    }

    // 검색칸이 비면 최근 검색어 — 시트를 다시 열어도 보이고, 누르면 다시 검색, × 로 지운다
    // (2026-11-10 실기기 보고: 지난 결과 한 묶음만 다시 보여 주던 판은 검색한 적이 없으면 시트가 비어 있었다)
    func testRecentQueriesResearchAndRemove() {
        let app = XCUIApplication()
        app.launchArguments = ["--seq", "login,nav:12,sheet:addbook,query:서성이다", "--stub-search", "ok"]
        app.launch()

        let field = app.textFields["addbook.search"]
        XCTAssertTrue(field.waitForExistence(timeout: 10), "검색창이 없다")
        field.tap()
        field.typeText("\n")
        let count = app.staticTexts["addbook.count"]
        XCTAssertTrue(waitForLabel(count, "검색 결과 · 1건", timeout: 10), "첫 검색 결과가 아님: \(count.exists ? count.label : "-")")

        // ① 닫았다 다시 열면 검색칸은 비고, 결과 대신 최근 검색어
        reopenSheet(app)
        XCTAssertTrue(waitForLabel(count, "최근 검색", timeout: 5),
                      "다시 연 시트에 '최근 검색' 이 없다 (\(count.exists ? count.label : "-"))\n\(app.debugDescription)")
        let recent = app.staticTexts.matching(identifier: "addbook.recent").firstMatch
        XCTAssertEqual(recent.label, "서성이다", "최근 검색어가 다르다")
        XCTAssertFalse(app.staticTexts["장강명 · 현대문학"].exists, "검색칸이 비었는데 지난 결과 행이 보인다")
        shot("08-recent")

        // ② 최근 검색어를 누르면 그 검색어로 다시 검색
        recent.tap()
        XCTAssertTrue(waitForLabel(count, "검색 결과 · 1건", timeout: 10),
                      "최근 검색어를 눌렀는데 검색 결과가 아님: \(count.exists ? count.label : "-")")
        XCTAssertEqual(field.value as? String, "서성이다", "검색칸에 최근 검색어가 채워지지 않았다")
        XCTAssertTrue(app.staticTexts["서성이다"].exists, "다시 검색한 결과 행이 없다")

        // ③ × 로 지우면 목록이 사라지고 시트는 공란
        reopenSheet(app)
        XCTAssertTrue(waitForLabel(count, "최근 검색", timeout: 5), "다시 연 시트에 '최근 검색' 이 없다")
        app.buttons["addbook.recent.remove"].tap()
        let deadline = Date().addingTimeInterval(3)
        while Date() < deadline, recent.exists { Thread.sleep(forTimeInterval: 0.2) }
        XCTAssertFalse(recent.exists, "× 를 눌렀는데 최근 검색어가 남아 있다")
        XCTAssertFalse(count.exists, "최근 검색어를 다 지웠는데 라벨이 남아 있다: \(count.exists ? count.label : "-")")
        shot("09-recent-removed")
    }

    /// 닫기 → 서재 + 로 책 추가 시트를 다시 연다 (열 때마다 검색칸은 공란)
    private func reopenSheet(_ app: XCUIApplication) {
        app.buttons["닫기"].tap()
        let add = app.buttons["책 추가"]
        XCTAssertTrue(add.waitForExistence(timeout: 5), "서재의 책 추가 버튼이 없다\n\(app.debugDescription)")
        add.tap()
    }

    /// 접근성 라벨이 기대값이 될 때까지 폴링
    private func waitForLabel(_ element: XCUIElement, _ expected: String, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if element.exists, element.label == expected { return true }
            Thread.sleep(forTimeInterval: 0.25)
        }
        return element.exists && element.label == expected
    }

    /// 스크린샷 — 첨부 + RT_SHOT_DIR 이 있으면 PNG 파일로도 (CI 아티팩트 회수용)
    private func shot(_ name: String) {
        let screenshot = XCUIScreen.main.screenshot()
        let att = XCTAttachment(screenshot: screenshot)
        att.name = name
        att.lifetime = .keepAlways
        add(att)
        if let dir = ProcessInfo.processInfo.environment["RT_SHOT_DIR"] {
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try? screenshot.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }
    }
}
