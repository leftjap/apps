import Testing
import Foundation
import Combine
@testable import RTViews

// 엎기 자동 재개의 시간 제한 — 앱을 끄지 않은 채 잠가 두면 몇 시간 뒤 폰을 뒤집어 놓기만 해도 기록이 이어졌고,
// 그동안 백그라운드 위치 세션도 계속 켜져 있었다 (2026-12-25 점검).
// 기준: 앱을 떠난 시각과 멈춘 시각 중 늦은 쪽에서 30분. 앱이 화면에 떠 있으면 제한이 없다(04 화면이 '다시 엎으면 이어서' 를 보여준다).
// 30분인 이유: 실기기 로그(2026-12-14 까지)에서 잠근 채 다시 엎어 이어 읽은 간격은 최대 11분, 그보다 길게 쉰 7번은 모두 화면을 눌러 재개했다.
@MainActor
@Suite struct RTFlipIdleTests {
    let t0 = Date(timeIntervalSinceReferenceDate: 800_000_000)
    let limit = RTAppModel.flipIdleLimit

    private func model(_ clock: TestClock) -> RTAppModel {
        let m = RTAppModel()
        m.sessionSeed = 0
        m.login()
        m.userData = RTUserData(books: [RTBook(isbn: "A", title: "몰입", author: "", publisher: "", coverUrl: "",
                                               addedAt: Date(timeIntervalSince1970: 0))], sessions: [])
        m.now = { clock.t }
        return m
    }

    @Test func limitIsThirtyMinutes() { #expect(limit == 1800) }

    // 앱에서 멈춘 뒤 잠갔다 → 앱을 떠난 시각부터
    @Test func pausedInAppCountsFromLeaving() {
        let clock = TestClock(t0)
        let m = model(clock)
        m.simFlip(at: t0)
        m.togglePause(at: t0.addingTimeInterval(60))
        let left = t0.addingTimeInterval(600)
        #expect(m.flipIdleDeadline(leftAppAt: left) == left.addingTimeInterval(limit))
    }

    // 잠근 채 들어 멈췄다 → 멈춘 시각부터 (앱을 떠난 것은 그보다 앞이다)
    @Test func pausedWhileLockedCountsFromPause() {
        let clock = TestClock(t0)
        let m = model(clock)
        m.simFlip(at: t0)
        let lifted = t0.addingTimeInterval(3000)
        m.togglePause(at: lifted)
        #expect(m.flipIdleDeadline(leftAppAt: t0.addingTimeInterval(5)) == lifted.addingTimeInterval(limit))
    }

    // 기록 중에는 끝나는 시각이 없다 — 엎어 둔 채 두 시간을 읽어도 끊기지 않는다
    @Test func recordingHasNoDeadline() {
        let clock = TestClock(t0)
        let m = model(clock)
        m.simFlip(at: t0)
        #expect(m.flipIdleDeadline(leftAppAt: t0) == nil)
    }

    // 03 대기에서 잠갔다 → 앱을 떠난 시각부터
    @Test func waitingCountsFromLeaving() {
        let clock = TestClock(t0)
        let m = model(clock)
        m.start(isbn: "A")
        #expect(m.route == .flipWait)
        #expect(m.flipIdleDeadline(leftAppAt: t0) == t0.addingTimeInterval(limit))
    }

    // 엎기와 무관한 상태(홈·탭 모드)에는 없다
    @Test func otherStatesHaveNoDeadline() {
        let clock = TestClock(t0)
        let m = model(clock)
        #expect(m.flipIdleDeadline(leftAppAt: t0) == nil)
        m.setMode(.tap); m.start(isbn: "A"); m.togglePause()
        #expect(m.route == .tapTimer)
        #expect(m.flipIdleDeadline(leftAppAt: t0) == nil)
    }
}

// 잠금 화면 탭 모드 버튼 — 누른 순간 화면이 보여 주던 상태의 반대를 목표로 보낸다. 꺼진 앱을 버튼이 깨우면 세션은
// 일시정지로 복원되므로, 뒤집기로는 '일시정지'를 누른 것이 재개가 됐다 (2026-12-25 점검).
@MainActor
@Suite struct RTLockScreenButtonTests {
    let t0 = Date(timeIntervalSinceReferenceDate: 800_000_000)

