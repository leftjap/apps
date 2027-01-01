import Foundation
import Testing
import GymCore
@testable import GymViews

// 기록이 사라지거나 틀리게 남던 경로 (2026-12-31 전체 점검, 2027-01-01 수정).
@MainActor @Suite(.serialized) struct RecordIntegrityTests {
    init() {
        LocalStore.saveSessions([]); LocalStore.savePRs([]); LocalStore.saveWeights([])
        LocalStore.updatePendingDeletes { $0 = .init() }
    }
    func set(_ w: Double?, _ r: Int, _ d: Bool) -> GymSet { GymSet(weight: w, reps: r, done: d, preset: !d) }
    func at(_ iso: String, _ hour: Double) -> Date { GymAppModel.dayFmt.date(from: iso)!.addingTimeInterval(hour * 3600) }
    func ms(_ d: Date) -> Int64 { Int64(d.timeIntervalSince1970 * 1000) }
    func model(_ blocks: [GymBlock], id: String = "live", date: String = "2026-12-31", start: Int64? = nil,
               now: Date? = nil) -> GymAppModel {
        let clock = now ?? at(date, 19)
        let m = GymAppModel(snapshotSession: GymSession(id: id, date: date, startTime: start ?? ms(clock) - 600_000,
                                                        blocks: blocks, status: .active))
        m.clock = { clock }
        return m
    }
    func pr(_ ex: String) -> GymPR? { LocalStore.loadPRs().first { $0.exerciseId == ex } }

    // MARK: 날짜

    @Test func yesterdaysEmptySessionTakesTodaysDateWhenTheWorkoutStarts() {
        let m = GymAppModel(snapshotSession: GymSession(id: "y", date: "2026-12-30", status: .active))
        let now = at("2026-12-31", 19)
        m.clock = { now }
        m.startSession()
        m.startWorkout(with: ["bench_press"])
        m.completeCurrentSet()
        #expect(m.session.date == "2026-12-31")
        #expect(pr("bench_press")?.date == "2026-12-31")
        m.sweepStaleSessionIfNeeded(now: now)
        #expect(m.session.id == "y" && m.session.blocks.count == 1, "운동 중에 앱이 다시 켜져도 끊기지 않는다")
    }

    @Test func strengthWorkoutPastMidnightIsNotClosed() {
        let m = model([GymBlock(exerciseId: "squat", sets: [set(100, 5, false)])], date: "2026-12-30", now: at("2026-12-30", 23.8))
        m.completeCurrentSet()
        m.sweepStaleSessionIfNeeded(now: at("2026-12-31", 0.5))
        #expect(m.session.id == "live")
        m.sweepStaleSessionIfNeeded(now: at("2026-12-31", 8))
        #expect(m.session.id != "live", "잊은 세션은 마감한다")
    }

    @Test func forgottenSessionEndsAtTheLastSetNotNow() {
        let start = at("2026-12-30", 19)
        let m = model([GymBlock(exerciseId: "squat", sets: [set(100, 5, false), set(100, 5, false)])],
                      date: "2026-12-30", start: ms(start), now: start.addingTimeInterval(40 * 60))
        m.completeCurrentSet()
        m.route = .session
        m.clock = { self.at("2026-12-31", 19) }
        m.sweepStaleSessionIfNeeded(now: at("2026-12-31", 19))
        let h = m.history.first { $0.id == "live" }
        #expect(h?.durationMin == 40)
        #expect((1..<700).contains(h?.totalCalories ?? 0), "실측 \(h?.totalCalories ?? -1)")
        #expect(h?.activityAt == nil)
        #expect(m.route == .home)
    }

    // MARK: 추가 시트

    @Test func sheetToggleNeverErasesARecordedExercise() {
        let m = model([GymBlock(exerciseId: "bench_press", sets: [set(60, 10, true), set(60, 10, false)]),
                       GymBlock(exerciseId: "squat", sets: [set(100, 5, false)])])
        m.toggleExercise("bench_press")
        #expect(m.hasExercise("bench_press") && m.hasRecord("bench_press"))
        m.toggleExercise("squat")
        #expect(!m.hasExercise("squat"), "아직 안 한 종목은 끌 수 있다")
        m.toggleExercise("squat")
        #expect(m.hasExercise("squat"))
    }

