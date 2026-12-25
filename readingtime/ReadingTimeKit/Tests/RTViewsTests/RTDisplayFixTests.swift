import Testing
import Foundation
import Combine
@testable import RTViews

// 화면 표시 결함 모음 (2026-12-25 점검) — 저장된 값은 맞는데 화면이 다른 값·다른 책·시안 값을 보여주던 곳들.

private func ymd(_ y: Int, _ m: Int, _ d: Int, _ h: Int = 12, _ min: Int = 0) -> Date {
    Calendar(identifier: .gregorian).date(from: DateComponents(year: y, month: m, day: d, hour: h, minute: min))!
}
private func book(_ isbn: String, _ title: String, added: Date = ymd(2026, 8, 1), finishedAt: Date? = nil, millie: String? = nil) -> RTBook {
    RTBook(isbn: isbn, title: title, author: "", publisher: "", coverUrl: "", addedAt: added,
           finished: finishedAt != nil, finishedAt: finishedAt, millieBookId: millie)
}
private func sess(_ isbn: String?, _ at: Date, min: Int, place: (id: String, name: String?, lat: Double, lng: Double)? = nil) -> RTSessionRecord {
    RTSessionRecord(isbn: isbn, mode: "flip", seconds: min * 60, endedAt: at, pauseCount: 0,
                    latitude: place?.lat, longitude: place?.lng, placeId: place?.id, placeName: place?.name)
}

@MainActor
@Suite struct RTLastRecordRowTests {
    // 기록이 없는 실계정에 시안 값(몰입 · 22분 · 오늘 21:47)이 떴다
    @Test func noRecordShowsEmptyTextNotDemo() {
        #expect(Screen02Home.lastRecordText(title: nil, minutes: nil) == "아직 기록이 없어요")
        #expect(Screen02Home.lastRecordText(title: "몰입", minutes: 22) == "몰입 · 22분 읽음")
        #expect(Screen02Home.lastRecordText(title: "사피엔스", minutes: nil) == "사피엔스 · 밀리에서 읽음")
    }

    // 밀리에서 하루에 두 권 이상 읽은 날 — 책마다의 시간을 알 수 없는데 '0분 읽음' 으로 떴다
    @Test func millieDayWithSeveralBooksHasNoMinutes() {
        let m = RTAppModel()
        m.now = { ymd(2026, 8, 27, 22) }
        m.userData = RTUserData(books: [], sessions: [])
        m.ebookDaily = ["2026-08-27": 1800]
        m.ebookBooks = ["2026-08-27": ["사피엔스", "삼미"]]
        m.ebookReadAt = ["사피엔스": ymd(2026, 8, 27, 21), "삼미": ymd(2026, 8, 27, 20)]
        let r = m.lastRecord
        #expect(r?.title == "사피엔스" && r?.isEbook == true)
        #expect(r != nil && r?.minutes == nil)
        m.ebookBooks = ["2026-08-27": ["사피엔스"]]
        #expect(m.lastRecord?.minutes == 30)
    }

    // 잘못 엎었다 저장한 12초가 '0분 읽음' 으로 떠 있었다 — 밀리와 같이 1분 미만은 대표로 내세우지 않는다
    @Test func shortRecordIsNotTheLastRecord() {
        let m = RTAppModel()
        m.now = { ymd(2026, 8, 27, 22) }
        var short = sess("B", ymd(2026, 8, 27, 21), min: 0); short.seconds = 12
        m.userData = RTUserData(books: [book("A", "몰입"), book("B", "파친코")],
                                sessions: [sess("A", ymd(2026, 8, 26), min: 15), short])
        #expect(m.lastRecord?.title == "몰입" && m.lastRecord?.minutes == 15)
        m.openRecentDetail()
        #expect(m.selectedISBN == "A", "행에 뜬 책과 열리는 책이 같다")
        m.userData = RTUserData(books: [book("B", "파친코")], sessions: [short])
        #expect(m.lastRecord == nil, "짧은 기록뿐이면 아직 기록이 없는 것과 같다")
    }

    // 마지막 기록의 책을 지웠다 — 행을 누르면 관계없는 '읽는 중 책' 상세가 열렸다
    @Test func deletedBookRecordDoesNotOpenAnotherBook() {
        let m = RTAppModel()
        m.userData = RTUserData(books: [book("B", "파친코")], sessions: [sess("GONE", ymd(2026, 8, 27), min: 10)])
        m.nav(.home)
        m.openRecentDetail()
        #expect(m.route == .home)
        #expect(m.selectedISBN == nil)
    }
}

