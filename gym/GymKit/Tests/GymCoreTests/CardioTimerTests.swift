import Foundation
import Testing
@testable import GymCore

// 유산소 타이머 순수 로직 (사용자 2026-12-30) — 시각을 인자로 넣어 계산만 본다.
@Suite struct CardioTimerTests {
    typealias L = GymSessionLogic
    let t0 = 1_800_000_000_000.0
    func sec(_ s: Double) -> Double { t0 + s * 1000 }
    func running(_ set: GymSet = GymSet(preset: true)) -> GymSet {
        var s = set; s.timer = GymCardioTimer(startedAt: t0); return s
    }
    func session(_ sets: [(String, GymSet)]) -> GymSession {
        GymSession(id: "live", date: "2026-12-30", startTime: Int64(t0),
                   blocks: sets.map { GymBlock(exerciseId: $0.0, sets: [$0.1]) }, status: .active)
    }

    @Test func elapsedIsComputedFromTheStartTime() {
        let t = GymCardioTimer(startedAt: t0, bankedMs: 5_000)
        #expect(t.elapsedSec(now: sec(0)) == 5)
        #expect(t.elapsedSec(now: sec(0.999)) == 5)
        #expect(t.elapsedSec(now: sec(7200)) == 7205)
        #expect(t.elapsedSec(now: sec(-60)) == 5, "기기 시계가 뒤로 가도 줄지 않는다")
        #expect(GymCardioTimer(bankedMs: 90_000).elapsedSec(now: sec(999)) == 90, "멈춘 타이머")
    }

    @Test func oneMinuteBoundarySwitchesFromPreviousRecordToTimer() {
        let s = running()
        #expect(L.cardioReading(s, refDurationSec: 900, now: sec(59.999)) == .init(seconds: 900, source: .previous))
        #expect(L.cardioReading(s, refDurationSec: 900, now: sec(60)) == .init(seconds: 60, source: .timer))
        #expect(L.cardioReading(s, refDurationSec: nil, now: sec(59)).source == .empty)
        #expect(L.commitCardio(s, refDurationSec: 900, now: sec(59.999))?.duration == 900)
        #expect(L.commitCardio(s, refDurationSec: 900, now: sec(60))?.duration == 60)
        #expect(L.commitCardio(s, refDurationSec: nil, now: sec(59)) == nil, "저장할 값이 없으면 타이머도 그대로")
    }

    @Test func typedTimeWinsAndTimerKeepsRunning() {
        let typed = L.applyCardio(running(), field: .duration, value: 18)
        #expect(typed.timer?.startedAt == t0)
        #expect(L.cardioReading(typed, refDurationSec: 900, now: sec(3000)) == .init(seconds: 1080, source: .entered))
        #expect(L.commitCardio(typed, refDurationSec: 900, now: sec(3000))?.duration == 1080)
    }

    @Test func typedZeroCannotBeSavedSoTheTimerTakesOver() {
        let zero = L.applyCardio(running(), field: .duration, value: 0)
        #expect(L.cardioReading(zero, refDurationSec: 900, now: sec(30)) == .init(seconds: 0, source: .entered))
        #expect(L.commitCardio(zero, refDurationSec: 900, now: sec(30)) == nil)
        #expect(L.commitCardio(zero, refDurationSec: 900, now: sec(600))?.duration == 600)
    }

    @Test func saveStopsAndUndoContinuesWithoutTheSavedGap() throws {
        let saved = try #require(L.commitCardio(running(), refDurationSec: 900, now: sec(724.6)))
        #expect(saved.duration == 724 && saved.done && !saved.preset)
        #expect(saved.timer?.startedAt == nil)
        #expect(L.cardioReading(saved, refDurationSec: 900, now: sec(5000)) == .init(seconds: 724, source: .saved))

        let undone = L.revertCardio(saved, now: sec(800))
        #expect(!undone.done && undone.preset && undone.duration == nil)
        #expect(!L.cardioEntered(undone), "되돌린 뒤 그대로 종료해도 기록이 아니다")
        #expect(undone.timer?.elapsedSec(now: sec(800)) == 724)
        #expect(undone.timer?.elapsedSec(now: sec(810)) == 734)
        // 두 번 저장하고 되돌려도 쌓인 시간이 맞는다.
        let again = try #require(L.commitCardio(undone, refDurationSec: nil, now: sec(860)))
        #expect(again.duration == 784)
        #expect(L.revertCardio(again, now: sec(9000)).timer?.elapsedSec(now: sec(9001)) == 785)
    }