    @Test func removingEveryExerciseReturnsToBeforeTheStart() {
        let m = model([])
        m.startWorkout(with: ["squat", "bench_press"])
        #expect(m.session.blocks.map(\.exerciseId) == ["squat", "bench_press"] && m.session.startTime != nil)
        m.removeExercise("squat"); m.removeExercise("bench_press")
        #expect(m.session.startTime == nil && m.session.tags.isEmpty)
    }

    @Test func addingWhileViewingAFinishedExerciseMovesToTheNewOne() {
        let m = model([GymBlock(exerciseId: "bench_press", sets: [set(60, 10, true)])])
        m.finishBlock(at: 0); m.selectBlock(0)
        m.addExercise("squat")
        #expect(m.currentExerciseId == "squat")
    }

    // MARK: 세트

    @Test func editsTouchTheSetOnScreenWhenAllSetsAreDone() {
        let m = model([GymBlock(exerciseId: "bench_press", sets: [set(60, 10, true), set(65, 10, true), set(70, 8, true), set(70, 8, false)])])
        m.removeSet(blockIdx: 0, setIdx: 3)
        m.adjustWeight(1)
        m.applyKeypad(.reps, value: 9)
        #expect(m.session.blocks[0].sets.map(\.weight) == [60, 65, 75])
        #expect(m.session.blocks[0].sets.map(\.reps) == [10, 10, 9])
    }

    @Test func deletingTheLastSetRemovesTheExercise() {
        let m = model([GymBlock(exerciseId: "bench_press", sets: [set(60, 10, false)]), GymBlock(exerciseId: "squat", sets: [set(100, 5, false)])])
        m.removeSet(blockIdx: 0, setIdx: 0)
        #expect(m.session.blocks.map(\.exerciseId) == ["squat"])
    }

    @Test func finishedExerciseCanBeReopened() {
        let m = model([GymBlock(exerciseId: "bench_press", sets: [set(60, 10, true), set(60, 10, false)])])
        m.finishBlock(at: 0)
        m.adjustWeight(1)
        #expect(m.session.blocks[0].sets[0].weight == 60, "잠긴 동안은 안 바뀐다")
        m.reopenBlock(at: 0)
        m.adjustWeight(1)
        #expect(m.session.blocks[0].sets[0].weight == 65)
        m.completeCurrentSet()
        #expect(m.session.blocks[0].sets.count == 2, "좌 스와이프로 세트를 더할 수 있다")
    }

    @Test func bodyweightNeverTakesAWeight() {
        let m = model([GymBlock(exerciseId: "pull_up", sets: [set(nil, 8, false)])])
        m.applyKeypad(.weight, value: 12, setIdx: 0)
        m.completeCurrentSet()
        #expect(m.session.blocks[0].sets[0].weight == nil && m.sessionDoneVolume == 0 && pr("pull_up") == nil)
    }

    @Test func clearingSavedCardioTimeUndoesTheSave() {
        let m = model([GymBlock(exerciseId: "treadmill", sets: [GymSet(done: true, duration: 1200)])])
        m.applyKeypad(.duration, value: 0)
        m.endSession()
        #expect(m.history.isEmpty && LocalStore.loadSessions().isEmpty)
    }

    // MARK: 종료

    @Test func endingWithoutAnyRecordKeepsHistoryCleanAndGoesHome() {
        for blocks in [[GymBlock](), [GymBlock(exerciseId: "squat", sets: [set(100, 5, false)])]] {
            let m = model(blocks)
            m.route = .session
            m.endSession()
            #expect(m.history.isEmpty && m.route == .home && m.session.status == .active)
        }
    }

    @Test func tagsListOnlyPartsActuallyTrained() {
        let m = model([GymBlock(exerciseId: "lat_pulldown", sets: [set(50, 10, true)]), GymBlock(exerciseId: "bench_press", sets: [set(60, 10, false)])])
        m.endSession()
        #expect(m.history.first?.tags == ["back"])
    }

    // MARK: 최고기록