@MainActor
@Suite struct RTDoneLedgerTests {
    // 밤에 들어 멈추고 다음 날 아침 '여기까지 읽기' — 종료 시각이 아침으로, 일시정지가 밤새로 나왔다(저장값은 밤이 맞다)
    @Test func endAndPauseComeFromLastStop() {
        var t = ymd(2026, 8, 27, 22, 0)
        let m = RTAppModel()
        m.sessionSeed = 0
        m.login()
        m.userData = RTUserData(books: [book("A", "몰입")], sessions: [])
        m.now = { t }
        m.simFlip(at: t)
        m.togglePause(at: ymd(2026, 8, 27, 22, 30))     // 30분 읽고 들었다
        t = ymd(2026, 8, 28, 8, 0)
        m.endSession()
        let l = Screen06Done(model: m).live
        #expect(l?.startHM == "22:00" && l?.endHM == "22:30")
        #expect(l?.pauseLabel == "1회 · 0분")
    }

    @Test func pauseBetweenIsCounted() {
        var t = ymd(2026, 8, 27, 21, 0)
        let m = RTAppModel()
        m.sessionSeed = 0
        m.login()
        m.userData = RTUserData(books: [book("A", "몰입")], sessions: [])
        m.now = { t }
        m.simFlip(at: t)
        m.togglePause(at: ymd(2026, 8, 27, 21, 10))
        m.togglePause(at: ymd(2026, 8, 27, 21, 25))     // 15분 쉬고 이어서
        t = ymd(2026, 8, 27, 21, 40)
        m.endSession()                                  // 기록 중에 끝냈다
        let l = Screen06Done(model: m).live
        #expect(l?.endHM == "21:40" && l?.pauseLabel == "1회 · 15분")
    }

    // 기록 중에 끝냈다가 '이어 읽기' 로 돌아가 15분 뒤 재개 — 횟수는 0 인데 시작·종료·읽은 시간의 합이 15분 비었다
    @Test func gapWithoutPauseCountIsShown() {
        var t = ymd(2026, 8, 27, 21, 0)
        let m = RTAppModel()
        m.sessionSeed = 0
        m.login()
        m.userData = RTUserData(books: [book("A", "몰입")], sessions: [])
        m.now = { t }
        m.simFlip(at: t)
        t = ymd(2026, 8, 27, 21, 20); m.endSession()    // 기록 중에 끝냈다
        m.resumeFromDone()
        t = ymd(2026, 8, 27, 21, 35); m.togglePause()   // 15분 뒤 이어서
        t = ymd(2026, 8, 27, 21, 45); m.endSession()
        let l = Screen06Done(model: m).live
        #expect(m.session?.elapsed == 30 * 60)
        #expect(l?.endHM == "21:45" && l?.pauseLabel == "1회 · 15분")
        t = ymd(2026, 8, 27, 23, 0)
        #expect(Screen06Done(model: m).live?.endHM == "21:45", "화면을 열어 둔 채 다시 그려져도 같은 값")
    }

    // 분끼리 더하면 저장 뒤 홈의 '오늘' 보다 1분 적었다 (32분 40초 + 26분 40초 = 59분)
    @Test func todayTotalAddsSecondsBeforeRounding() {
        var t = ymd(2026, 8, 27, 21, 0)
        let m = RTAppModel()
        m.sessionSeed = 0
        m.login()
        var before = sess("A", ymd(2026, 8, 27, 9), min: 0); before.seconds = 32 * 60 + 40
        m.userData = RTUserData(books: [book("A", "몰입")], sessions: [before])
        m.now = { t }
        m.startSession(.tap, at: t)
        t = t.addingTimeInterval(26 * 60 + 40)
        m.refreshElapsed()
        #expect(Screen04FlipPaused(model: m).todayMin == 59)
        #expect(Screen05TapRecording(model: m).todayMin == 59)
        m.endSession()
        #expect(Screen06Done(model: m).live?.todayMin == 32 && Screen06Done(model: m).live?.todayAfterMin == 59)
        m.saveSession()
        #expect(m.todaySeconds / 60 == 59)
    }

