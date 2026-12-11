import Foundation
import Testing
import GymCore
@testable import GymViews

// 트레드밀·좌식 자전거·천국의계단 — 동일한 시간 전용 모델 배선.
@MainActor @Suite struct CardioSwipeSaveTests {

    func model(exerciseId: String, history: [GymSession], set: GymSet = GymSet(preset: true)) -> GymAppModel {
        let s = GymSession(id: "live", date: "2026-09-26", startTime: 1_000,
                           blocks: [GymBlock(exerciseId: exerciseId, sets: [set])], status: .active)
        let m = GymAppModel(snapshotSession: s)
        m.history = history
        return m
    }
    func previous(_ exerciseId: String, minutes: Double? = 18) -> GymSession {
        GymSession(id: "p-\(exerciseId)", date: "2026-09-25", startTime: 0,
                          blocks: [GymBlock(exerciseId: exerciseId,
                                            sets: [GymSet(done: true, duration: minutes.map { $0 * 60 }, distance: 2.1)])],
                          status: .completed)
    }

    @Test(arguments: ["treadmill", "recumbent_bike", "stair_climber"])
    func swipeWithoutInputSavesPreviousDurationAndSurvivesEnd(exerciseId: String) {
        let m = model(exerciseId: exerciseId, history: [previous(exerciseId)])
        #expect(m.commitCardio())
        #expect(m.session.blocks[0].sets[0].duration == 1080)
        #expect(m.session.blocks[0].sets[0].done)
        #expect(m.session.blocks[0].sets[0].distance == nil)
        m.endSession()
        #expect(m.history.first { $0.id == "live" }?.blocks[0].sets[0].duration == 1080)
    }

    @Test(arguments: ["treadmill", "recumbent_bike", "stair_climber"])
    func swipeSavesEnteredDuration(exerciseId: String) {
        var typed = GymSet(preset: false); typed.duration = 1800
        let m = model(exerciseId: exerciseId, history: [previous(exerciseId)], set: typed)
        #expect(m.commitCardio())
        #expect(m.session.blocks[0].sets[0].duration == 1800)
        m.endSession()
        #expect(m.history.first { $0.id == "live" }?.blocks[0].sets[0].duration == 1800)
    }

    @Test(arguments: ["treadmill", "recumbent_bike", "stair_climber"])
    func nothingToSaveDoesNothing(exerciseId: String) {
        let m = model(exerciseId: exerciseId, history: [])
        #expect(m.commitCardio() == false)
        #expect(m.session.blocks[0].sets[0].done == false)
    }

    @Test func latestDistanceOnlyRecordIsNotCopiedIntoNewTimeRecord() {
        let m = model(exerciseId: "treadmill", history: [previous("treadmill", minutes: nil)])
        #expect(!m.commitCardio())
        m.applyKeypad(.duration, value: 30)
        m.endSession()
        let saved = m.history.first { $0.id == "live" }?.blocks[0].sets[0]
        #expect(saved?.duration == 1800 && saved?.distance == nil)
    }

    // 우 스와이프 = 되돌리기 (근력과 같은 revertToPreviousSet).
    @Test(arguments: ["treadmill", "recumbent_bike", "stair_climber"])
    func rightSwipeUndoesSave(exerciseId: String) {
        let m = model(exerciseId: exerciseId, history: [previous(exerciseId)])
        m.commitCardio()
        m.revertToPreviousSet()
        #expect(m.session.blocks[0].sets[0].done == false)
    }

    @Test(arguments: ["recumbent_bike", "stair_climber"])
    func newCardioDoesNotReuseOtherCardioDurations(exerciseId: String) {
        let otherId = exerciseId == "recumbent_bike" ? "stair_climber" : "recumbent_bike"
        let m = model(exerciseId: exerciseId, history: [previous("cycle"), previous("treadmill"), previous(otherId)])
        #expect(m.commitCardio() == false)
        #expect(m.session.blocks[0].sets[0].distance == nil)
        #expect(m.session.blocks[0].sets[0].done == false)
    }

    @Test(arguments: ["recumbent_bike", "stair_climber"])
    func newCardioUsesOnlyItsOwnPreviousDuration(exerciseId: String) {
        let m = model(exerciseId: exerciseId, history: [
            previous("cycle", minutes: 40), previous("treadmill", minutes: 22),
            previous(exerciseId, minutes: 45),
        ])
        #expect(m.commitCardio())
        #expect(m.session.blocks[0].sets[0].duration == 2700)
        #expect(m.session.blocks[0].sets[0].distance == nil)
    }

    @Test(arguments: ["recumbent_bike", "stair_climber"])
    func newCardioCanBeAddedFromCardioPicker(exerciseId: String) throws {
        let m = GymAppModel(snapshotSession: GymSession(id: "new", date: "2026-10-14"))
        m.history = []
        m.custom = []
        m.settings = GymUserSettings(hiddenExercises: ["cycle"])
        let def = try #require(m.selectableExercises(part: "cardio").first { $0.id == exerciseId })
        #expect(AddExerciseSheet.meta(def) == "시간 (분)")
        m.addExercise(def.id)
        #expect(m.currentExerciseId == def.id)
        #expect(m.currentCardKind == .cardio)
        #expect(m.session.blocks.count == 1)
        #expect(m.session.blocks[0].sets.count == 1)
        m.applyKeypad(.duration, value: 30)
        #expect(m.commitCardio())
        #expect(m.session.blocks[0].sets[0].duration == 1800)
        #expect(m.session.blocks[0].sets[0].distance == nil)
    }
}
