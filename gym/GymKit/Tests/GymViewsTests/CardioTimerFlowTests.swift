import Foundation
import Testing
import GymCore
@testable import GymViews

// 유산소 타이머 모델 배선 — 세션 화면이 부르는 syncCardioTimer 와 저장·되돌리기·종료·재시작.
@MainActor @Suite struct CardioTimerFlowTests {
    final class Clock { var now: Date; init(_ d: Date) { now = d } }

    /// 2026-12-30 23:50 (KST) — 자정 10분 전.
    let evening = GymAppModel.dayFmt.date(from: "2026-12-30")!.addingTimeInterval(23 * 3600 + 50 * 60)

    func model(_ exercises: [String], clock: Clock, previousMin: Double? = 15) -> GymAppModel {
        let m = GymAppModel(snapshotSession: GymSession(
            id: "timer-live", date: "2026-12-30", startTime: Int64(clock.now.timeIntervalSince1970 * 1000),
            blocks: exercises.map { ex in
                GymBlock(exerciseId: ex, sets: [ex == "squat" ? GymSet(weight: 60, reps: 5, preset: true)
                                                              : GymSet(preset: true)])
            }, status: .active))
        m.clock = { clock.now }
        m.history = previousMin.map { min in
            [GymSession(id: "prev", date: "2026-12-29", startTime: 0,
                        blocks: [GymBlock(exerciseId: "treadmill", sets: [GymSet(done: true, duration: min * 60)])],
                        status: .completed)]
        } ?? []
        return m
    }
    func set(_ m: GymAppModel, _ bi: Int = 0) -> GymSet { m.session.blocks[bi].sets[0] }
    func elapsed(_ m: GymAppModel, _ bi: Int = 0, _ c: Clock) -> Int? {
        set(m, bi).timer?.elapsedSec(now: c.now.timeIntervalSince1970 * 1000)
    }

    @Test func timerStartsWhenTheCardioCardAppears() {
        let c = Clock(evening), m = model(["squat", "treadmill"], clock: c)
        #expect(m.cardioTimerTarget == nil)
        m.syncCardioTimer()
        #expect(set(m, 1).timer == nil, "근력 카드에서는 돌지 않는다")
        c.now += 600
        m.selectBlock(1)
        #expect(m.cardioTimerTarget == set(m, 1).id)
        m.syncCardioTimer()
        c.now += 7
        #expect(elapsed(m, 1, c) == 7)
    }

    @Test func swipeSavesTimerAfterOneMinuteAndUndoContinues() {
        let c = Clock(evening), m = model(["treadmill"], clock: c)
        m.syncCardioTimer()
        c.now += 724
        #expect(m.commitCardio())
        #expect(set(m).duration == 724)
        #expect(m.cardioTimerTarget == nil)
        m.syncCardioTimer()
        c.now += 100
        m.revertToPreviousSet()
        m.syncCardioTimer()
        c.now += 6
        #expect(elapsed(m, 0, c) == 730)
        #expect(set(m).duration == nil)
    }

    @Test func swipeWithinAMinuteSavesThePreviousRecord() {
        let c = Clock(evening), m = model(["treadmill"], clock: c)
        m.syncCardioTimer()
        c.now += 59
        #expect(m.commitCardio())
        #expect(set(m).duration == 900)
    }

    @Test func endingWithoutSavingLeavesNoRecord() {
        let c = Clock(evening), m = model(["treadmill"], clock: c)
        m.session.id = "timer-only"
        m.syncCardioTimer()
        c.now += 1500
        m.endSession()
        #expect(m.session.blocks.isEmpty)
        #expect(!m.history.contains { $0.id == "timer-only" }, "빈 완료 세션도 통계 달력에 운동일로 찍힌다")
        #expect(!LocalStore.loadSessions().contains { $0.id == "timer-only" })
    }

    @Test func undoThenEndLeavesNoRecordButTypedTimeStays() {
        let c = Clock(evening), m = model(["treadmill"], clock: c)
        m.syncCardioTimer()
        c.now += 1500
        #expect(m.commitCardio())
        m.revertToPreviousSet()
        m.endSession()
        #expect(m.session.blocks.isEmpty)

        let t = model(["treadmill"], clock: c)
        t.syncCardioTimer()
        t.applyKeypad(.duration, value: 22)
        c.now += 1500
        t.endSession()
        #expect(t.session.blocks.first?.sets.first?.duration == 1320)
        #expect(t.session.blocks.first?.sets.first?.timer == nil)
    }

    @Test func finishingTheExerciseWithoutSavingLeavesNoRecord() {
        let c = Clock(evening), m = model(["treadmill"], clock: c)
        m.syncCardioTimer()
        c.now += 1500
        m.finishBlock(at: 0)
        #expect(m.session.blocks[0].sets.isEmpty)
        #expect(m.cardioTimerTarget == nil)
    }

    // 앱을 껐다 켬 = 저장된 세션을 다시 읽음. 선택한 종목은 저장되지 않으므로 재던 카드로 돌아가야 한다.
    @Test func relaunchKeepsTimeAndReturnsToTheRunningCard() throws {
        let c = Clock(evening), m = model(["squat", "treadmill"], clock: c)
        m.selectBlock(1)
        m.syncCardioTimer()
        c.now += 30
        let stored = try JSONDecoder().decode(GymSession.self, from: JSONEncoder().encode(m.session))
        let again = GymAppModel(snapshotSession: stored)
        again.clock = { c.now }
        #expect(again.currentExerciseId == "squat")
        again.restoreRunningCardioSelection()
        #expect(again.currentExerciseId == "treadmill")
        c.now += 1200
        again.syncCardioTimer()
        #expect(elapsed(again, 1, c) == 1230)
    }

    @Test func crossingMidnightKeepsTheRunningSession() {
        let c = Clock(evening), m = model(["treadmill"], clock: c)
        m.syncCardioTimer()
        c.now += 1500                                    // 12-31 00:15
        m.sweepStaleSessionIfNeeded(now: c.now)
        #expect(m.session.id == "timer-live", "뛰는 중에 앱을 다시 켜도 버리지 않는다")
        #expect(elapsed(m, 0, c) == 1500)
        #expect(m.commitCardio())
        m.endSession()
        #expect(m.session.date == "2026-12-30", "기록일은 시작한 날")
        #expect(m.session.blocks.first?.sets.first?.duration == 1500)
    }

    @Test func forgottenTimerFromYesterdayIsStillSwept() {
        let c = Clock(evening), m = model(["treadmill"], clock: c)
        m.syncCardioTimer()
        c.now += 10 * 3600
        m.sweepStaleSessionIfNeeded(now: c.now)
        #expect(m.session.id != "timer-live")
        #expect(m.session.date == "2026-12-31" && m.session.blocks.isEmpty)
    }

    @Test func labelsNameTheSourceOfTheNumber() {
        #expect(CardioPanel.heroLabel(.duration, source: .timer) == "시간 · 타이머")
        #expect(CardioPanel.heroLabel(.duration, source: .previous) == "시간 · 직전 기록")
        #expect(CardioPanel.spokenTime(7) == "7초")
        #expect(CardioPanel.spokenTime(724) == "12분 4초")
        #expect(CardioPanel.spokenTime(3605) == "1시간 0분 5초")
    }
}