    private func model(_ clock: TestClock) -> RTAppModel {
        let m = RTAppModel()
        m.sessionSeed = 0
        m.login()
        m.userData = RTUserData(books: [
            RTBook(isbn: "A", title: "몰입", author: "", publisher: "", coverUrl: "", addedAt: Date(timeIntervalSince1970: 0)),
            RTBook(isbn: "B", title: "파친코", author: "", publisher: "", coverUrl: "", addedAt: Date(timeIntervalSince1970: 100)),
        ], sessions: [])
        m.now = { clock.t }
        return m
    }

    @Test func pauseAfterRestoreStaysPaused() {
        let clock = TestClock(t0.addingTimeInterval(600))
        let m = model(clock)
        m.restoreSession(RTSession(mode: .tap, status: .recording, elapsed: 60, pauseCount: 0, startedAt: t0,
                                   isbn: "A", anchorAt: t0, anchorElapsed: 0))
        #expect(m.session?.status == .paused)
        m.setSessionPaused(true)
        #expect(m.session?.status == .paused)
        #expect(m.session?.elapsed == 60)
        #expect(m.restoredGap == 540, "꺼져 있던 시간은 앱을 열었을 때 묻는다")
    }

    @Test func setPausedIsIdempotentBothWays() {
        let clock = TestClock(t0)
        let m = model(clock)
        m.setMode(.tap); m.start(isbn: "A")
        clock.t = t0.addingTimeInterval(30)
        m.setSessionPaused(false)                       // 이미 기록 중
        #expect(m.session?.status == .recording && m.session?.pauseCount == 0)
        m.setSessionPaused(true)
        #expect(m.session?.status == .paused && m.session?.pauseCount == 1 && m.session?.elapsed == 30)
        m.setSessionPaused(true)                        // 두 번 눌러도 그대로
        #expect(m.session?.status == .paused && m.session?.pauseCount == 1)
        clock.t = t0.addingTimeInterval(90)
        m.setSessionPaused(false)
        clock.t = t0.addingTimeInterval(100)
        m.refreshElapsed()
        #expect(m.session?.elapsed == 40)
    }

    @Test func noSessionIsIgnored() {
        let m = model(TestClock(t0))
        m.setSessionPaused(true)
        #expect(m.session == nil)
    }

    // ── 잠금 화면에 보낼 내용 ──

    // 홈에서 고른 책이 '읽는 중 책'(가장 최근)과 다를 때 — 잠금 화면 제목은 이 세션의 책이다
    @Test func titleIsTheSessionsBook() {
        let clock = TestClock(t0)
        let m = model(clock)
        #expect(m.currentBook?.isbn == "B")
        var seen: [String?] = []
        let c = m.$session.sink { s in seen.append(m.lockScreenState(for: s)?.bookTitle) }   // 앱과 같은 시점(값이 바뀌기 직전)
        m.homeCardIndex = m.homeCards.firstIndex { $0.isbn == "A" }!
        m.simFlip(at: t0)
        #expect(seen.last == "몰입")
        c.cancel()
    }

    // 초 틱에는 같은 값이라 다시 보내지 않는다. 멈추면 달라진다.
    @Test func stateChangesOnlyOnTransitions() {
        let clock = TestClock(t0)
        let m = model(clock)
        m.simFlip(at: t0)
        let a = m.lockScreenState(for: m.session)
        clock.t = t0.addingTimeInterval(5)
        for _ in 0..<7 { m.tick() }                     // 틱이 벽시계보다 앞서도
        #expect(m.lockScreenState(for: m.session) == a)
        #expect(a?.startedAt == t0 && a?.paused == false)
        m.togglePause(at: t0.addingTimeInterval(60))
        let p = m.lockScreenState(for: m.session)
        #expect(p != a && p?.paused == true && p?.pausedElapsed == 60)
        clock.t = t0.addingTimeInterval(500)
        #expect(m.lockScreenState(for: m.session) == p)
    }