    // 자정을 넘겨 끝낸 세션 — '오늘' 막대는 저장될 날(끝난 날)의 합이어야 한다
    @Test func todayTotalIsTheDayItWillBeSavedOn() {
        var t = ymd(2026, 8, 27, 22, 0)
        let m = RTAppModel()
        m.sessionSeed = 0
        m.login()
        m.userData = RTUserData(books: [book("A", "몰입")], sessions: [sess("A", ymd(2026, 8, 27, 9), min: 20)])
        m.now = { t }
        m.simFlip(at: t)
        m.togglePause(at: ymd(2026, 8, 27, 22, 30))
        t = ymd(2026, 8, 28, 8, 0)
        m.endSession()
        let l = Screen06Done(model: m).live
        #expect(l?.todayMin == 20)
        #expect(l?.dayTitle == "8월 27일의 리딩타임")
        // 같은 날이면 종전 그대로
        t = ymd(2026, 8, 27, 22, 31)
        let same = Screen06Done(model: m).live
        #expect(same?.dayTitle == "오늘의 리딩타임" && same?.todayMin == 20)
    }
}

@MainActor
@Suite struct RTDetailDayCountTests {
    // 완독한 책의 'N일째' 가 완독 뒤에도 계속 늘었다
    @Test func finishedBookStopsCounting() {
        let m = RTAppModel()
        m.now = { ymd(2026, 12, 25) }
        let done = book("A", "몰입", added: ymd(2026, 8, 1), finishedAt: ymd(2026, 8, 20, 23))
        let reading = book("B", "파친코", added: ymd(2026, 12, 20))
        m.userData = RTUserData(books: [done, reading], sessions: [])
        #expect(m.daysSinceAdded(done) == 20)
        #expect(m.daysSinceAdded(reading) == 6)
        // 다시 읽는 책(완독 해제, 완독일은 남아 있다)은 오늘까지 센다
        var again = done; again.finished = false
        #expect(m.daysSinceAdded(again) == 147)
    }
}

@Suite struct RTLibraryReadingSortTests {
    let old = book("A", "나목", added: ymd(2026, 8, 1))
    let new = book("B", "파친코", added: ymd(2026, 8, 20))
    let mid = book("C", "몰입", added: ymd(2026, 8, 10))

    // 정렬을 바꿔도 '읽는 중' 목록은 추가한 순서 그대로였다
    @Test func nameSortAppliesToReading() {
        #expect([old, new, mid].readingSortedForLibrary(.name, lastRead: [:]).map(\.title) == ["나목", "몰입", "파친코"])
    }
    // 최근순 = 마지막으로 읽은 순 (홈 카드와 같은 기준). 읽은 적 없으면 추가한 때
    @Test func recentUsesLastRead() {
        let r = [old, new, mid].readingSortedForLibrary(.recent, lastRead: ["A": ymd(2026, 8, 25)])
        #expect(r.map(\.isbn) == ["A", "B", "C"])
    }
    // 읽는 중 책엔 별점이 없다(다시 읽는 책만 있다) — 별점순에서도 같은 별점끼리는 최근순
    @Test func ratingKeepsRecentOrderForUnrated() {
        var again = mid; again.rating = 5
        #expect([old, new, again].readingSortedForLibrary(.rating, lastRead: [:]).map(\.isbn) == ["C", "B", "A"])
    }
}

@MainActor
@Suite struct RTStatsDisplayTests {
    let seo = (id: "KR:서울특별시:서교동", name: String?("서교동"), lat: 37.556, lng: 126.929)
    let hap = (id: "KR:서울특별시:합정동", name: String?("합정동"), lat: 37.549, lng: 126.913)
    let grid = (id: "37.600,127.100", name: String?.none, lat: 37.6, lng: 127.1)

    // 하루에 같은 책을 두 번 읽으면 '2권' 으로 셌다
    @Test func daySheetCountsBooksNotSessions() {
        let ds = RTStats.live(data: RTUserData(books: [book("A", "몰입"), book("B", "파친코")], sessions: [
            sess("A", ymd(2026, 8, 27, 9), min: 10), sess("A", ymd(2026, 8, 27, 21), min: 20),
        ]), now: ymd(2026, 8, 27))
        #expect(RTStats.daySheet(ds, year: 2026, month: 8, day: 27).sub == "1권 · 30분 읽음")
    }

    // 08 기록 행은 1분으로 올려 보이는데 같은 기록이 날짜 시트에서는 0분이었다
    @Test func daySheetRoundsShortRecordUpLikeDetail() {
        var short = sess("A", ymd(2026, 8, 27, 9), min: 0); short.seconds = 40
        let ds = RTStats.live(data: RTUserData(books: [book("A", "몰입"), book("B", "파친코")],
                                               sessions: [short, sess("B", ymd(2026, 8, 27, 21), min: 30)]),
                              now: ymd(2026, 8, 27))
        #expect(RTStats.daySheet(ds, year: 2026, month: 8, day: 27).rows.map(\.value) == ["30분", "1분"])
    }