    @Test func undoKeepsTypedTimeAndClearsFilledTime() throws {
        let typed = try #require(L.commitCardio(L.applyCardio(running(), field: .duration, value: 30),
                                                refDurationSec: 900, now: sec(700)))
        let a = L.revertCardio(typed, now: sec(710))
        #expect(a.duration == 1800 && !a.preset && !a.done)

        // 저장된 타이머 값을 손으로 고치면 그때부터 직접 입력이다.
        let filled = try #require(L.commitCardio(running(), refDurationSec: nil, now: sec(700)))
        let b = L.revertCardio(L.applyCardio(filled, field: .duration, value: 13), now: sec(710))
        #expect(b.duration == 780 && !b.preset)

        // 함께 들어 있던 거리는 사라지지 않는다.
        let withKm = try #require(L.commitCardio(running(GymSet(distance: 2.2)), refDurationSec: nil, now: sec(700)))
        let c = L.revertCardio(withKm, now: sec(710))
        #expect(c.duration == nil && c.distance == 2.2 && !c.preset)
    }

    @Test func movingBetweenCardioExercisesRunsOnlyTheVisibleOne() throws {
        var s = session([("treadmill", GymSet(preset: true)), ("recumbent_bike", GymSet(preset: true))])
        let run = s.blocks[0].sets[0].id, bike = s.blocks[1].sets[0].id
        s = try #require(L.focusCardioTimer(s, on: run, now: sec(0)))
        #expect(s.blocks[1].sets[0].timer == nil)
        #expect(L.focusCardioTimer(s, on: run, now: sec(5)) == nil, "이미 돌고 있으면 바꾸지 않는다")

        s = try #require(L.focusCardioTimer(s, on: bike, now: sec(600)))
        #expect(s.blocks[0].sets[0].timer?.elapsedSec(now: sec(900)) == 600)
        #expect(s.blocks[1].sets[0].timer?.elapsedSec(now: sec(900)) == 300, "넘어온 때부터 잰다")

        s = try #require(L.focusCardioTimer(s, on: run, now: sec(900)))
        #expect(s.blocks[0].sets[0].timer?.elapsedSec(now: sec(910)) == 610)
        #expect(s.blocks[1].sets[0].timer?.elapsedSec(now: sec(910)) == 300)
        #expect(s.blocks.allSatisfy { $0.sets[0].preset && $0.sets[0].duration == nil }, "세트 값은 건드리지 않는다")
    }

    @Test func cardPassedWithinAMinuteStartsOverLater() throws {
        var s = session([("treadmill", GymSet(preset: true)), ("squat", GymSet(weight: 60, reps: 5, preset: true))])
        let run = s.blocks[0].sets[0].id
        s = try #require(L.focusCardioTimer(s, on: run, now: sec(0)))
        s = try #require(L.focusCardioTimer(s, on: nil, now: sec(40)))
        #expect(s.blocks[0].sets[0].timer == nil)
        s = try #require(L.focusCardioTimer(s, on: run, now: sec(1800)))
        #expect(s.blocks[0].sets[0].timer?.elapsedSec(now: sec(1801)) == 1)
    }

    @Test func savedSetNeverRestartsAndKeepsItsUndoTime() throws {
        let saved = try #require(L.commitCardio(running(), refDurationSec: 900, now: sec(30)))
        #expect(saved.duration == 900)
        let s = session([("treadmill", saved)])
        #expect(L.focusCardioTimer(s, on: saved.id, now: sec(40)) == nil)
        #expect(L.focusCardioTimer(s, on: nil, now: sec(40)) == nil)
        #expect(L.revertCardio(saved, now: sec(50)).timer?.elapsedSec(now: sec(50)) == 30)
    }

    @Test func finishedRecordsAndServerCopiesHaveNoTimer() throws {
        let saved = try #require(L.commitCardio(running(), refDurationSec: nil, now: sec(724)))
        let block = GymBlock(exerciseId: "treadmill", sets: [saved, running()])
        let finished = L.finishBlock(block, now: sec(730), isCardio: true)
        #expect(finished.sets.count == 1 && finished.sets[0].timer == nil && finished.sets[0].duration == 724)

        var s = session([("treadmill", saved)]); s.blocks.append(GymBlock(exerciseId: "recumbent_bike", sets: [running()]))
        #expect(GymSyncLogic.sessionsToPush(history: [], current: s)[0].blocks.flatMap(\.sets).allSatisfy { $0.timer == nil })
        let done = L.finalize(s, endTime: Int64(sec(800)))
        #expect(done.blocks.count == 1, "타이머만 돈 종목은 남지 않는다")
        #expect(done.blocks[0].sets[0].timer == nil)
        let json = String(decoding: try JSONEncoder().encode(done), as: UTF8.self)
        #expect(!json.contains("timer"))
    }

    @Test func oldSetsDecodeWithoutTimerAndNewOnesRoundTrip() throws {
        let old = #"{"weight":null,"reps":null,"done":false,"preset":false,"duration":1500}"#
        let set = try JSONDecoder().decode(GymSet.self, from: Data(old.utf8))
        #expect(set.timer == nil && set.duration == 1500)
        #expect(L.cardioReading(set, refDurationSec: 900, now: sec(0)) == .init(seconds: 1500, source: .entered))

        let partial = try JSONDecoder().decode(GymSet.self, from: Data(#"{"timer":{}}"#.utf8))
        #expect(partial.timer == GymCardioTimer())
        let back = try JSONDecoder().decode(GymSet.self, from: JSONEncoder().encode(running()))
        #expect(back.timer?.elapsedSec(now: sec(3600)) == 3600)
    }

    @Test func clockTextShowsHoursOnlyPastAnHour() {
        #expect(L.clockText(seconds: 0) == "0:00")
        #expect(L.clockText(seconds: 59) == "0:59")
        #expect(L.clockText(seconds: 3599) == "59:59")
        #expect(L.clockText(seconds: 3600) == "1:00:00")
        #expect(L.clockText(seconds: 3909) == "1:05:09")
        #expect(L.clockText(seconds: -5) == "0:00")
    }
}
