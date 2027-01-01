import Testing
import Foundation
@testable import GymCore

// 기존 거리 전용 기록은 신규 시간 입력 전환 후에도 그대로 표시된다.
@Suite struct CardioDistanceOnlyTests {

    @Test func summaryTextUsesWhateverIsRecorded() {
        #expect(GymSessionLogic.cardioSummary(distanceKm: 2.2, durationSec: nil) == "2.2km")
        #expect(GymSessionLogic.cardioSummary(distanceKm: 3, durationSec: 1500) == "3km · 25분")
        #expect(GymSessionLogic.cardioSummary(distanceKm: nil, durationSec: 1800) == "30분")
        #expect(GymSessionLogic.cardioSummary(distanceKm: 0, durationSec: 0) == "—")
        #expect(GymSessionLogic.cardioSummary(distanceKm: nil, durationSec: nil) == "—")
    }

    @Test(arguments: ["treadmill", "recumbent_bike", "stair_climber"])
    func dayDetailShowsDistanceOnlyRun(exerciseId: String) {
        let s = GymSession(id: "d", date: "2026-09-26", blocks: [
            GymBlock(exerciseId: exerciseId, sets: [GymSet(done: true, distance: 2.2)])],
                           status: .completed)
        #expect(GymDayDetailLogic.entry(for: s, custom: []).ex[0].s == "2.2km")
    }

    // 같은 날 두 세션을 합칠 때도 거리만 있는 기록은 "0분" 없이, 거리 먼저로.
    @Test(arguments: ["treadmill", "recumbent_bike", "stair_climber"])
    func dayDetailMergeOfDistanceOnlyRuns(exerciseId: String) {
        func run(_ id: String, _ km: Double) -> GymDayEntry {
            GymDayDetailLogic.entry(for: GymSession(id: id, date: "2026-09-26", blocks: [
                GymBlock(exerciseId: exerciseId, sets: [GymSet(done: true, distance: km)])],
                                                    status: .completed), custom: [])
        }
        #expect(GymDayDetailLogic.merged([run("a", 2.2), run("b", 1.0)]).ex[0].s == "3.2km")
    }

    @Test(arguments: ["treadmill", "recumbent_bike", "stair_climber"])
    func nextPreviewShowsDistanceOnlyOrDash(exerciseId: String) {
        let s = GymSession(id: "p", date: "2026-09-26", blocks: [
            GymBlock(exerciseId: exerciseId, sets: [GymSet(distance: 2.2)])], status: .active)
        #expect(GymHomeLogic.blockPreview(s.blocks[0], custom: []).summary == "2.2km")
        let empty = GymBlock(exerciseId: exerciseId, sets: [GymSet(preset: true)])
        #expect(GymHomeLogic.blockPreview(empty, custom: []).summary == "—")
    }

    @Test func durationSavePreservesDistanceAndRejectsMissingTime() {
        let legacy = GymSet(preset: false, distance: 2.2)
        #expect(GymSessionLogic.commitCardio(legacy, refDurationSec: nil) == nil)

        let typed = GymSessionLogic.applyCardio(legacy, field: .duration, value: 30)
        let saved = GymSessionLogic.commitCardio(typed, refDurationSec: 1080)
        #expect(saved?.duration == 1800 && saved?.distance == 2.2)
        #expect(saved?.done == true && saved?.preset == false)

        let ghost = GymSessionLogic.commitCardio(GymSet(preset: true), refDurationSec: 1080)
        #expect(ghost?.duration == 1080 && ghost?.distance == nil && ghost?.done == true)
        #expect(GymSessionLogic.commitCardio(GymSet(preset: true), refDurationSec: 0) == nil)
        #expect(GymSessionLogic.commitCardio(GymSet(duration: 0), refDurationSec: 1080) == nil)
    }

    @Test func durationAndLegacyDistanceSurviveRoundTripAndHomeAggregation() throws {
        let day = "2026-12-07"
        let session = GymSession(id: "mixed", date: day, blocks: [
            GymBlock(exerciseId: "treadmill", sets: [GymSet(done: true, distance: 2.2)]),
            GymBlock(exerciseId: "recumbent_bike", sets: [GymSet(done: true, duration: 1800)])
        ], status: .completed)
        let decoded = try JSONDecoder().decode(GymSession.self, from: JSONEncoder().encode(session))
        #expect(decoded.blocks[0].sets[0].distance == 2.2 && decoded.blocks[0].sets[0].duration == nil)
        #expect(decoded.blocks[1].sets[0].duration == 1800 && decoded.blocks[1].sets[0].distance == nil)
        #expect(GymDayDetailLogic.entry(for: decoded, custom: []).ex.map(\.s) == ["2.2km", "30분"])
        let now = try #require(GymWeightLogic.isoFmt.date(from: day))
        let week = GymHomeLogic.cardioWeek(sessions: [decoded], custom: [], now: now, metric: .duration)
        #expect(week.thisTotal == 30 && week.thisDays == 1)
        #expect(GymHomeLogic.cardioDays(sessions: [decoded], custom: [])[day]?.km == 2.2)
        #expect(GymHomeLogic.cardioRenewChip(thisTotal: 30, prevTotal: 25, metric: .duration)?.value == "+5분")
    }

    @Test(arguments: ["recumbent_bike", "stair_climber"])
    func newCardioDistanceSurvivesEncodingWithoutChangingCycleHistory(exerciseId: String) throws {
        let session = GymSession(id: "bike", date: "2026-10-14", blocks: [
            GymBlock(exerciseId: "cycle", sets: [GymSet(done: true, distance: 4)]),
            GymBlock(exerciseId: exerciseId, sets: [GymSet(done: true, distance: 2.2)]),
        ], status: .completed)
        let decoded = try JSONDecoder().decode(GymSession.self, from: JSONEncoder().encode(session))
        #expect(decoded.blocks.map(\.exerciseId) == ["cycle", exerciseId])
        #expect(decoded.blocks[1].sets[0].distance == 2.2)
        #expect(decoded.blocks[1].sets[0].duration == nil)
        let detail = GymDayDetailLogic.entry(for: decoded, custom: [])
        #expect(detail.ex.map(\.n) == ["사이클", GymExercises.resolveName(exerciseId)])
        #expect(detail.ex.map(\.s) == ["4km", "2.2km"])
        #expect(GymHomeLogic.cardioDays(sessions: [decoded], custom: [])[session.date]?.km == 6.2)
        #expect(GymHomeLogic.liftDays(sessions: [decoded], custom: []).isEmpty)
    }
}