    // 몇 초짜리 기록이 책 순위에 '1일 읽음 · 0:00' 한 줄로 남고, 읽은 날도 요약보다 많이 세었다
    @Test func rankingFollowsOneMinuteRule() {
        func short(_ isbn: String, _ d: Int) -> RTSessionRecord { var s = sess(isbn, ymd(2026, 8, d), min: 0); s.seconds = 20; return s }
        let books = [book("A", "몰입"), book("B", "파친코"), book("C", "나목", finishedAt: ymd(2026, 8, 21))]
        let ds = RTStats.live(data: RTUserData(books: books, sessions: [
            short("A", 20), sess("A", ymd(2026, 8, 22), min: 15), short("B", 23), short("C", 21),
        ]), now: ymd(2026, 8, 27))
        let mo = RTStats.month(ds, year: 2026, month: 8)
        #expect(mo.readDays == 1)
        #expect(mo.ranked.map { "\(ds.books[$0.book].title)|\($0.days)|\($0.done)" } == ["몰입|1|false", "나목|1|true"])
        #expect(RTStats.recentRanked(ds).ranked == mo.ranked)
        #expect(mo.totalSec == 960, "합계 초는 그대로 — 홈 합계와 같다")
    }

    // 위치 없는 종이 기록에 핀 아이콘만 남아 있었다
    @Test func rowWithoutPlaceHasNoPin() {
        let ds = RTStats.live(data: RTUserData(books: [book("A", "몰입")], sessions: [
            sess("A", ymd(2026, 8, 27, 9), min: 10), sess("A", ymd(2026, 8, 27, 21), min: 20, place: seo),
        ]), now: ymd(2026, 8, 27))
        let rows = RTStats.daySheet(ds, year: 2026, month: 8, day: 27).rows
        #expect(rows.map(\.pin) == [true, false])
        #expect(rows.map(\.sub) == ["서교동", "위치 없음"])
    }

    // 실데이터의 장소는 동 단위인데 '2개 도시' 로 셌다. 시안 데모(실제 도시들)는 그대로
    @Test func chipCountsPlaces() {
        let ds = RTStats.live(data: RTUserData(books: [book("A", "몰입")], sessions: [
            sess("A", ymd(2026, 8, 1), min: 10, place: seo), sess("A", ymd(2026, 8, 2), min: 10, place: hap),
        ]), now: ymd(2026, 8, 27))
        #expect(RTStats.chipText(ds) == "2곳 · 1개 대륙")
        #expect(RTStats.chipText(RTStatsDemo.dataset) == "10개 도시 · 4개 대륙")
    }

    // 주소를 못 찾은 장소만 있으면 대륙을 알 수 없다 — '0개 대륙' 은 쓰지 않는다
    @Test func chipWithoutContinentOmitsIt() {
        let ds = RTStats.live(data: RTUserData(books: [book("A", "몰입")], sessions: [
            sess("A", ymd(2026, 8, 1), min: 10, place: grid),
        ]), now: ymd(2026, 8, 27))
        #expect(RTStats.chipText(ds) == "1곳")
    }

    // 주소를 못 찾은 장소는 좌표가 이름으로 보였다 — 시트·핀·날짜 행 모두
    @Test func unnamedPlaceDoesNotShowCoordinates() {
        let ds = RTStats.live(data: RTUserData(books: [book("A", "몰입")], sessions: [
            sess("A", ymd(2026, 8, 1), min: 10, place: grid),
        ]), now: ymd(2026, 8, 27))
        #expect(RTStats.placeSheet(ds, place: 0).title == "이름 없는 장소")
        #expect(RTStats.daySheet(ds, year: 2026, month: 8, day: 1).rows.first?.sub == "이름 없는 장소")
        #expect(RTStats.clusters(ds) { _ in .zero }.first?.label == "이름 없는 장소")
    }

