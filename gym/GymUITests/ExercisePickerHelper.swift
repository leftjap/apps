import XCTest

extension XCUIApplication {
    /// 종목 고르기를 마친다 — 첫 화면이면 "N개로 시작", 운동 중 추가 시트면 "완료".
    func finishPickingExercises() {
        let start = buttons["session-start-picked"]
        if start.exists { start.tap() } else { buttons["exercise-sheet-done"].tap() }
    }
}