    // 복원한 뒤 '꺼져 있던 시간 넣기'를 누르면 멈춘 시간이 바뀐다 — 잠금 화면도 새 값이어야 한다
    @Test func includingGapChangesState() {
        let clock = TestClock(t0.addingTimeInterval(600))
        let m = model(clock)
        m.restoreSession(RTSession(mode: .flip, status: .recording, elapsed: 60, pauseCount: 0, startedAt: t0,
                                   isbn: "A", anchorAt: t0, anchorElapsed: 0))
        let before = m.lockScreenState(for: m.session)
        m.includeRestoredGap()
        let after = m.lockScreenState(for: m.session)
        #expect(before?.pausedElapsed == 60 && after?.pausedElapsed == 600)
    }

    // 엎기 대기가 끝나면 안내가 달라진다. 세션이 없으면 보낼 것도 없다.
    @Test func idleFlagAndNoSession() {
        let clock = TestClock(t0)
        let m = model(clock)
        #expect(m.lockScreenState(for: nil) == nil)
        m.simFlip(at: t0); m.togglePause(at: t0.addingTimeInterval(60))
        #expect(m.lockScreenState(for: m.session)?.flipIdle == false)
        #expect(m.lockScreenState(for: m.session, flipIdle: true)?.flipIdle == true)
    }

    @Test func statusLabels() {
        #expect(RTLiveActivityLockView.statusLabel(paused: false, tapMode: false, flipIdle: false) == "기록 중")
        #expect(RTLiveActivityLockView.statusLabel(paused: true, tapMode: false, flipIdle: false) == "일시정지됨 · 다시 엎으면 이어서")
        #expect(RTLiveActivityLockView.statusLabel(paused: true, tapMode: false, flipIdle: true) == "일시정지됨 · 앱을 열어 이어서")
        #expect(RTLiveActivityLockView.statusLabel(paused: true, tapMode: true, flipIdle: false) == "일시정지됨")
    }
}

// 1분 미만 세션 — 잘못 시작한 것이 '저장하기'로 0분 기록이 됐다 (서버 백업: 61개 중 10개). 저장하기 전에 묻는다.
@MainActor
@Suite struct RTShortSessionTests {
    let t0 = Date(timeIntervalSinceReferenceDate: 800_000_000)

    private func done(after sec: TimeInterval, live: Bool = true) -> RTAppModel {
        let clock = TestClock(t0)
        let m = RTAppModel()
        m.sessionSeed = 0
        m.login()
        if live {
            m.userData = RTUserData(books: [RTBook(isbn: "A", title: "몰입", author: "", publisher: "", coverUrl: "",
                                                   addedAt: Date(timeIntervalSince1970: 0))], sessions: [])
        }
        m.now = { clock.t }
        m.simFlip(at: t0)
        clock.t = t0.addingTimeInterval(sec)
        m.endSession()
        return m
    }

    @Test func asksOnlyUnderOneMinute() {
        #expect(done(after: 59).sessionUnderOneMinute)
        #expect(!done(after: 60).sessionUnderOneMinute)
        #expect(!done(after: 5, live: false).sessionUnderOneMinute, "데모(시안)에서는 묻지 않는다")
    }

    // 묻고 나서의 선택은 그대로 저장·폐기다
    @Test func choiceIsRespected() {
        let keep = done(after: 30); keep.saveSession()
        #expect(keep.userData?.sessions.map(\.seconds) == [30] && keep.route == .home)
        let drop = done(after: 30); drop.deleteSession()
        #expect(drop.userData?.sessions.isEmpty == true && drop.route == .home)
    }
}

// 시간 직접 추가의 위치 — 지금 읽은 것으로 적을 때만 지금 위치를 붙인다. 일시를 지난 시각으로 바꾸면 어디서 읽었는지
// 알 수 없는데, 집에서 어제 카페 독서를 적으면 지도에 집으로 찍혔다 (2026-12-25 점검).
@MainActor
@Suite struct RTAddTimeLocationTests {
    let t0 = Date(timeIntervalSinceReferenceDate: 800_000_000)