    // 소연 기록을 볼 때도 지도 카드가 내 동네를 비췄다
    @Test func cardAnchorFollowsSubject() {
        let m = RTAppModel()
        m.userData = RTUserData(books: [book("A", "몰입")], sessions: [sess("A", ymd(2026, 8, 1), min: 10, place: seo)])
        m.partnerData = RTUserData(books: [book("B", "파친코")], sessions: [sess("B", ymd(2026, 8, 1), min: 10, place: hap)])
        #expect(m.cardAnchorCoord?.lng == seo.lng)
        m.statsSubject = .partner
        #expect(m.cardAnchorCoord?.lng == hap.lng)
        m.partnerData = RTUserData(books: [], sessions: [])
        #expect(m.cardAnchorCoord == nil, "위치 기록이 없으면 전체 핀 프레이밍 — 내 동네로 대신하지 않는다")
    }

    // 주소를 못 찾아 좌표 키가 된 기록은 지도에서 옆 장소와 합쳐지는데, 카드 중심은 따로 세어 다른 동네를 골랐다
    @Test func cardAnchorUsesMergedPlaces() {
        let near = (id: "37.555,126.929", name: String?.none, lat: 37.555, lng: 126.929)   // 서교동에서 약 110m
        let m = RTAppModel()
        m.userData = RTUserData(books: [book("A", "몰입")], sessions: [
            sess("A", ymd(2026, 8, 1), min: 30, place: seo), sess("A", ymd(2026, 8, 2), min: 40, place: near),
            sess("A", ymd(2026, 8, 3), min: 50, place: hap),
        ])
        #expect(m.cardAnchorCoord?.lat == seo.lat)
    }
}

@MainActor
@Suite struct RTBackSwipeTargetTests {
    // 전체 화면 지도에서 연 책 상세 — 지도는 뒤에 남아 있는데 상세의 뒤로 가기 스와이프까지 막혔다
    @Test func detailOpenedFromMapCanSwipeBack() {
        let m = RTAppModel()
        m.nav(.stats)
        m.openMapFullscreen()
        #expect(RTRootView.backTarget(m) == nil, "지도 위에서는 지도를 밀어야 하므로 스와이프로 나가지 않는다")
        m.openBookDetail(isbn: "A")
        #expect(RTRootView.backTarget(m) == .stats)
        #expect(RTRootView.mapUnderDetail(m), "지도는 상세 뒤에 남아 확대한 상태를 지킨다")
        // 상세에서 서재로 나가면(완독 저장·책 삭제) 지도와 무관하다 — 서재의 스와이프까지 막혔다
        m.nav(.library)
        #expect(RTRootView.backTarget(m) == .home)
        m.nav(.detail)
        #expect(RTRootView.backTarget(m) == .library && !RTRootView.mapUnderDetail(m))
    }
    @Test func sheetsBlockSwipe() {
        let m = RTAppModel()
        m.nav(.library)
        #expect(RTRootView.backTarget(m) == .home)
        m.openSheet(.sort)
        #expect(RTRootView.backTarget(m) == nil)
    }
}

// 진행 중 세션에 위치를 싣는다 — 앱 셸의 픽스는 메모리에만 있어, 읽는 중에 앱이 종료됐다 복원된 기록은 지도에 남지 않았다
@MainActor
@Suite struct RTSessionPlacePersistTests {
    private func model() -> RTAppModel {
        let m = RTAppModel()
        m.sessionSeed = 0
        m.login()
        m.userData = RTUserData(books: [book("A", "몰입")], sessions: [])
        return m
    }