    @Test func mistypedRecordDisappearsOnceTheSetIsCorrected() {
        LocalStore.saveSessions([GymSession(id: "old", date: "2026-12-01", startTime: 1, blocks: [
            GymBlock(exerciseId: "bench_press", sets: [set(60, 10, true)])], status: .completed)])
        LocalStore.savePRs([GymPR(exerciseId: "bench_press", weight: 60, reps: 10, e1rm: 80, date: "2026-12-01", sessionId: "old")])
        let m = model([GymBlock(exerciseId: "bench_press", sets: [set(600, 10, false), set(60, 10, false)])])
        m.completeCurrentSet()
        #expect(pr("bench_press")?.weight == 600)
        m.revertToPreviousSet()
        m.applyKeypad(.weight, value: 62)
        m.completeCurrentSet()
        #expect(pr("bench_press")?.weight == 62 && pr("bench_press")?.pending == true)
        #expect(m.session.blocks[0].sets[0].pr)
        // 서버에 이미 올라간 600 이 병합에서 되살아나지 않는다
        let bad = GymPR(exerciseId: "bench_press", weight: 600, reps: 10, e1rm: 800, date: "2026-12-31", sessionId: "live")
        #expect(GymSyncLogic.mergePRs(local: m.prs, server: [bad]).first?.weight == 62)
    }

    @Test func recordFallsBackWhenItsSetOrSessionIsDeleted() {
        LocalStore.saveSessions([GymSession(id: "old", date: "2026-12-01", startTime: 1, blocks: [
            GymBlock(exerciseId: "squat", sets: [set(100, 5, true)])], status: .completed)])
        func fresh() -> GymAppModel {
            LocalStore.savePRs([GymPR(exerciseId: "squat", weight: 100, reps: 5, e1rm: 116.7, date: "2026-12-01", sessionId: "old")])
            let m = model([GymBlock(exerciseId: "squat", sets: [set(200, 5, false)]), GymBlock(exerciseId: "bench_press", sets: [set(80, 5, false)])])
            m.completeCurrentSet()
            #expect(pr("squat")?.weight == 200)
            return m
        }
        let a = fresh(); a.removeExercise("squat")
        #expect(pr("squat")?.weight == 100 && pr("squat")?.sessionId == "old")
        let b = fresh(); b.discardSession()
        #expect(pr("squat")?.weight == 100)
        let c = fresh(); c.endSession(); c.deleteSessions(on: "2026-12-31")
        #expect(pr("squat")?.weight == 100)
        #expect(LocalStore.loadPendingDeletes().sessions.contains("live"))
    }

    @Test func onlyRecordOfAnExerciseIsDeletedWithIt() {
        let m = model([GymBlock(exerciseId: "bench_press", sets: [set(80, 5, false)])])
        m.completeCurrentSet()
        m.discardSession()
        #expect(pr("bench_press") == nil && LocalStore.loadPendingDeletes().prs == ["bench_press_e1rm"])
        m.startWorkout(with: ["bench_press"])
        m.completeCurrentSet()
        #expect(pr("bench_press")?.pending == true && LocalStore.loadPendingDeletes().prs.isEmpty, "새 기록이 삭제 목록에 쓸려 가지 않는다")
    }

    @Test func raisingADoneSetUpdatesTheRecordAndOldRecordsStay() {
        LocalStore.savePRs([GymPR(exerciseId: "squat", weight: 90, reps: 5, e1rm: 105, date: "2026-01-01", sessionId: "gone")])
        let m = model([GymBlock(exerciseId: "squat", sets: [set(80, 5, true), set(80, 5, false)])])
        m.applyKeypad(.weight, value: 85, setIdx: 0)
        #expect(pr("squat")?.weight == 90, "이력에 없는 옛 기록은 건드리지 않는다")
        m.applyKeypad(.weight, value: 110, setIdx: 0)
        #expect(pr("squat")?.weight == 110 && m.session.blocks[0].sets[0].pr)
        m.applyKeypad(.weight, value: 85, setIdx: 0)
        #expect(pr("squat")?.weight == 85 && m.session.blocks[0].sets[0].pr, "남은 이력에서 가장 큰 기록")
    }

