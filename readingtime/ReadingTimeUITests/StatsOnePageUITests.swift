import XCTest

// 기록 원페이지 — 시뮬레이터 런타임 배선 검증 (README AC 1·2·4·7).
// 수치·색·레이아웃은 rtshot 픽셀 오라클(scripts/record-verify.sh)이 덮는다. 여기선 제스처→상태만.
// demoCards 시드(어제·그제 종이 세션 + 밀리)로 시뮬레이터 잔존 데이터에 의존하지 않는다.
final class StatsOnePageUITests: XCTestCase {

    override func setUp() { continueAfterFailure = false }

    private func launchStats() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--seq", "login,demoCards,nav:10"]
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["stats.summary"].waitForExistence(timeout: 15),
                      "기록 원페이지 서머리가 없음")
        return app
    }

    // AC 1 — 세그먼트 없음, 단일 스크롤에 지도 카드까지 도달
    func testSinglePageHasNoSegmentsAndReachesMapCard() {
        let app = launchStats()
        XCTAssertFalse(app.staticTexts["지도"].exists, "구 세그먼트([주|월|지도])가 남아 있음")
        let card = app.descendants(matching: .any)["stats.mapCard"]
        XCTAssertTrue(card.waitForExistence(timeout: 10), "지도 카드가 없음")
        if !card.isHittable { app.swipeUp() }
        XCTAssertTrue(card.isHittable, "스크롤로 지도 카드에 도달하지 못함")
    }

    // AC 2 — ‹ › 월 이동, 현재 달에서 › 비활성(탭 무시), 과거 달에서만 "이번 달" 칩
    // 첫 기록이 있는 달까지만 갈 수 있다. demoCards 는 어제·그제 기록뿐이라 매달 3일부터 '이전 달' 이 꺼져 실패했다
    // (2026-12-25) — 지난달 기록을 직접 넣는다.
    func testMonthNavigation() throws {
        let cal = Calendar(identifier: .gregorian)
        let lastMonth = cal.date(byAdding: .month, value: -1, to: Date())!
        let iso = ISO8601DateFormatter()
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("months-\(UUID().uuidString).json")
        func session(_ d: Date) -> [String: Any] {
            ["isbn": "M1", "mode": "flip", "seconds": 1800, "endedAt": iso.string(from: d), "pauseCount": 0]
        }
        try JSONSerialization.data(withJSONObject: [
            "books": [["isbn": "M1", "title": "Month book", "author": "Writer", "publisher": "", "coverUrl": "",
                       "addedAt": iso.string(from: lastMonth), "finished": false]],
            "sessions": [session(lastMonth), session(Date().addingTimeInterval(-60))],
        ] as [String: Any]).write(to: file)
        addTeardownBlock { try FileManager.default.removeItem(at: file) }
        let app = XCUIApplication()
        app.launchArguments = ["--seq", "login,loadUserData:\(file.path),nav:10"]
        app.launch()
        let title = app.descendants(matching: .any)["stats.monthTitle"]
        XCTAssertTrue(title.waitForExistence(timeout: 15), "기록 화면이 안 열림")
        let thisMonth = "\(cal.component(.month, from: Date()))월"
        XCTAssertEqual(title.label, thisMonth)
        XCTAssertFalse(app.descendants(matching: .any)["stats.thisMonth"].exists, "현재 달에 '이번 달' 칩이 있음")

        app.descendants(matching: .any)["stats.next"].tap()
        XCTAssertEqual(title.label, thisMonth, "현재 달에서 › 가 먹었다")

        app.descendants(matching: .any)["stats.prev"].tap()
        XCTAssertEqual(title.label, "\(cal.component(.month, from: lastMonth))월")
        let chip = app.descendants(matching: .any)["stats.thisMonth"]
        XCTAssertTrue(chip.waitForExistence(timeout: 5), "과거 달에 '이번 달' 칩이 없음")
        chip.tap()
        XCTAssertEqual(title.label, thisMonth)
    }

    // AC 4 — 읽은 날 탭 → day 시트(책 행), X 로 닫힘. 미기록 날은 무시
    func testDayTapOpensSheetOnlyForReadDays() {
        let app = launchStats()
        var cal = Calendar(identifier: .gregorian)
        cal.firstWeekday = 2
        let today = cal.startOfDay(for: Date())
        let yesterday = cal.date(byAdding: .day, value: -1, to: today)!
        if cal.component(.month, from: yesterday) != cal.component(.month, from: today) {
            app.descendants(matching: .any)["stats.prev"].tap()     // 어제가 지난달이면 이동
        }
        func id(_ d: Date) -> String {
            String(format: "stats.cell.%04d-%02d-%02d", cal.component(.year, from: d),
                   cal.component(.month, from: d), cal.component(.day, from: d))
        }
        let cell = app.descendants(matching: .any)[id(yesterday)]
        XCTAssertTrue(cell.waitForExistence(timeout: 10), "어제 칸이 없음")
        // 히트 영역 39 = 셀 33 + 상하 3 — 셀 프레임 바로 아래 2pt(절대 좌표)를 눌러도 열려야 한다
        let f = cell.frame
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: f.midX, dy: f.maxY + 2)).tap()
        let sheet = app.descendants(matching: .any)["stats.sheet"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 5), "셀 아래 3pt 히트 영역 탭에 day 시트가 안 열림")
        let row = app.descendants(matching: .any)["stats.sheet.row.1"]
        XCTAssertTrue(row.exists, "day 시트에 책 행이 없음")
        app.descendants(matching: .any)["stats.sheet.close"].tap()
        XCTAssertFalse(sheet.waitForExistence(timeout: 2), "X 로 시트가 안 닫힘")

        // 행 탭 → 시트 닫힘 + 책 상세(08) push → back → 기록으로 복귀
        cell.tap()
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        XCTAssertTrue(app.descendants(matching: .any)["detail.screen"].waitForExistence(timeout: 10),
                      "시트 행 탭이 책 상세로 가지 않음")
        XCTAssertFalse(sheet.exists, "상세 위에 시트가 남아 있음")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.075)).tap()   // 상세 back
        XCTAssertTrue(app.descendants(matching: .any)["stats.summary"].waitForExistence(timeout: 10),
                      "상세 뒤로가기가 기록으로 복귀하지 않음")

        // 미기록(오늘 — demoCards 는 오늘 기록 없음) 탭 무시
        app.descendants(matching: .any)[id(today)].tap()
        XCTAssertFalse(sheet.exists, "미기록 날 탭에 시트가 열림")

        // 미래 칸은 접근성 트리 제외 (AC 10)
        let tomorrow = cal.date(byAdding: .day, value: 1, to: today)!
        if cal.component(.month, from: tomorrow) == cal.component(.month, from: today) {
            let label = "\(cal.component(.month, from: tomorrow))월 \(cal.component(.day, from: tomorrow))일"
            XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch.exists,
                           "미래 칸 '\(label)' 이 VoiceOver 트리에 노출됨")
        }
    }

    // §4 — 상위 행 탭 → 책 상세(08), 뒤로가기 = 기록 복귀
    func testRankRowOpensDetailAndBackReturns() {
        let app = launchStats()
        let row = app.descendants(matching: .any)["stats.rankRow.1"]
        XCTAssertTrue(row.waitForExistence(timeout: 10), "상위 1행이 없음")
        row.tap()
        XCTAssertTrue(app.descendants(matching: .any)["detail.screen"].waitForExistence(timeout: 10),
                      "상위 행 탭이 책 상세로 가지 않음")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.075)).tap()
        XCTAssertTrue(app.descendants(matching: .any)["stats.summary"].waitForExistence(timeout: 10),
                      "상세 뒤로가기가 기록으로 복귀하지 않음")
    }

    // §5·§6 — MapKit 전체 화면에서 단일 핀 탭 → place 시트 → 행 탭 → 08 → back 하면 지도로 복귀
    func testFullscreenPinTapOpensPlaceSheetAndDetailReturnsToMap() {
        let app = XCUIApplication()
        app.launchArguments = ["--seq", "login,demoCards,seedLoc:37.544|127.056|KR:서울특별시:성수동|성수동|대한민국,nav:10,statsMap"]
        app.launch()
        let close = app.descendants(matching: .any)["stats.mapClose"]
        XCTAssertTrue(close.waitForExistence(timeout: 15), "전체 화면 지도가 안 열림")
        XCTAssertTrue(app.staticTexts["1곳 · 1개 대륙"].waitForExistence(timeout: 10), "칩 집계가 다름")
        // 텍스트 "성수동" 은 MapKit 지명 라벨과 겹친다(실측: Multiple matching) → 핀 식별자
        let pin = app.descendants(matching: .any)["stats.pin.KR:서울특별시:성수동"]
        XCTAssertTrue(pin.waitForExistence(timeout: 15), "MapKit 위에 성수동 핀이 없음")
        pin.tap()
        let sheet = app.descendants(matching: .any)["stats.sheet"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 5), "단일 핀 탭에 place 시트가 안 열림")
        XCTAssertEqual(sheet.label, "성수동")
        let row = app.descendants(matching: .any)["stats.sheet.row.1"]
        XCTAssertTrue(row.exists, "place 시트에 책 행이 없음")
        row.tap()
        XCTAssertTrue(app.descendants(matching: .any)["detail.screen"].waitForExistence(timeout: 10),
                      "place 시트 행 탭이 책 상세로 가지 않음")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.075)).tap()
        XCTAssertTrue(close.waitForExistence(timeout: 10), "상세에서 뒤로 왔을 때 지도로 복귀하지 않음")
        XCTAssertFalse(sheet.exists, "복귀한 지도 위에 시트가 남아 있음")
    }

    // AC 7 — 지도 카드 탭 → 전체 화면(칩·닫기), 닫기 → 원페이지 복귀
    func testMapCardOpensFullscreenAndCloses() {
        let app = launchStats()
        let card = app.descendants(matching: .any)["stats.mapCard"]
        XCTAssertTrue(card.waitForExistence(timeout: 10))
        if !card.isHittable { app.swipeUp() }
        card.tap()
        let close = app.descendants(matching: .any)["stats.mapClose"]
        XCTAssertTrue(close.waitForExistence(timeout: 10), "전체 화면 지도가 안 열림 (닫기 버튼 없음)")
        XCTAssertTrue(app.descendants(matching: .any)["stats.mapZoomIn"].exists, "줌 컨트롤이 없음")
        close.tap()
        XCTAssertFalse(close.waitForExistence(timeout: 2), "닫기 후 지도가 남아 있음")
        XCTAssertTrue(app.descendants(matching: .any)["stats.summary"].exists, "원페이지로 복귀하지 않음")
    }

    // 실기기 결함(2026-09-02): 갈라지지 않는 클러스터("서교동 외 1")를 탭하면 줌만 되고 시트가 안 열렸다.
    // 200m 떨어진 두 장소(병합 120m 밖·풀리지 않음 250m 안) → 핀 "… 외 1" 탭 → 합친 place 시트.
    func testUnsplittableClusterTapOpensAggregatedSheet() {
        let app = XCUIApplication()
        app.launchArguments = ["--seq", "login,demoCards,seedLoc:37.544|127.056|KR:서울특별시:성수동|성수동|대한민국|1,seedLoc:37.5458|127.056|KR:서울특별시:성수동:카페|성수동 카페|대한민국|1,nav:10,statsMap"]
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["stats.mapClose"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["2곳 · 1개 대륙"].waitForExistence(timeout: 10), "장소 2곳이어야 한다")
        // 앵커 = 총 분 최대 (P2 파친코 74분 = 두 번째 seedLoc → 성수동 카페)
        let pin = app.descendants(matching: .any)["stats.pin.KR:서울특별시:성수동:카페"]
        XCTAssertTrue(pin.waitForExistence(timeout: 15), "클러스터 핀이 없음")
        XCTAssertTrue(pin.label.hasSuffix("외 1"), "클러스터 라벨이 아님: \(pin.label)")
        pin.tap()
        let sheet = app.descendants(matching: .any)["stats.sheet"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 5), "갈라지지 않는 클러스터 탭에 시트가 안 열림")
        XCTAssertTrue(sheet.label.hasSuffix("외 1"), "합친 시트 제목이 아님: \(sheet.label)")
        XCTAssertTrue(app.descendants(matching: .any)["stats.sheet.row.2"].exists, "두 장소의 책이 합쳐져야 한다(2행)")
    }

    // 2026-12-25 점검: 300m 떨어진 두 곳은 250m 규칙에 안 걸리는데 줌투핏 하한에서도 한 핀이라, 눌러도 아무 일이 없었다.
    // 이어서 — 확대해 갈라진 상태로 상세에 다녀오면(왼쪽→오른쪽 밀기) 확대가 유지된 지도로 돌아와야 한다.
    func testClusterAtZoomLimitOpensSheetAndMapSurvivesDetail() {
        let app = XCUIApplication()
        app.launchArguments = ["--seq", "login,demoCards,seedLoc:37.544|127.056|KR:서울특별시:성수동|성수동|대한민국|1,seedLoc:37.5467|127.056|KR:서울특별시:성수동:카페|성수동 카페|대한민국|1,nav:10,statsMap"]
        app.launch()
        let close = app.descendants(matching: .any)["stats.mapClose"]
        XCTAssertTrue(close.waitForExistence(timeout: 15))
        let home = app.descendants(matching: .any)["stats.pin.KR:서울특별시:성수동"]
        let cafe = app.descendants(matching: .any)["stats.pin.KR:서울특별시:성수동:카페"]
        XCTAssertTrue(cafe.waitForExistence(timeout: 15), "클러스터 핀이 없음")
        XCTAssertTrue(cafe.label.hasSuffix("외 1"), "처음 범위에서는 한 핀이어야 한다: \(cafe.label)")
        cafe.tap()
        let sheet = app.descendants(matching: .any)["stats.sheet"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 5), "더 좁힐 수 없는 묶음 핀을 눌러도 시트가 안 열림")
        XCTAssertTrue(sheet.label.hasSuffix("외 1"), "합친 시트 제목이 아님: \(sheet.label)")
        app.descendants(matching: .any)["stats.sheet.close"].tap()

        for _ in 0..<2 { app.descendants(matching: .any)["stats.mapZoomIn"].tap(); usleep(600_000) }
        XCTAssertTrue(home.waitForExistence(timeout: 5) && cafe.exists, "확대하면 두 핀으로 갈라져야 한다")
        home.tap()
        XCTAssertTrue(sheet.waitForExistence(timeout: 5))
        app.descendants(matching: .any)["stats.sheet.row.1"].tap()
        let detail = app.descendants(matching: .any)["detail.screen"]
        XCTAssertTrue(detail.waitForExistence(timeout: 10))
        XCTAssertTrue(close.waitForNonExistence(timeout: 3) && !home.exists, "상세 뒤의 지도가 VoiceOver 트리에 남아 있음")

        app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        XCTAssertTrue(close.waitForExistence(timeout: 5), "지도에서 연 상세가 스와이프로 닫히지 않음")
        XCTAssertFalse(detail.exists)
        XCTAssertTrue(home.exists && cafe.exists, "확대한 상태가 처음 범위로 돌아갔다")
    }
}