    @Test func restoredSessionKeepsItsPlace() throws {
        let m = model()
        var fix: RTPlaceFix?
        m.locationProvider = { fix }
        var saved: Data?
        m.onSessionPersist = { s in saved = s.flatMap { try? JSONEncoder().encode($0) } }
        m.simFlip()
        m.tick()                                    // 아직 위치를 못 잡았다
        fix = RTPlaceFix(latitude: 37.556123, longitude: 126.929456, placeId: "KR:서울특별시:서교동", placeName: "서교동")
        m.tick()

        let r = model()                             // 앱이 종료됐다 다시 뜸 — 픽스는 비어 있다
        r.locationProvider = { nil }
        r.restoreSession(try JSONDecoder().decode(RTSession.self, from: #require(saved)))
        r.endSession(); r.saveSession()
        let rec = r.userData?.sessions.last
        #expect(rec?.placeName == "서교동")
        #expect(rec?.latitude == 37.556 && rec?.longitude == 126.929, "진행 중 저장본도 소수 셋째 자리까지만")
    }

    // 시작 직후 잠그거나 일시정지해 틱이 멈춰도 역지오코딩 결과를 즉시 세션에 실어 영속화한다 (2026-12-25 교차 검증)
    @Test func attachSessionPlacePersistsWithoutTickAndKeepsResolvedName() throws {
        let m = model()
        var saved: Data?
        m.onSessionPersist = { s in saved = s.flatMap { try? JSONEncoder().encode($0) } }
        m.simFlip()
        m.togglePause()                             // 틱 없이 일시정지(또는 백그라운드)
        let resolved = RTPlaceFix(latitude: 37.556123, longitude: 126.929456,
                                  placeId: "KR:서울특별시:서교동", placeName: "서교동", country: "대한민국")
        m.attachSessionPlace(resolved)
        let decoded = try JSONDecoder().decode(RTSession.self, from: #require(saved))
        #expect(decoded.place?.placeName == "서교동")
        #expect(decoded.place?.latitude == 37.556 && decoded.place?.longitude == 126.929)
        // 저장 시점 provider 가 이름 없는 좌표 키만 돌려줘도 이미 해석된 이름을 보존한다
        m.locationProvider = { RTPlaceFix(latitude: 37.556, longitude: 126.929, placeId: "37.556,126.929") }
        m.endSession(); m.saveSession()
        #expect(m.userData?.sessions.last?.placeName == "서교동")
    }

    @Test func oldSavedSessionWithoutPlaceStillDecodes() throws {
        let old = #"{"mode":"flip","status":"paused","elapsed":90,"pauseCount":1,"startedAt":800000000,"isbn":"A"}"#
        let s = try JSONDecoder().decode(RTSession.self, from: Data(old.utf8))
        #expect(s.place == nil && s.stoppedAt == nil && s.elapsed == 90)
    }

    // 기록 고치기는 위치를 쓰지 않는다 — 시트가 열렸다는 신호가 갈 때 이미 고치는 대상이 서 있어야 앱이 구분한다
    @Test func editorTargetIsSetBeforeSheetOpens() {
        let m = model()
        let rec = sess("A", ymd(2026, 8, 1), min: 10)
        m.userData = RTUserData(books: [book("A", "몰입")], sessions: [rec])
        var seen: [Bool] = []
        let c = m.$sheet.dropFirst().sink { if $0 == .addtime { seen.append(m.editingRecord != nil) } }
        m.openRecordEditor(rec)
        m.closeSheet()
        m.openSheet(.addtime)
        c.cancel()
        #expect(seen == [true, false])
    }
}

@MainActor
@Suite struct RTLibraryReturnTests {
    private func model() -> RTAppModel {
        let m = RTAppModel()
        m.login()
        m.userData = RTUserData(books: [book("A", "몰입"), book("B", "파친코", finishedAt: ymd(2026, 8, 20))], sessions: [])
        return m
    }

    // 상세에서 돌아온 서재는 보던 책 자리로 — 홈에서 들어가면 처음부터
    @Test func remembersTheBookOnlyWhenComingBackFromDetail() {
        let m = model()
        m.nav(.library)
        #expect(m.libraryReturnISBN == nil)
        m.openBookDetail(isbn: "B")
        m.nav(m.detailOrigin)
        #expect(m.route == .library && m.libraryReturnISBN == "B")
        m.nav(.home); m.nav(.library)
        #expect(m.libraryReturnISBN == nil)
    }

    @Test func deletedBookIsNotRemembered() {
        let m = model()
        m.nav(.library)
        m.openBookDetail(isbn: "B")
        m.deleteBook()
        #expect(m.libraryReturnISBN == nil)
    }
}

@MainActor
@Suite struct RTNoBookDetailTests {
    // 책을 모르는 기록만 있고 읽는 중인 책이 없다 — 시안 책(몰입 4:12)의 상세가 떴고, 거기서 읽으면 책 없는 기록이 남았다
    @Test func recordWithoutAnyBookDoesNotOpenDemoDetail() {
        let m = RTAppModel()
        m.login()
        m.userData = RTUserData(books: [], sessions: [sess(nil, ymd(2026, 8, 27), min: 20)])
        m.openRecentDetail()
        #expect(m.route == .home)
        m.userData = RTUserData(books: [book("A", "몰입")], sessions: [sess(nil, ymd(2026, 8, 27), min: 20)])
        m.openRecentDetail()
        #expect(m.route == .detail && m.selectedBook?.isbn == "A")
    }

    @Test func deletedBookRowSaysDeleted() {
        let m = RTAppModel()
        m.login()
        m.userData = RTUserData(books: [book("A", "몰입")], sessions: [sess("Z", ymd(2026, 8, 27), min: 20)])
        #expect(m.lastRecord?.title == "삭제한 책")
    }
}