    // MARK: 동기화

    @Test func editedWeightSurvivesUntilItIsUploaded() {
        let server = [GymWeight(date: "2026-12-31", kg: 72)]
        #expect(GymSyncLogic.mergeWeights(local: [GymWeight(date: "2026-12-31", kg: 71.5, pending: true)], server: server).first?.kg == 71.5)
        #expect(GymSyncLogic.mergeWeights(local: [GymWeight(date: "2026-12-31", kg: 71.5)], server: server).first?.kg == 72, "올린 뒤에는 서버가 정본")
        let m = model([])
        m.saveWeight(71.5)
        #expect(m.weights.first?.pending == true)
    }

    @Test func deletedCustomExerciseLeavesTheListButKeepsItsName() {
        let m = model([])
        m.custom = [GymCustomExercise(id: "cust_x", name: "내 종목", part: "back")]
        m.deleteExercise("cust_x")
        m.custom = GymSyncLogic.mergeCustom(local: m.custom, server: m.custom)
        #expect(!m.exercisesForPart("back").contains { $0.id == "cust_x" })
        #expect(m.exerciseName("cust_x") == "내 종목")
        m.updateSettings { $0.deletedExercises = [] }
    }

    // MARK: 화면 값

    @Test func clearedKeypadMeansZeroButUntouchedEmptyMeansNothing() {
        var k = KeypadContext(field: .weight, buffer: "5", fresh: false, pairHidesWeight: false)
        KeypadBuffer.apply("del", to: &k)
        #expect(k.displayBuffer == "0" && k.value == 0)
        #expect(KeypadContext(field: .weight, buffer: "", fresh: false, pairHidesWeight: false).value == nil)
    }

    @Test func homeResumeCardShowsTheExerciseBeingViewed() {
        let m = model([GymBlock(exerciseId: "bench_press", sets: [set(60, 10, false)]), GymBlock(exerciseId: "squat", sets: [set(100, 5, false)])])
        m.selectBlock(1)
        #expect(GymHomeLogic.resumeSummary(session: m.session, selectedIdx: m.selectedBlockIdx).blockIdx == 1)
        #expect(GymHomeLogic.resumeSummary(session: m.session).blockIdx == 0)
    }

    @Test func dayDetailCountsTheWorkoutInProgress() {
        let s = GymSession(id: "a", date: "2026-12-31", startTime: 0, blocks: [
            GymBlock(exerciseId: "squat", sets: [set(100, 5, true), set(100, 5, false)])], status: .active)
        let e = GymDayDetailLogic.entry(for: s, custom: [], now: 30 * 60_000)
        #expect(e.vol == 500 && e.min == 30)
    }

    @Test func cardioMinutesAreRoundedOncePerDay() {
        let run = GymSession(id: "r", date: "2026-12-31", blocks: [GymBlock(exerciseId: "treadmill", sets: [
            GymSet(done: true, duration: 630), GymSet(done: true, duration: 630)])], status: .completed)
        let t = GymSessionLogic.cardioDayTotals(history: [run], exerciseId: "treadmill", from: "2026-12-31", to: "2026-12-31")
        #expect(t["2026-12-31"]?[.duration] == 21)
        #expect(GymHomeLogic.cardioDays(sessions: [run], custom: [])["2026-12-31"]?.min == 21)
    }

    @Test func pickerShowsTheLastPerformedValue() {
        let def = GymExercises.def("bench_press", custom: [])!
        #expect(AddExerciseSheet.meta(def, prev: GymBlock(exerciseId: "bench_press", sets: [set(62.5, 8, true)])) == "62.5kg × 8회")
        #expect(AddExerciseSheet.meta(def).hasSuffix("회"))
    }

    @Test func cancellingLoginIsNotAnError() {
        #expect(GymAppModel.loginErrorText(NSError(domain: "com.apple.AuthenticationServices.WebAuthenticationSession", code: 1)) == nil)
        #expect(GymAppModel.loginErrorText(URLError(.notConnectedToInternet)) != nil)
        #expect(GymAppModel.loginErrorText(CloudStore.AuthError.emailNotAllowed)?.contains("허용되지 않은") == true)
    }
}