    private func model() -> RTAppModel {
        let m = RTAppModel()
        m.login()
        m.userData = RTUserData(books: [RTBook(isbn: "A", title: "몰입", author: "", publisher: "", coverUrl: "",
                                               addedAt: Date(timeIntervalSince1970: 0))], sessions: [])
        m.now = { t0 }
        m.locationProvider = { RTPlaceFix(latitude: 37.55, longitude: 126.92, placeId: "KR:서울:서교동", placeName: "서교동", country: "대한민국") }
        m.openSheet(.addtime)
        return m
    }

    @Test func nowKeepsLocation() {
        let m = model()
        m.addTime()
        #expect(m.userData?.sessions.last?.placeId == "KR:서울:서교동")
    }

    @Test func pastDateHasNoLocation() {
        let m = model()
        m.addtimeDate = t0.addingTimeInterval(-86_400)
        m.addTime()
        let r = m.userData?.sessions.last
        #expect(r?.placeId == nil && r?.latitude == nil && r?.placeName == nil && r?.country == nil)
        #expect(r?.endedAt == t0.addingTimeInterval(-86_400))
    }

    // 휠을 열었다가 지금 그대로 둔 경우(몇 분 차이)는 지금으로 본다
    @Test func withinTenMinutesCountsAsNow() {
        let m = model()
        m.addtimeDate = t0.addingTimeInterval(-9 * 60)
        m.addTime()
        #expect(m.userData?.sessions.last?.placeId == "KR:서울:서교동")
    }

    // 미래로 돌린 값은 지금으로 잘리므로 위치도 지금 것이다
    @Test func futureClampsToNow() {
        let m = model()
        m.addtimeDate = t0.addingTimeInterval(3600)
        m.addTime()
        #expect(m.userData?.sessions.last?.endedAt == t0 && m.userData?.sessions.last?.placeId != nil)
    }
}

// 완료(06) 화면에서 저장하지 않고 잠그면 잠금 화면이 '다시 엎으면 이어서' 라고 안내했지만 센서는 꺼진 뒤였다 (2026-12-25 점검)
@MainActor
@Suite struct RTLockScreenOnDoneTests {
    @Test func doneScreenHasNoLockScreenTimer() {
        let m = RTAppModel()
        m.sessionSeed = 0
        m.login()
        m.userData = RTUserData(books: [RTBook(isbn: "A", title: "몰입", author: "", publisher: "", coverUrl: "",
                                               addedAt: Date(timeIntervalSince1970: 0))], sessions: [])
        m.start(isbn: "A"); m.simFlip()
        #expect(m.lockScreenState(for: m.session) != nil)
        m.endSession()
        #expect(m.route == .done && m.session != nil)
        #expect(m.lockScreenState(for: m.session) == nil)
        // $route 는 바뀌기 직전에 온다 — self.route 가 아직 06 이어도 넘겨받은 값으로 판단한다
        #expect(m.lockScreenState(for: m.session, route: .flipTimer)?.paused == true)
        m.resumeFromDone()
        #expect(m.lockScreenState(for: m.session)?.paused == true)
        #expect(m.lockScreenState(for: m.session, route: .done) == nil)
    }

    // 완료(06) 화면에 있는데 잠금 화면 버튼 인텐트가 뒤늦게 도착해도 세션이 기록 중으로 되돌아가면 안 된다 (2026-12-25 교차 검증)
    @Test func lockScreenButtonOnDoneDoesNotResumeSession() {
        let m = RTAppModel()
        m.sessionSeed = 0
        m.login()
        m.userData = RTUserData(books: [RTBook(isbn: "A", title: "몰입", author: "", publisher: "", coverUrl: "",
                                               addedAt: Date(timeIntervalSince1970: 0))], sessions: [])
        m.setMode(.tap); m.start(isbn: "A")
        m.endSession()
        #expect(m.route == .done && m.session?.status == .paused)
        m.setSessionPaused(false)
        #expect(m.route == .done && m.session?.status == .paused, "06 완료 화면에서는 잠금 화면 버튼이 세션을 재개하지 않는다")
    }
}
