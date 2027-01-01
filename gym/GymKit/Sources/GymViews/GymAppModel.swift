import SwiftUI
import GymCore
#if canImport(UIKit)
import UIKit
#endif

// 앱 상태 — 라우팅 + 세션 상태머신 (PWA app.js·session.js 이식). 화면이 이 모델을 구동한다.
public enum GymRoute: Equatable { case login, home, session, stats, summary, admin }

@MainActor
public final class GymAppModel: ObservableObject {
    // 로그인 게이트 — 형제 앱(readingtime·PWA) 정합. 미로그인은 .login 에서 막힌다.
    // restoreCloud(부트) 가 기존 세션 복원 성공 시 .home 으로 전환한다.
    @Published public var route: GymRoute = .login
    // 인증 확정 전 = 로그인 폼 대신 중립 스플래시(런치 배경). 이미 로그인된 사용자에게
    // 로그인 화면이 깜빡이는 것을 막는다. route 는 .login 유지(게이트 회귀 테스트 정합) —
    // restoreCloud 가 복원 성공 시 .home 으로, 실패 시 authResolved=true 로 로그인 폼을 드러낸다.
    // 기본 true(스냅샷/테스트 무영향); 실앱 부트에서만 false 로 시작.
    @Published public var authResolved: Bool = true

    /// 인증 상태 → 진입 라우트 (로그인됨=홈, 아니면 게이트).
    public static func routeAfterAuth(signedIn: Bool) -> GymRoute { signedIn ? .home : .login }
    @Published public var session: GymSession { didSet { LocalStore.saveSession(session) } }
    @Published public var history: [GymSession]      // 완료 세션 이력 (홈·통계·직전기록·프리셋)
    @Published public var prs: [GymPR]               // 개인 기록 (PR 감지)
    @Published public var prMoment: Int = 0          // PR 팝 트리거 (증가 시 뷰가 팝)
    @Published public var custom: [GymCustomExercise]    // 커스텀 운동 (이름·부위 resolve)
    @Published public var weights: [GymWeight]           // 체중 로그
    @Published public var settings: GymUserSettings      // 사용자 설정 (관리 편집 → 반응형)
    // 동기화 상태 — 실패를 화면에 드러내고, 기기 진단(컨테이너 덤프)으로도 읽을 수 있게 영속한다.
    @Published public var syncState: GymSyncState { didSet { LocalStore.saveSyncState(syncState) } }
    // 홈/통계/세션 "오늘" 기준. 실앱은 읽을 때마다 현재 시각이다 — 생성 시점 값을 저장해 두면
    // 백그라운드에 남은 앱이 날짜를 넘겨도 전날에 머문다 (실기기 2026-09-26: 토요일 세션 화면이
    // 금요일을 오늘로 표시). 스냅샷·테스트만 고정값을 주입한다.
    private var pinnedToday: Date? = nil
    public var referenceToday: Date {
        get { pinnedToday ?? Date() }
        set { pinnedToday = newValue }
    }
    // 세션 화면의 "오늘" = 진행 중 세션이 기록될 날. finalize 가 시작 시각(첫 종목 추가)의 날짜로
    // 기록하므로 같은 규칙을 쓴다 — 벽시계를 쓰면 자정을 넘긴 세션의 세트가 다음 날 원에 찍히고
    // 기록은 전날로 들어간다. 첫 종목 전이거나 고정 주입(스냅샷)이면 referenceToday.
    public var sessionDay: Date {
        guard pinnedToday == nil, let st = session.startTime else { return referenceToday }
        return Date(timeIntervalSince1970: Double(st) / 1000)
    }
    public var statsInitialTab: StatsScreenView.Tab = .cal   // 검증 훅용 초기 탭
    public var adminInitialTab: AdminScreenView.Tab = .ex    // 검증 훅용 초기 탭
    public let cloud = CloudStore()   // 클라우드 sync (local-first — 로그인은 선택)

    public init(snapshotSession: GymSession? = nil) {
        // 첫 실행 시 데모 이력·PR·체중 시드 (빈 상태일 때만) → 홈·통계·직전기록이 실데이터 구동.
        GymAppModel.seedIfEmpty()
        // 로컬 영속 우선 로드 (init 할당은 didSet 미발화 → 저장 안 함).
        if let snapshotSession {
            session = snapshotSession   // 스냅샷 검증용 — 영속 오염 없음
        } else if let loaded = LocalStore.loadSession() {
            session = loaded
        } else if GymSnapshot.isActive {
            // 데모 활성 세션 = gymshot 스냅샷 전용 스캐폴딩. 진행 중처럼 보이도록 시작 시각 18분 전.
            var demo = GymAppModel.demoSession()
            demo.startTime = Int64(Date().timeIntervalSince1970 * 1000) - 18 * 60 * 1000
            session = demo
        } else {
            // 실앱 첫 실행 — 빈 활성 세션 → 홈 idle (PWA 정합: 데모 활성 세션 없음.
            // 구 동작은 date 2026-05-06 데모가 스윕 제외라 영구 생존 → 경과 수십만 분 표기 결함)
            session = GymSession(id: UUID().uuidString, date: Self.dayFmt.string(from: Date()), status: .active)
        }
        history = LocalStore.loadSessions()
        prs = LocalStore.loadPRs()
        custom = LocalStore.loadCustomExercises()
        weights = LocalStore.loadWeights()
        settings = LocalStore.loadSettings()
        syncState = LocalStore.loadSyncState()
        // 실앱 부트 — 인증 확정(restoreCloud) 전까지 스플래시. 로그인 폼 조기 노출(깜빡임) 차단.
        // 스냅샷/테스트(snapshotSession 주입·gymshot)는 restoreCloud 를 안 도니 true 유지.
        if snapshotSession == nil && !GymSnapshot.isActive { authResolved = false }
        // 지난 날짜 방치 세션 자동 마감 (§8). 데모/스냅샷 세션은 스캐폴딩 보존 위해 제외.
        if snapshotSession == nil, session.id != "demo" {
            sweepStaleSessionIfNeeded()
        }
        // 재고 있던 유산소 카드로 돌아간다 — 다른 종목이 먼저 뜨면 타이머가 멈춘다.
        if snapshotSession == nil { restoreRunningCardioSelection() }
        // 레거시 시드 퍼지 — 시드 격리(2026-07-10) 이전 컨테이너에 남은 스캐폴딩이 로그인 sync 로
        // 서버 실데이터를 오염시킨 사고 복구. 스냅샷 컨텍스트는 시드가 픽스처라 제외.
        if !GymSnapshot.isActive { purgeLegacySeedData() }
    }

    // MARK: - 레거시 시드 퍼지 (실앱 전용 — 서버 재오염 차단)

    static let legacySeedSessionIds: Set<String> = ["demo", "h_0505", "h_0503", "h_0501", "h_0429"]
    static let legacySeedWeightDates: Set<String> = ["2026-05-06", "2026-05-04", "2026-05-02", "2026-04-29"]
    func purgeLegacySeedData() {
        let h2 = history.filter { !Self.legacySeedSessionIds.contains($0.id) }
        if h2.count != history.count { LocalStore.saveSessions(h2); history = h2 }
        let p2 = prs.filter { pr in pr.sessionId.map { !Self.legacySeedSessionIds.contains($0) } ?? true }
        if p2.count != prs.count { LocalStore.savePRs(p2); prs = p2 }
        // 체중은 날짜+시드 값 범위(72.3~72.9) 동시 일치만 — 실기록 오삭 방지
        let w2 = weights.filter { !(Self.legacySeedWeightDates.contains($0.date) && (72.3...72.9).contains($0.kg)) }
        if w2.count != weights.count { LocalStore.saveWeights(w2); weights = w2 }
    }

    // MARK: - 운동 카탈로그 헬퍼 (Exercises.swift resolve)

    public var currentExerciseId: String { currentBlock?.exerciseId ?? "" }
    public func exerciseName(_ id: String) -> String { GymExercises.resolveName(id, custom: custom) }
    public var currentExerciseName: String { exerciseName(currentExerciseId) }
    public var currentPartId: String { GymExercises.resolvePart(currentExerciseId, custom: custom) }
    public var currentPartName: String { GymExercises.partName(currentPartId) }
    public func increment(for exId: String) -> Double { GymExercises.increment(forExercise: exId, custom: custom) }
    public var currentIsCardio: Bool { GymExercises.def(currentExerciseId, custom: custom)?.isCardio ?? false }

    // MARK: - 직전 세션 조회 (프리셋·직전기록 바·프로그레스바 분모)

    // 이 종목을 포함한 가장 최근 완료 세션의 블록 (현재 세션 제외). history 는 startTime desc.
    public func prevBlock(forExercise exId: String) -> GymBlock? {
        for s in history where s.id != session.id && s.status == .completed {
            if let b = s.blocks.first(where: { $0.exerciseId == exId }) { return GymAssistedLoad.projected(b, custom: custom) }
        }
        return nil
    }
    // 직전 이 종목 총 볼륨 (프로그레스바 고정 분모, spec §6-7). 없으면 0.
    public func prevExerciseVolume(forExercise exId: String) -> Double {
        prevBlock(forExercise: exId)?.sets.reduce(0) { $0 + $1.volume } ?? 0
    }
    // 가장 최근 완료 세션 (우상단 세션 볼륨 분모용).
    public var prevSession: GymSession? {
        history.first { $0.id != session.id && $0.status == .completed }.map { GymAssistedLoad.projected($0, custom: custom) }
    }

    // MARK: - 홈/통계 집계 (KST 기준)

    public static let kst: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Asia/Seoul")!
        c.firstWeekday = 2   // 월요일 시작
        return c
    }()
    public static let dayFmt: DateFormatter = {
        let f = DateFormatter()
        f.calendar = kst; f.timeZone = TimeZone(identifier: "Asia/Seoul")
        f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    // 완료 이력 + (활성 세션에 done 세트 있으면) 진행 중 세션.
    // status 가드 필수 — 종료 직후(요약 화면) 완료 세션이 이력과 이중 계상되던 버그 (플로우 하네스 검출).
    public func allWorkedSessions() -> [GymSession] {
        var xs = history.filter { $0.status == .completed }
        if session.status == .active, session.blocks.contains(where: { $0.sets.contains { $0.done } }) {
            xs.append(session)
        }
        return xs.map { GymAssistedLoad.projected($0, custom: custom) }
    }
    // 특정 날짜에 운동한 세션들.
    public func sessionsOn(_ dayStr: String) -> [GymSession] {
        allWorkedSessions().filter { $0.date == dayStr }
    }
    // 가장 최근 완료 세션 (직전 운동 카드).
    public func lastCompletedSession() -> GymSession? { history.first { $0.status == .completed } }

    // dayStr 이 ref 기준 며칠 전인지 (오늘=0, 어제=1).
    public func daysAgo(_ dayStr: String, from ref: Date) -> Int {
        guard let d = Self.dayFmt.date(from: dayStr) else { return 0 }
        return Self.kst.dateComponents([.day], from: Self.kst.startOfDay(for: d),
                                       to: Self.kst.startOfDay(for: ref)).day ?? 0
    }

    public struct HomeWeekCell: Identifiable {
        public let id = UUID()
        public let label: String; public let num: Int
        public let worked: Bool; public let partName: String?
        public let isToday: Bool
        // 유산소 링 (홈 재설계 2026-08-17 §5). GymHomeLogic.cardioDays 를 그대로 쓴다 —
        // 유산소 카드의 채운 원과 같은 날짜 집합이어야 한다(§14).
        public let cardio: Bool
    }
    /// 주간(월~일) 캘린더 셀. `weekOffset` 은 주 앵커만 옮긴다(-1 = 지난주) — '오늘' 판정은
    /// `ref` 기준 그대로라 2주를 그려도 오늘 표시가 한 곳에만 찍힌다
    /// (사용자 2026-07-25 — 새 주 시작 시 1주만 보면 흐름·이력 확인이 불편).
    public func weekCells(around ref: Date, weekOffset: Int = 0) -> [HomeWeekCell] {
        let cal = Self.kst
        guard let thisMonday = cal.date(from: cal.dateComponents([.yearForWeekOfYear, .weekOfYear], from: ref)),
              let monday = cal.date(byAdding: .day, value: 7 * weekOffset, to: thisMonday) else { return [] }
        let refDay = Self.dayFmt.string(from: ref)
        let labels = ["월", "화", "수", "목", "금", "토", "일"]
        let sessions = allWorkedSessions()
        // worked = 근력일. 유산소만 한 날은 crail 채움이 아니라 teal 링만 받는다 (§5 상태표).
        let worked = GymHomeLogic.liftDays(sessions: sessions, custom: custom)
        let cardio = GymHomeLogic.cardioDays(sessions: sessions, custom: custom)   // 링은 날짜 집합만 쓴다
        return (0..<7).compactMap { i in
            guard let d = cal.date(byAdding: .day, value: i, to: monday) else { return nil }
            let ds = Self.dayFmt.string(from: d)
            let part = sessionsOn(ds).first?.tags.first.map { GymExercises.partName($0) }
            return HomeWeekCell(label: labels[i], num: cal.component(.day, from: d),
                                worked: worked.contains(ds), partName: part,
                                isToday: ds == refDay, cardio: cardio[ds] != nil)
        }
    }
    // 이번 주/지난 주 부위별 완료 세트 수 (부위 밸런스). offset 0=이번주, -1=지난주.
    public func partDoneSets(weekOffset: Int, from ref: Date) -> [String: Int] {
        let cal = Self.kst
        guard let thisMon = cal.date(from: cal.dateComponents([.yearForWeekOfYear, .weekOfYear], from: ref)),
              let monday = cal.date(byAdding: .day, value: 7 * weekOffset, to: thisMon),
              let sunday = cal.date(byAdding: .day, value: 6, to: monday) else { return [:] }
        let lo = Self.dayFmt.string(from: monday), hi = Self.dayFmt.string(from: sunday)
        var counts: [String: Int] = [:]
        for s in allWorkedSessions() where s.date >= lo && s.date <= hi {
            for b in s.blocks {
                let part = GymExercises.resolvePart(b.exerciseId, custom: custom)
                guard !part.isEmpty else { continue }
                counts[part, default: 0] += b.sets.filter(\.done).count
            }
        }
        return counts
    }
    // 세션의 완료 세트 볼륨 (active/completed 공통).
    public func doneVolume(_ s: GymSession) -> Double {
        GymAssistedLoad.projected(s, custom: custom).blocks.reduce(0.0) {
            $0 + $1.sets.filter(\.done).reduce(0.0) { $0 + $1.externalVolume }
        }
    }
    public var metricHistory: [GymSession] { history.map { GymAssistedLoad.projected($0, custom: custom) } }
    public var assistedBodyWeightKg: Double? {
        GymAssistedLoad.currentBodyWeight(weights: weights, today: Self.dayFmt.string(from: referenceToday))
    }
    public var currentIsAssisted: Bool {
        session.blocks.indices.contains(currentBlockIdx) && GymAssistedLoad.isAssisted(session.blocks[currentBlockIdx], custom: custom)
    }
    private func captureAssistedSet(block: Int, set: Int, isNewCommit: Bool = false) {
        guard GymAssistedLoad.isAssisted(session.blocks[block], custom: custom) else { return }
        let stored = session.blocks[block].sets[set]
        let body = stored.done && !isNewCommit && stored.bodyWeightKg == nil ? nil : assistedBodyWeightKg
        session.blocks[block].sets[set] = GymAssistedLoad.snapshot(stored, bodyWeightKg: body)
    }
    // 날짜 상세 entry (§9-1·§5-2 바텀시트) — 같은 날 다중 세션 병합. 기록 없으면 nil.
    public func dayEntry(_ iso: String) -> GymDayEntry? {
        let xs = sessionsOn(iso)
        guard !xs.isEmpty else { return nil }
        return GymDayDetailLogic.merged(xs.map { GymDayDetailLogic.entry(for: $0, custom: custom, now: nowMillis()) })
    }
    // 해당 날짜 완료 세션 삭제 (§9-1 꾹누르기 → 삭제 확인).
    // 삭제 대상 세션 id (그 날짜 전부) — 클라우드 전파용. 순수 함수(테스트 가능).
    public static func sessionIdsToDelete(_ sessions: [GymSession], on iso: String) -> [String] {
        sessions.filter { $0.date == iso }.map(\.id)
    }
    /// 그 날짜의 **done 세트가 하나도 없는 완료 세션** id — 기록이 아닌데 통계 볼륨 히트맵에는
    /// 그날을 운동일로 찍는다 (`CalendarHeat.dayVolumes` 는 완료 세션이면 볼륨 0 이라도 키를 남긴다).
    /// 실기기에서 실제로 하나 생겨 정리 경로를 둔다 (2026-09-17).
    public static func emptyCompletedSessionIds(_ sessions: [GymSession], on iso: String) -> [String] {
        sessions.filter { s in
            s.date == iso && s.status == .completed
                && !s.blocks.contains { $0.sets.contains(where: \.done) }
        }.map(\.id)
    }

    /// 위 조건에 맞는 세션만 지운다 — 기록이 하나라도 있으면 그 세션은 건드리지 않는다.
    /// 서버에서도 지운다(안 하면 다음 sync 에 부활, `deleteSessions` 와 같은 이유).
    public func purgeEmptyCompletedSessions(on iso: String) {
        let all = LocalStore.loadSessions()
        let ids = Set(Self.emptyCompletedSessionIds(all, on: iso))
        guard !ids.isEmpty else { return }
        LocalStore.saveSessions(all.filter { !ids.contains($0.id) })
        history = LocalStore.loadSessions()
        LocalStore.updatePendingDeletes { $0.sessions += ids }
        syncAfterChange()
    }

    public func deleteSessions(on iso: String) {
        let gone = LocalStore.loadSessions().filter { $0.date == iso }
        let ids = Self.sessionIdsToDelete(gone, on: iso)
        LocalStore.saveSessions(LocalStore.loadSessions().filter { $0.date != iso })
        history = LocalStore.loadSessions()
        guard !ids.isEmpty else { return }
        // 서버에서도 삭제 — 안 하면 다음 sync 에 부활. 못 지우면 목록에 남아 다음 동기화가 다시 지운다.
        LocalStore.updatePendingDeletes { $0.sessions += ids }
        reconcilePRs(Set(gone.flatMap { $0.blocks.map(\.exerciseId) }), touched: Set(ids))
        syncAfterChange()
    }
    // 특정 연-월의 운동한 일자 집합 (통계 월 캘린더).
    public func workedDays(year: Int, month: Int) -> Set<Int> {
        let prefix = String(format: "%04d-%02d-", year, month)
        return Set(allWorkedSessions().filter { $0.date.hasPrefix(prefix) }.compactMap { Int($0.date.suffix(2)) })
    }
    // 최근 N주 주간 총볼륨 (오래된→최신, 8주 추이).
    public func weeklyVolumes(weeks: Int, from ref: Date) -> [Double] {
        let cal = Self.kst
        guard let thisMon = cal.date(from: cal.dateComponents([.yearForWeekOfYear, .weekOfYear], from: ref)) else { return [] }
        return stride(from: weeks - 1, through: 0, by: -1).map { i in
            guard let mon = cal.date(byAdding: .day, value: -7 * i, to: thisMon),
                  let sun = cal.date(byAdding: .day, value: 6, to: mon) else { return 0 }
            let lo = Self.dayFmt.string(from: mon), hi = Self.dayFmt.string(from: sun)
            return allWorkedSessions().filter { $0.date >= lo && $0.date <= hi }.reduce(0.0) { $0 + doneVolume($1) }
        }
    }
    // 최근 days 일 종목별 완료 세트 수 (내림차순 top).
    public func exerciseFrequency(days: Int, from ref: Date, top: Int) -> [(exId: String, sets: Int)] {
        guard let lo = Self.kst.date(byAdding: .day, value: -days, to: ref) else { return [] }
        let loStr = Self.dayFmt.string(from: lo)
        var counts: [String: Int] = [:]
        for s in allWorkedSessions() where s.date >= loStr {
            for b in s.blocks {
                let done = b.sets.filter(\.done).count
                if done > 0 { counts[b.exerciseId, default: 0] += done }   // 0-set 종목 제외
            }
        }
        return counts.sorted { $0.value > $1.value }.prefix(top).map { (exId: $0.key, sets: $0.value) }
    }
    // 최근 days 일 부위별 완료 세트 수 (내림차순).
    public func partDistribution(days: Int, from ref: Date) -> [(part: String, sets: Int)] {
        guard let lo = Self.kst.date(byAdding: .day, value: -days, to: ref) else { return [] }
        let loStr = Self.dayFmt.string(from: lo)
        var counts: [String: Int] = [:]
        for s in allWorkedSessions() where s.date >= loStr {
            for b in s.blocks {
                let part = GymExercises.resolvePart(b.exerciseId, custom: custom)
                let done = b.sets.filter(\.done).count
                guard !part.isEmpty, part != "cardio", done > 0 else { continue }
                counts[part, default: 0] += done
            }
        }
        return counts.sorted { $0.value > $1.value }.map { (part: $0.key, sets: $0.value) }
    }
    // 최근 days 일 총 운동 횟수 (부위 도넛 중앙).
    public func sessionCount(days: Int, from ref: Date) -> Int {
        guard let lo = Self.kst.date(byAdding: .day, value: -days, to: ref) else { return 0 }
        let loStr = Self.dayFmt.string(from: lo)
        return allWorkedSessions().filter { $0.date >= loStr }.count
    }

    // 이번 주 운동 횟수 (주간 목표 대비).
    public func sessionsThisWeek(from ref: Date) -> Int {
        let cal = Self.kst
        guard let monday = cal.date(from: cal.dateComponents([.yearForWeekOfYear, .weekOfYear], from: ref)),
              let sunday = cal.date(byAdding: .day, value: 6, to: monday) else { return 0 }
        let lo = Self.dayFmt.string(from: monday), hi = Self.dayFmt.string(from: sunday)
        return Set(allWorkedSessions().filter { $0.date >= lo && $0.date <= hi }.map(\.date)).count
    }

    // MARK: - 관리 (운동 목록·숨김·체중·설정)

    // 부위별 관리 목록 (빌트인 삭제 제외 + 커스텀 + 부위 변경 재할당 + 관리 순서 반영). 숨김도 포함.
    // exercisePartOverride 는 queries.js getExercisesByPart 정합 — 원 부위에서 빼고 대상 부위에 넣음.
    public func exercisesForPart(_ part: String) -> [GymExerciseDef] {
        let override = settings.exercisePartOverride
        let deleted = settings.deletedExercises
        func effectivePart(_ def: GymExerciseDef) -> String { override[def.id] ?? def.part }
        let builtinAll = GymExercises.partOrder.flatMap { GymExercises.listByPart($0) }
        let customDefs = custom.map {
            GymExerciseDef(id: $0.id, name: $0.name, part: $0.part, equipment: $0.equipment,
                           defaultSets: $0.defaultSets, defaultReps: $0.defaultReps,
                           defaultWeight: $0.defaultWeight, met: $0.met)
        }
        let all = (builtinAll + customDefs).filter { !deleted.contains($0.id) && effectivePart($0) == part }
        guard let order = settings.exerciseOrder[part], !order.isEmpty else { return all }
        return all.enumerated()
            .sorted { a, b in
                let ia = order.firstIndex(of: a.element.id) ?? (order.count + a.offset)
                let ib = order.firstIndex(of: b.element.id) ?? (order.count + b.offset)
                return ia < ib
            }
            .map(\.element)
    }
    // 커스텀 운동 추가 (§10-1) — 활성 부위, 장비는 cardio 탭이면 cardio (exercises-admin.js 정합).
    public func createCustomExercise(name: String, part: String) {
        let id = "cust_" + String(UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(8)).lowercased()
        LocalStore.upsertCustomExercise(GymCustomExercise(
            id: id, name: name, part: part, equipment: part == "cardio" ? "cardio" : "barbell",
            defaultSets: 3, defaultReps: 10, defaultWeight: 0, met: 4.0))
        custom = LocalStore.loadCustomExercises()
    }
    // 운동 영구 삭제 (§10-1 꾹누르기) — 빌트인·커스텀 모두 deletedExercises 에 적는다.
    // 커스텀을 로컬 행만 지우면 동기화가 서버 행을 되살렸고, 서버 행까지 지우면 지난 기록의 종목 이름이
    // "cust_1a2b" 로 바뀐다. 정의는 이름표로 남기고 목록에서만 뺀다.
    public func deleteExercise(_ exId: String) {
        updateSettings { if !$0.deletedExercises.contains(exId) { $0.deletedExercises.append(exId) } }
        syncAfterChange()
    }
    // 부위 내 순서 영속 (§10-1 드래그 정렬).
    public func setExerciseOrder(part: String, ids: [String]) {
        updateSettings { $0.exerciseOrder[part] = ids }
    }
    // 오늘 체중 저장 — 최저 신기록 여부 반환 (§10-2 PR 팝).
    @discardableResult
    public func saveWeight(_ kg: Double) -> Bool {
        let today = Self.dayFmt.string(from: Date())
        let isPR = GymWeightLogic.isWeightPR(kg, prev: weights.filter { $0.date != today }.map(\.kg))
        LocalStore.upsertWeight(GymWeight(date: today, kg: kg, height: settings.height, pending: true))
        weights = LocalStore.loadWeights()
        syncAfterChange()
        return isPR
    }
    public func isHidden(_ exId: String) -> Bool { settings.hiddenExercises.contains(exId) }
    public func toggleHidden(_ exId: String) {
        updateSettings { s in
            if let i = s.hiddenExercises.firstIndex(of: exId) { s.hiddenExercises.remove(at: i) }
            else { s.hiddenExercises.append(exId) }
        }
    }
    // 체중 기록 + 직전 대비 증감 (관리 체중 탭).
    public func weightEntries() -> [(w: GymWeight, delta: Double?)] {
        weights.enumerated().map { i, w in
            (w: w, delta: i + 1 < weights.count ? w.kg - weights[i + 1].kg : nil)
        }
    }
    public func updateSettings(_ mutate: (inout GymUserSettings) -> Void) {
        mutate(&settings)
        settings.updatedAt = Double(nowMillis())   // LWW 클럭 (sync.js 정합 — push/pull 동행)
        LocalStore.saveSettings(settings)
    }

    // MARK: - 클라우드 (선택적 sync — spec §4 양방향 병합·안전장치)

    public var pendingAuthTokens: (access: String, refresh: String)? = nil   // 검증 훅 (--auth-tokens)

    // 검증 훅(시뮬 전용) — true 면 실 restore 를 건너뛰고 주입된 syncState 유지 (로그아웃 UI 테스트).
    public var debugForceSignedIn = false

    public func restoreCloud() async {
        if debugForceSignedIn { if route == .login { route = .home }; authResolved = true; return }
        if let t = pendingAuthTokens {
            pendingAuthTokens = nil
            await cloud.setSession(accessToken: t.access, refreshToken: t.refresh)
        } else {
            await cloud.restore()
        }
        syncState.signedIn = cloud.signedIn
        syncState.userEmail = cloud.userEmail
        // 미로그인은 '조용한 정상' 이 아니라 '백업 중단' 이다 — .login 게이트에서 막고 상태도 남긴다.
        if cloud.signedIn, route == .login { route = .home }   // 기존 세션 복원 → 게이트 통과
        // 로그인/미로그인 확정 — 스플래시 종료 (미로그인이면 이제 폼 노출). 동기화를 기다리지 않는다:
        // 첫 동기화가 재시도 중일 때 로그아웃하면 로그인 폼 대신 빈 화면이 떴다.
        authResolved = true
        if cloud.signedIn { await syncNow() }
    }
    @Published public var loginError: String?
    /// 로그인 실패 안내 — 사용자가 창을 닫은 것은 실패가 아니다.
    static func loginErrorText(_ error: Error) -> String? {
        let ns = error as NSError
        if ns.domain == "com.apple.AuthenticationServices.WebAuthenticationSession", ns.code == 1 { return nil }
        if error is CloudStore.AuthError { return "허용되지 않은 계정입니다. 다른 계정으로 로그인해 주세요." }
        return "로그인하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요."
    }
    public func login() async {
        loginError = nil
        do { try await cloud.signInWithGoogle() }
        catch { loginError = Self.loginErrorText(error) }
        if cloud.signedIn { route = .home }        // 로그인 성공 → 게이트 통과
        await syncNow()
    }
    public func logout() async {
        await cloud.signOut()
        syncState.signedIn = false
        syncState.userEmail = nil
        route = .login   // 로그아웃 → 게이트 복귀 (로컬 데이터는 보존, 재로그인 시 복원)
    }

    // 전체 동기화: pull → 충돌 병합(서버 규칙) → 로컬 저장 → push (50% 급감 차단).
    // 부분 실패 시 로컬 보존 (sync.js pullAll/pushAll 정합). 실 왕복은 실기기 검증 필요.
    // 앱 포그라운드 복귀 시 재동기화 — sync 는 앱 종료/백그라운드 전환에 Task 가 죽어
    // '시도만 하고 성공도 실패도 못 한 채' 끝날 수 있다(2026-07-14 실측: lastAttempt 만 남고
    // lastSuccess·lastError 둘 다 없음). 콜드런치 말고도 매 포그라운드에서 재시도해 복구한다.
    public func syncOnForeground() async {
        if cloud.signedIn { await syncNow() } else { await restoreCloud() }
    }

    private var syncing = false   // 중복 sync 방지 (포그라운드 + endSession 동시 발화)
    private var syncAgain = false // 동기화 도중 기록이 바뀌었다 — 끝나면 한 번 더 돈다

    /// 기록을 바꾼 쪽이 부른다. 이미 도는 동기화가 있으면 버리지 않고 이어서 한 번 더 돌린다 —
    /// 안 그러면 방금 끝낸 운동이 빠진 채 "백업 완료" 로 표시된다.
    func syncAfterChange() {
        if syncing { syncAgain = true } else { Task { await syncNow() } }
    }

    public func syncNow() async {
        syncState.signedIn = cloud.signedIn
        syncState.userEmail = cloud.userEmail
        guard cloud.signedIn else { return }   // 미로그인은 restoreCloud 가 이미 위험으로 표시
        guard !syncing else { return }
        syncing = true
        defer { syncing = false }
        repeat {
            syncAgain = false
            await syncOnce()
        } while syncAgain && syncState.lastError == nil && cloud.signedIn
    }

    private func syncOnce() async {
        syncState.lastAttemptAt = nowMillis()
        do {
            // 0. 로컬에서 지운 것을 서버에서도 지운다. 실패하면 목록이 남아 다음에 다시 지운다.
            let dels = LocalStore.loadPendingDeletes()
            try await cloud.deleteSessions(ids: dels.sessions)
            try await cloud.deletePRs(ids: dels.prs)
            // 1. pull
            let fetchedSessions = try await cloud.fetchSessions()
            let fetchedPRs = try await cloud.fetchPRs()
            let serverWeights = try await cloud.fetchWeights()
            let serverCustom = try await cloud.fetchCustomExercises()
            let serverSettings = try await cloud.fetchSettings()
            // 받는 동안 지운 것까지 뺀다 — 안 빼면 삭제 전 서버 목록이 지운 기록을 되살린다.
            let gone = LocalStore.loadPendingDeletes()
            let serverSessions = fetchedSessions.filter { !gone.sessions.contains($0.id) }
            let serverPRs = fetchedPRs.filter { !gone.prs.contains($0.id) }
            LocalStore.updatePendingDeletes { p in
                p.sessions.removeAll { dels.sessions.contains($0) }
                p.prs.removeAll { dels.prs.contains($0) }
            }
            // 2. 병합 — completed 만 이력으로 (진행 세션은 로컬 정본 유지)
            let serverCompleted = serverSessions.filter { $0.status == .completed }
            history = GymSyncLogic.mergeSessions(local: history, server: serverCompleted)
            LocalStore.saveSessions(history)
            // 2b. orphan active 세션 정리 — discard/sweep 로 로컬에선 버렸지만 서버에 남은 0-done active
            // 세션 삭제(현재 세션·done 있는 세션 보존). pull 이 completed 만 병합해 서버 active 가
            // 무한 누적되던 것을 정리 (2026-07-18 실측 3개). 로컬이 이미 버린 결정의 서버 전파.
            let orphanIds = GymSyncLogic.abandonedActiveSessionIds(server: serverSessions, keepId: session.id)
            if !orphanIds.isEmpty { try await cloud.deleteSessions(ids: orphanIds) }
            prs = GymSyncLogic.mergePRs(local: prs, server: serverPRs)
            LocalStore.savePRs(prs)
            weights = GymSyncLogic.mergeWeights(local: weights, server: serverWeights)
            LocalStore.saveWeights(weights)
            custom = GymSyncLogic.mergeCustom(local: custom, server: serverCustom)
            LocalStore.saveCustomExercises(custom)
            if let ss = serverSettings {
                settings = GymSyncLogic.resolveSettings(local: settings, server: ss)
                LocalStore.saveSettings(settings)
            }
            // 3. push — 전체 push 한정 50% 급감 차단 (병합 후라 통상 통과, 방어적 유지)
            if !GymSyncLogic.isShrinkBlocked(localCount: history.count, serverCount: serverCompleted.count) {
                // 완료 세션은 이미 history 에 있다 — 슬롯을 그대로 붙이면 id 중복으로
                // upsert 전체가 21000 으로 실패한다 (백업 4일 중단의 진짜 원인).
                let toPush = GymSyncLogic.sessionsToPush(history: history, current: session)
                try await cloud.upsertSessions(toPush)
            }
            let sentPRs = prs, sentWeights = weights
            try await cloud.upsertPRs(sentPRs)
            try await cloud.upsertWeights(sentWeights)
            clearPending(prs: sentPRs, weights: sentWeights)
            try await cloud.upsertCustomExercises(custom)
            try await cloud.upsertSettings(settings)
            syncState.lastSuccessAt = nowMillis()
            syncState.lastError = nil
        } catch {
            // 일시 실패 — 로컬 보존, 다음 sync 시 재시도 (재시도 5/15/45s 는 CloudStore withRetry).
            // 에러를 삼키지 않고 기록 → 프로필 카드·홈 배너가 드러낸다 (2026-07-14 사고 재발 차단).
            syncState.lastError = String(describing: error)
        }
    }

    /// 서버까지 올라간 수정의 표시를 지운다 — 올리는 사이 또 고친 것은 그대로 둔다.
    private func clearPending(prs sentPRs: [GymPR], weights sentWeights: [GymWeight]) {
        for sent in sentPRs where sent.pending == true {
            if let i = prs.firstIndex(where: { $0.id == sent.id && $0.e1rm == sent.e1rm && $0.sessionId == sent.sessionId }) {
                prs[i].pending = nil
            }
        }
        for sent in sentWeights where sent.pending == true {
            if let i = weights.firstIndex(where: { $0.date == sent.date && $0.kg == sent.kg }) { weights[i].pending = nil }
        }
        LocalStore.savePRs(prs)
        LocalStore.saveWeights(weights)
    }

    // 세션 종료 (§7-1) — done 세트만 보존·빈 블록 제거(finalize) + 칼로리(MET) + 이력 저장 + 요약.
    public func endSession() {
        confirmEnteredCardio()   // 종목 완료를 안 눌렀어도 입력한 유산소 기록은 확정 (요약·홈 누락 방지)
        session.totalCalories = estimatedCalories()   // finalize 전 (유산소 실시간·done 세트 비례 배분)
        let exIds = Set(session.blocks.map(\.exerciseId))
        var done = GymSessionLogic.finalize(GymAssistedLoad.projected(session, custom: custom), endTime: nowMillis())
        done.tags = parts(of: done)   // finalize 뒤 — 담기만 하고 안 한 종목의 부위가 남지 않게
        // 남은 기록이 없으면 이력에 넣지 않는다 — 빈 완료 세션도 통계 달력에는 운동일로 찍히고,
        // 다음 운동의 "직전 세션" 자리를 차지한다. 보여 줄 요약도 없으므로 홈으로 간다.
        guard !done.blocks.isEmpty else {
            discardSession()
            return
        }
        session = done
        LocalStore.upsertSessionHistory(session)
        history = LocalStore.loadSessions()
        reconcilePRs(exIds, touched: [session.id])
        selectedBlockIdx = nil
        route = .summary
        syncAfterChange()
    }

    /// 손 댄(preset false) 유산소 세트를 done 으로 확정 — 세션 종료·자동 마감 공통.
    /// 술어는 GymSessionLogic.cardioEntered — "값>0"만 보면 직전 값을 상속한 프리셋까지
    /// 확정해 유령 기록이 된다 (2026-08-06 이중 집계, 설계 2026-08-10 §1).
    private func confirmEnteredCardio() {
        for bi in session.blocks.indices {
            guard GymExercises.def(session.blocks[bi].exerciseId, custom: custom)?.isCardio == true else { continue }
            for si in session.blocks[bi].sets.indices
            where GymSessionLogic.cardioEntered(session.blocks[bi].sets[si]) {
                session.blocks[bi].sets[si].done = true
            }
        }
    }

    // 지난 날짜 방치 active 세션 자동 마감 (§8 — sweepStaleSessions 정합, 앱 부트 시 호출).
    // done 세트 있으면 마지막 활동 시각으로 finalize 해 이력 보존, 없으면 폐기 → 오늘 날짜 빈 세션으로 교체.
    // 빈(blocks 없는) 세션도 교체 대상이다 — 어제 앱만 열어 생긴 빈 활성 세션을 startSession 이
    // 그대로 재사용해(active 면 새로 안 만듦) 오늘 운동이 어제 날짜로 기록되던 결함.
    func sweepStaleSessionIfNeeded(now: Date = Date()) {
        let today = Self.dayFmt.string(from: now)
        guard session.status == .active, session.date < today else { return }
        // 자정을 넘겨 아직 운동 중이면 그대로 둔다 — 앱을 다시 켰다고 하던 운동을 끊지 않는다.
        guard !GymSessionLogic.isStillWorkingOut(session, now: now.timeIntervalSince1970 * 1000) else { return }
        let hadBlocks = !session.blocks.isEmpty
        confirmEnteredCardio()   // 방치 마감도 입력된 유산소는 보존
        let hasDone = session.blocks.contains { $0.sets.contains(where: \.done) }
        if hasDone {
            let last = GymSessionLogic.lastActivityMillis(session)
            let endTime = last > 0 ? last : Int64(now.timeIntervalSince1970 * 1000)
            var stale = session
            stale.totalCalories = estimatedCalories(endTime: endTime)   // 지금까지로 재면 하루치가 된다
            stale = GymSessionLogic.finalize(GymAssistedLoad.projected(stale, custom: custom), endTime: endTime)
            stale.tags = parts(of: stale)
            LocalStore.upsertSessionHistory(stale)
            history = LocalStore.loadSessions()
        }
        let old = session
        LocalStore.clearSession()
        session = GymSession(id: UUID().uuidString, date: today, status: .active)
        reconcilePRs(Set(old.blocks.map(\.exerciseId)), touched: [old.id])
        selectedBlockIdx = nil
        // 보고 있던 운동이 마감됐으면 홈으로 — 세션 화면에 그대로 두면 이유 없이 빈 화면이 뜬다.
        if hadBlocks, route == .session { route = .home }
    }

    /// 앱이 살아 있는 채로 날짜를 넘겨 돌아왔을 때 — 자동 마감은 앱을 새로 켤 때만 돌아서,
    /// 전날 세션에 오늘 운동이 이어 붙었다.
    public func handleForeground() {
        objectWillChange.send()   // "오늘" 을 다시 읽게 한다 (referenceToday 는 매번 현재 시각)
        guard session.id != "demo" else { return }
        sweepStaleSessionIfNeeded()
    }

    // 검증용(--reset) — 완전 히메틱 초기화: 로그아웃 + 로컬 전체 클리어 + 데모 세션.
    // 이력/로그인 잔존 시 상속·prevBlock 이 컨테이너 상태에 따라 달라져 UI 테스트가 비결정적이 됨
    // (2026-07-10 실측: 무이력=커밋값 상속 70, 이력존재=프리셋 보존 72 — 둘 다 정본 동작).
    // startTime 조정 필수 — demoSession() 고정 epoch(1_746_500_000_000)는 2025-05-06 이라
    // 그대로 쓰면 경과 타이머가 "10324:01:47"(430일) 로 표기됨 (시뮬 프레임 캡처 실측).
    public func resetSession() {
        // 파괴적 초기화(로그아웃 + 로컬 전면 삭제)는 시뮬레이터에서만 허용한다.
        // 실기기에서 --reset 이 들어오면(자동 배포·오조작) 로그인 세션과 실데이터가 날아가
        // 백업 없는 앱에서 영구 소실로 이어진다 (2026-07-14 데이터 소실 사고 재발 차단).
        #if !targetEnvironment(simulator)
        assertionFailure("resetSession()은 실기기에서 금지 — 데이터/로그인 소실 위험")
        return
        #else
        LocalStore.clearSession()
        LocalStore.saveSessions([]); history = []
        LocalStore.savePRs([]); prs = []
        LocalStore.saveWeights([]); weights = []
        LocalStore.saveCustomExercises([]); custom = []
        LocalStore.saveSettings(GymUserSettings()); settings = GymUserSettings()
        LocalStore.updatePendingDeletes { $0 = .init() }
        LocalStore.clearLastAddexPart()   // 추가시트 기본 부위도 초기화 — 안 지우면 UI 테스트가 비히메틱
        Task { await cloud.signOut() }   // sync 간섭 차단 (키체인 세션은 앱 삭제에도 생존)
        var demo = GymAppModel.demoSession()
        demo.startTime = Int64(Date().timeIntervalSince1970 * 1000) - 18 * 60 * 1000
        demo.date = Self.dayFmt.string(from: Date())   // 홈 밸런스 이번 주 집계 포함 (고정 05-06 은 주 밖)
        session = demo
        selectedBlockIdx = nil
        route = .home   // 검증용 리셋은 로그인 게이트를 건너뛰고 홈부터 (UI 테스트 --reset 정합)
        #endif
    }

    // 검증 훅(시뮬 전용) — 데모 세션(완료1·현재1·예정2)을 세션 화면에 띄운다. 레일 정렬을
    // 실 ScrollView 로 눈검증하기 위한 것. gymshot ImageRenderer 는 스크롤 오프셋을 못 잡는다.
    public func loadDemoSessionForVerification() {
        #if targetEnvironment(simulator)
        var demo = GymAppModel.demoSession()
        demo.startTime = Int64(Date().timeIntervalSince1970 * 1000) - 18 * 60 * 1000
        demo.date = Self.dayFmt.string(from: Date())   // resetSession 과 동일 — 이번 주 집계 정합
        session = demo
        selectedBlockIdx = nil
        route = .session
        #endif
    }

    // 검증 훅(시뮬 전용) — 근력 히스토리 카드 검증 (2026-09-17).
    // demo-session 은 history 가 비어 카드가 오늘 한 칸만 차서 규격을 못 본다. 이번 주·지난주
    // 기록을 함께 심어 실제 밀도(실기기 실측 주 2~3회)로 띄운다.
    // 오늘 세트는 전부 미완료로 둔다 — 오늘 원이 링(.todayEmpty)에서 시작해야 첫 커밋의
    // 링→채움 전환(§7)과 "이번 주 1일→2일" 갱신을 한 번의 좌스와이프로 확인할 수 있다.
    public func loadWeekStripDemoForVerification() {
        #if targetEnvironment(simulator)
        let cal = GymAppModel.kst
        let now = Date()
        func iso(_ off: Int) -> String {
            Self.dayFmt.string(from: cal.date(byAdding: .day, value: off, to: now) ?? now)
        }
        func lift(_ off: Int, _ sets: [(Double, Int)]) -> GymSession {
            var s = GymSession(id: "wk\(off)", date: iso(off),
                               startTime: Int64(now.timeIntervalSince1970 * 1000) + Int64(off) * 86_400_000,
                               blocks: [GymBlock(exerciseId: "lat_pulldown",
                                                 sets: sets.map { GymSet(weight: $0.0, reps: $0.1, done: true) })],
                               tags: ["back"], status: .completed)
            s.totalVolume = sets.reduce(0.0) { $0 + $1.0 * Double($1.1) }
            return s
        }
        let weekday = (cal.component(.weekday, from: now) + 5) % 7   // 월=0 (GymHomeLogic.mondayIndex 와 같은 식)
        history = [lift(-weekday, [(45, 12), (45, 11), (45, 10), (45, 9), (45, 10)]),   // 이번 주 월
                   lift(-weekday - 3, [(45, 10), (45, 10)]),                            // 지난주 금
                   lift(-weekday - 6, [(45, 11), (45, 11), (45, 11)])]                  // 지난주 화
        prs = [GymPR(exerciseId: "lat_pulldown", weight: 50, reps: 8, e1rm: 63.3, date: iso(-14))]
        session = GymSession(id: "wk-today", date: Self.dayFmt.string(from: now),
                             startTime: Int64(now.timeIntervalSince1970 * 1000) - 22 * 60 * 1000,
                             blocks: [GymBlock(exerciseId: "lat_pulldown", sets: [
                                 GymSet(weight: 45, reps: 11, preset: true),
                                 GymSet(weight: 45, reps: 10, preset: true),
                                 GymSet(weight: 45, reps: 10, preset: true),
                                 GymSet(weight: 45, reps: 9, preset: true),
                                 GymSet(weight: 40, reps: 12, preset: true)])],
                             tags: ["back"], status: .active)
        selectedBlockIdx = nil
        route = .session
        #endif
    }

    // 검증 훅(시뮬 전용) — 유산소 카드를 실앱에서 눈으로 보기 위한 트레드밀 세션 (2026-09-17).
    // demoSession 은 근력 4종목뿐이라 유산소 화면이 뜨지 않는다. 거리 우선 전환을 실앱 화면으로
    // 확인하려고 둔다 (gymshot 은 ImageRenderer 라 실앱과 레이아웃이 다를 수 있다).
    public func loadAssistedDemoForVerification() {
        #if targetEnvironment(simulator)
        referenceToday = Self.dayFmt.date(from: "2026-10-24")!
        custom = [GymCustomExercise(id: "cust-assisted", name: "어시스티드 친", part: "back",
                                    defaultSets: 1, defaultReps: 10, defaultWeight: 40)]
        weights = []
        history = [GymSession(id: "assisted-prev", date: "2026-10-23", blocks: [
            GymBlock(exerciseId: "cust-assisted", sets: [GymSet(weight: 40, reps: 10, done: true, pr: true)])
        ], totalVolume: 400, status: .completed)]
        prs = [GymPR(exerciseId: "cust-assisted", weight: 40, reps: 10, e1rm: 53.3, date: "2026-10-23")]
        LocalStore.saveCustomExercises(custom); LocalStore.saveSessions(history); LocalStore.saveWeights([])
        session = GymSession(id: "assisted-demo", date: "2026-10-24", startTime: nowMillis(), blocks: [
            GymBlock(exerciseId: "cust-assisted", sets: [GymSet(weight: 40, reps: 10, preset: true)])
        ], tags: ["back"])
        selectedBlockIdx = 0
        route = .session
        #endif
    }

    /// timerSec 를 주면 입력 없이 타이머가 그만큼 돌고 있는 상태로 띄운다 (1분·1시간 뒤 화면을 기다리지 않고 본다).
    public func loadCardioDemoForVerification(timerSec: Double? = nil) {
        #if targetEnvironment(simulator)
        let cal = GymAppModel.kst
        let now = Date()
        func iso(_ off: Int) -> String {
            Self.dayFmt.string(from: cal.date(byAdding: .day, value: off, to: now) ?? now)
        }
        func run(_ off: Int, _ min: Double, _ km: Double, _ kcal: Double) -> GymSession {
            GymSession(id: "cd\(off)", date: iso(off),
                       startTime: Int64(now.timeIntervalSince1970 * 1000) + Int64(off) * 86_400_000,
                       blocks: [GymBlock(exerciseId: "treadmill", sets: [
                           GymSet(done: true, duration: min * 60, distance: km, calories: kcal)])],
                       tags: ["cardio"], status: .completed)
        }
        let weekday = (cal.component(.weekday, from: now) + 5) % 7   // 월=0
        history = [run(-weekday, 15, 1.5, 73), run(-weekday - 2, 20, 2.0, 96),
                   run(-weekday - 5, 15, 1.4, 71)]
        session = GymSession(id: "cardio-demo-live", date: Self.dayFmt.string(from: now),
                             startTime: Int64(now.timeIntervalSince1970 * 1000) - 18 * 60 * 1000,
                             blocks: [GymBlock(exerciseId: "treadmill",
                                               sets: [timerSec.map { sec in
                                                   GymSet(preset: true, timer: GymCardioTimer(
                                                    startedAt: now.timeIntervalSince1970 * 1000 - sec * 1000))
                                               } ?? GymSet(duration: 1080, distance: 1.8)])],
                             tags: ["cardio"], status: .active)
        selectedBlockIdx = nil
        route = .session
        #endif
    }

    // 검증 훅(시뮬 전용) — 체중 입력 기록 스크롤 (2026-09-18). 한 화면에 안 들어가는 분량이라야
    // "10건에서 끊김" 회귀를 잡는다. `--reset` 이 체중까지 비우므로 테스트가 직접 심어야 한다.
    public func loadWeightsDemoForVerification() {
        #if targetEnvironment(simulator)
        let cal = GymAppModel.kst
        let now = referenceToday
        // 값은 실제 체중처럼 완만해야 추이 차트 모양까지 눈으로 볼 수 있다 — 톱니면 차트가 못 읽힌다.
        // 오래된 쪽(i 큼)이 무겁고, 하루 ±0.2 안쪽으로 흔들리며 내려온다.
        let xs: [GymWeight] = (1...40).compactMap { i in
            cal.date(byAdding: .day, value: -i, to: now).map {
                let trend = 73.0 + Double(i) * 0.05
                let wobble = [0.0, 0.2, -0.1, 0.1, -0.2][i % 5]
                return GymWeight(date: Self.dayFmt.string(from: $0),
                                 kg: ((trend + wobble) * 10).rounded() / 10, height: 176)
            }
        }
        LocalStore.saveWeights(xs)
        weights = xs
        #endif
    }

    // 검증 훅(시뮬 전용) — 빈 활성 세션으로 세션 화면 시작 (§6-1 인라인 운동추가 시트 검증용).
    public func loadEmptySessionForVerification() {
        #if targetEnvironment(simulator)
        session = GymSession(id: UUID().uuidString, date: Self.dayFmt.string(from: Date()), status: .active)
        selectedBlockIdx = nil
        route = .session
        #endif
    }

    public static func statsTab(_ s: String) -> StatsScreenView.Tab? { StatsScreenView.Tab(rawValue: s) }
    public static func adminTab(_ s: String) -> AdminScreenView.Tab? { AdminScreenView.Tab(rawValue: s) }

    // 운동 시작 (§6-1) — 활성 세션 없으면 빈 세션 생성 (첫 종목 선택 순간이 startTime).
    public func startSession() {
        if session.status != .active {
            LocalStore.clearSession()
            session = GymSession(id: UUID().uuidString, date: Self.dayFmt.string(from: Date()), status: .active)
            selectedBlockIdx = nil
        }
        route = .session
    }
    public func goHome() { route = .home }
    public func openStats() { route = .stats }
    public func openAdmin(tab: AdminScreenView.Tab = .ex) {
        adminInitialTab = tab
        route = .admin
    }

    // MARK: - 세션 상태머신 (session.js 이식)

    // 명시적 블록 커서 (푸터 pill 탭 = 이동, §6-8). nil 이면 첫 미완료 블록.
    @Published public var selectedBlockIdx: Int? = nil

    // 히어로 표시용 — 전부 완료여도 read-only 카드 유지 (탭한 블록 → 첫 미완료 → 마지막).
    public var currentBlockIdx: Int {
        GymSessionLogic.heroBlockIdx(session: session, selected: selectedBlockIdx) ?? 0
    }
    // 레일·액션시트용 — 전부 완료면 nil (완료된 종목이 current 흰 카드로 남지 않게).
    public var activeBlockIdx: Int? {
        GymSessionLogic.activeBlockIdx(session: session, selected: selectedBlockIdx)
    }
    public var currentBlock: GymBlock? {
        session.blocks.indices.contains(currentBlockIdx)
            ? GymAssistedLoad.projected(session.blocks[currentBlockIdx], custom: custom, previewBodyWeightKg: assistedBodyWeightKg) : nil
    }
    // 커서 — 첫 미완료 세트, 전부 done 이면 -1 (session.js cur 정합).
    public var currentSetCursor: Int {
        currentBlock.map { $0.sets.firstIndex { !$0.done } ?? -1 } ?? -1
    }
    // 값을 읽고 쓰는 세트 — 전부 완료면 마지막 세트다. 화면이 마지막 세트를 보여 주므로 같은 세트를 고쳐야 한다
    // (0 으로 두면 3세트를 보며 누른 ± 가 1세트를 바꿨다).
    public var currentSetIdx: Int {
        currentSetCursor >= 0 ? currentSetCursor : max(0, (currentBlock?.sets.count ?? 1) - 1)
    }
    public var currentSet: GymSet? {
        guard let b = currentBlock, currentSetCursor >= 0 else { return nil }
        return b.sets[currentSetCursor]
    }
    // 현재 카드 종류 (weight/bodyweight/cardio — §6-3·§6-4 분기).
    public var currentCardKind: GymCardKind {
        GymCardKind.from(equipment: GymExercises.def(currentExerciseId, custom: custom)?.equipment ?? "barbell")
    }
    // 현재 블록 잠금 (명시적 완료 read-only, §6-9).
    public var currentBlockLocked: Bool { currentBlock.map { GymSessionLogic.isBlockLocked($0) } ?? false }

    // 푸터 pill 탭 = 해당 블록으로 이동 (완료 아님, §6-8).
    // 표시 종목이 실제 바뀔 때만 더블 햅틱 — 출발(medium)·안착(light, 레일 이동 완료 시점).
    // 드래그&드롭의 집기/놓기 패턴 — "이동했고 안착했다"의 촉각 서사 (사용자 2026-07-24).
    public func selectBlock(_ bi: Int) {
        guard session.blocks.indices.contains(bi) else { return }
        let changed = bi != currentBlockIdx
        selectedBlockIdx = bi
        if changed { scheduleSwitchHaptics() }
    }
    // 예약된 안착 틱 (플랫폼 무관 — 햅틱 자체는 UIKit 분기가 담당)
    private var landingWork: DispatchWorkItem?
    /// 출발 틱 + 예약 안착 틱. 이전 예약은 취소한다 — 연타 시 실제로 안착하지 않은 전환의 진동이
    /// 중첩 발화하고, 전환 직후 홈으로 나가면 유령 진동이 남았다 (감사 확정 #7·#10).
    private func scheduleSwitchHaptics() {
        selectionTick()
        landingWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.landingTick() }
        landingWork = work
        // 착지 스쿼시(두 박자: dwell + 이동 후)와 동조
        DispatchQueue.main.asyncAfter(deadline: .now() + RailLanding.travel + 0.02, execute: work)
    }
    /// 세션 화면을 벗어날 때 예약된 안착 진동을 버린다 (다른 화면에서 울리는 유령 진동 차단).
    public func cancelPendingSwitchHaptics() {
        landingWork?.cancel()
        landingWork = nil
    }
    // 운동 추가 (§6-2) — 프리셋 ① 직전 세션 카피 → ③ 기본값. 첫 종목 = startTime.
    /// 운동 추가 시트가 처음 열 부위 — 마지막으로 종목을 고른 부위를 기억한다. 없으면 등(back).
    /// 로컬 전용 선호값(LocalStore)이라 클라우드 동기화 대상이 아니다. (사용자 2026-07-19)
    public var lastAddexPart: String {
        get { LocalStore.loadLastAddexPart() ?? "back" }
        set { LocalStore.saveLastAddexPart(newValue) }
    }

    public func addExercise(_ exId: String) {
        let part = GymExercises.resolvePart(exId, custom: custom)
        if !part.isEmpty { lastAddexPart = part }   // 다음 열 때 이 부위로 시작
        let sets: [GymSet]
        if let prev = prevBlock(forExercise: exId)?.sets, !prev.isEmpty {
            sets = GymSessionLogic.presetSets(fromPrev: prev)
        } else {
            sets = GymSessionLogic.buildPresetSets(GymExercises.def(exId, custom: custom))
        }
        let r = GymSessionLogic.addExercise(to: session, exerciseId: exId, part: part,
                                            presetSets: sets, now: nowMillis())
        guard r.added else { return }
        let wasEmpty = session.blocks.isEmpty
        session = r.session
        // 첫 종목 = 이 세션의 날. 전날 만들어 둔 빈 세션을 이어 쓰면 오늘 운동이 어제로 남았다.
        if wasEmpty { session.date = Self.dayFmt.string(from: clock()) }
        touchSession()
        // 끝낸 종목을 보고 있었으면 아직 안 한 종목으로 넘어간다.
        if let sel = selectedBlockIdx, session.blocks.indices.contains(sel),
           GymSessionLogic.isBlockDone(session.blocks[sel]) { selectedBlockIdx = nil }
        impact(.light)
    }
    /// 첫 화면에서 고른 종목을 고른 순서대로 넣고 시작한다 (시작 시각 = 이 순간).
    public func startWorkout(with exIds: [String]) {
        exIds.forEach(addExercise)
    }
    /// 이미 한 기록이 있는 종목인가 — 추가 시트에서 눌러 끄지 못하게 한다 (지우기는 레일 꾹누르기의 2단계 확인으로만).
    public func hasRecord(_ exId: String) -> Bool {
        guard let b = session.blocks.first(where: { $0.type == "single" && $0.exerciseId == exId }) else { return false }
        let now = Double(nowMillis())
        return GymSessionLogic.isBlockLocked(b) || b.sets.contains {
            $0.done || GymSessionLogic.cardioEntered($0)
                || ($0.timer?.elapsedSec(now: now) ?? 0) >= GymSessionLogic.cardioTimerMinSec
        }
    }
    /// 지금 종료하면 남을 기록이 있는가.
    public var hasSavableRecord: Bool {
        session.blocks.contains { $0.sets.contains { $0.done || GymSessionLogic.cardioEntered($0) } }
    }
    func pickHaptic() { impact(.light) }
    /// 추가 시트의 토글 (§6-2).
    public func toggleExercise(_ exId: String) {
        guard hasExercise(exId) else { addExercise(exId); return }
        if hasRecord(exId) { impact(.light) } else { removeExercise(exId) }
    }
    /// 세트를 만졌다 — 종료를 잊었을 때의 끝 시각이 된다.
    private func touchSession() { session.activityAt = nowMillis() }

    // MARK: - 최고기록 다시 계산 (§6-11 "세트 삭제/수정 시 자동 재계산")

    private func storePR(_ p: GymPR) {
        var p = p
        // 서버에 더 큰 옛 값이 남아 있을 수 있는 종목이면(낮춰 고쳤거나 지우는 중) 그 표시를 이어받는다.
        let deleting = LocalStore.loadPendingDeletes().prs.contains(p.id)
        if deleting || prs.first(where: { $0.id == p.id })?.pending == true { p.pending = true }
        if deleting { LocalStore.updatePendingDeletes { $0.prs.removeAll { $0 == p.id } } }
        LocalStore.upsertPR(p)
        prs = LocalStore.loadPRs()
    }
    /// touched 세션에서 세운 기록인데 근거 세트가 사라졌으면 남은 기록에서 다시 뽑는다.
    /// 근거가 이력에 없는 옛 기록(다른 세션)은 건드리지 않는다.
    private func reconcilePRs(_ exIds: Set<String>, touched: Set<String>, excluding: UUID? = nil) {
        var sources = history.filter { $0.status == .completed && $0.id != session.id }
        if session.status == .active || history.contains(where: { $0.id == session.id }) { sources.append(session) }
        for exId in exIds {
            guard let cur = GymPRLogic.findBestE1RM(prs, exerciseId: exId),
                  let sid = cur.sessionId, touched.contains(sid),
                  !GymPRLogic.isSupported(cur, by: sources) else { continue }
            var from = sources
            if let excluding {
                for si in from.indices { for bi in from[si].blocks.indices {
                    from[si].blocks[bi].sets.removeAll { $0.id == excluding }
                } }
            }
            if var best = GymPRLogic.bestPR(exerciseId: exId, in: from, custom: custom) {
                best.pending = true
                storePR(best)
            } else {
                LocalStore.deletePR(id: cur.id)
                LocalStore.updatePendingDeletes { if !$0.prs.contains(cur.id) { $0.prs.append(cur.id) } }
                prs = LocalStore.loadPRs()
            }
        }
    }
    /// 이미 완료한 세트를 고쳤을 때 — 기록이 낮아졌으면 다시 뽑고, 높아졌으면 새 기록으로 올린다.
    private func refreshPR(block bi: Int, set si: Int) {
        let exId = session.blocks[bi].exerciseId
        guard session.blocks[bi].sets[si].done, isWeightExercise(exId) else { return }
        reconcilePRs([exId], touched: [session.id])
        let s = session.blocks[bi].sets[si]
        if GymSessionLogic.isPRCandidate(s), let w = s.weight, let reps = s.reps,
           GymPRLogic.evaluateSetPR(weight: w, reps: reps, prs: prs, exerciseId: exId).isPR {
            storePR(GymPRLogic.buildPR(exerciseId: exId, weight: w, reps: reps, date: session.date, sessionId: session.id))
        }
        let best = GymPRLogic.findBestE1RM(prs, exerciseId: exId)
        session.blocks[bi].sets[si].pr = best?.sessionId == session.id && best?.weight == s.weight && best?.reps == s.reps
    }
    private func isWeightExercise(_ exId: String) -> Bool {
        GymCardKind.from(equipment: GymExercises.def(exId, custom: custom)?.equipment ?? "barbell") == .weight
    }

    // 운동 제거 (§6-2 토글 OFF·§6-9 삭제).
    public func removeExercise(_ exId: String) {
        // 삭제 전 인덱스 — 커서가 정수라 앞의 블록이 빠지면 그대로 두면 옆 종목을 가리킨다
        // (감사 확정 #6·#13: 벤치 지웠는데 운동 중이던 스쿼트가 데드리프트로 조용히 바뀜).
        let removedIdx = session.blocks.firstIndex { $0.type == "single" && $0.exerciseId == exId }
        let r = GymSessionLogic.removeExercise(from: session, exerciseId: exId) {
            GymExercises.resolvePart($0, custom: custom)
        }
        guard r.removed else { return }
        session = r.session
        if session.blocks.isEmpty { session.startTime = nil; session.activityAt = nil }   // 종목 없음 = 시작 전 (§6-1)
        reconcilePRs([exId], touched: [session.id])
        if let sel = selectedBlockIdx, let gone = removedIdx {
            if gone == sel { selectedBlockIdx = nil }            // 보던 블록이 사라짐 → 기본 규칙으로
            else if gone < sel { selectedBlockIdx = sel - 1 }    // 앞이 빠짐 → 같은 종목을 계속 가리키게
        }
        if let sel = selectedBlockIdx, !session.blocks.indices.contains(sel) { selectedBlockIdx = nil }
    }
    // 세션 내 종목 포함 여부 (운동추가 시트 토글 상태).
    public func hasExercise(_ exId: String) -> Bool {
        session.blocks.contains { $0.type == "single" && $0.exerciseId == exId }
    }
    // 운동 선택 목록 (§6-2) — 숨김·삭제 제외 (순서는 exercisesForPart 가 반영).
    public func selectableExercises(part: String) -> [GymExerciseDef] {
        exercisesForPart(part).filter { !isHidden($0.id) }
    }
    // 세트 삭제 (§6-9 세트 행 꾹누르기).
    public func removeSet(blockIdx: Int, setIdx: Int) {
        guard session.blocks.indices.contains(blockIdx),
              session.blocks[blockIdx].sets.indices.contains(setIdx),
              !GymSessionLogic.isBlockLocked(session.blocks[blockIdx]) else { return }
        let exId = session.blocks[blockIdx].exerciseId
        // 마지막 남은 세트를 지우면 종목째 뺀다 — 세트 0개로 두면 완료로 표시되고 아무 입력도 안 먹었다.
        guard session.blocks[blockIdx].sets.count > 1 else { removeExercise(exId); return }
        session.blocks[blockIdx].sets.remove(at: setIdx)
        reconcilePRs([exId], touched: [session.id])
    }
    /// 완료한 종목 다시 열기 (§6-9 완료 칩 꾹누르기 → 수정).
    public func reopenBlock(at bi: Int) {
        guard session.blocks.indices.contains(bi) else { return }
        session.blocks[bi].finishedAt = nil
        touchSession()
        selectBlock(bi)
    }
    // 세션 삭제 (§6-9 종료 꾹누르기 → 삭제) — 빈 활성 세션으로 교체 + 홈.
    public func discardSession() {
        let old = session
        LocalStore.clearSession()
        session = GymSession(id: UUID().uuidString, date: Self.dayFmt.string(from: Date()), status: .active)
        selectedBlockIdx = nil
        route = .home
        guard !old.blocks.isEmpty else { return }
        // 진행 중에 이미 올라간 사본이 있으면 서버에서도 지운다.
        LocalStore.updatePendingDeletes { $0.sessions.append(old.id) }
        reconcilePRs(Set(old.blocks.map(\.exerciseId)), touched: [old.id])
        syncAfterChange()
    }
    // 블록 명시적 완료 (§6-9 꾹누르기 "완료") — 빈 세트 폐기 + finishedAt + 첫 미완료로 이동.
    public func finishBlock(at bi: Int) {
        guard session.blocks.indices.contains(bi) else { return }
        let isCardio = GymExercises.def(session.blocks[bi].exerciseId, custom: custom)?.isCardio ?? false
        session.blocks[bi] = GymSessionLogic.finishBlock(session.blocks[bi], now: Double(nowMillis()),
                                                         isCardio: isCardio)
        touchSession()
        selectedBlockIdx = GymSessionLogic.firstUnfinishedBlockIdx(session)
        impact(.heavy)
    }

    // 세션 볼륨 = 전 블록 완료/계획 세트 볼륨 합.
    public var sessionDoneVolume: Double { blockVols { $0.done } }
    public var sessionTotalVolume: Double { blockVols { _ in true } }
    public var sessionPct: Int {
        // 우상단 세션 볼륨 = 오늘 done / 직전 세션 총볼륨 (spec §6-7). 직전 없으면 오늘 계획 대비.
        let denom = (prevSession?.totalVolume ?? 0) > 0 ? prevSession!.totalVolume : sessionTotalVolume
        return denom > 0 ? Int((sessionDoneVolume / denom * 100).rounded()) : 0
    }
    private func blockVols(_ pred: (GymSet) -> Bool) -> Double {
        var total = 0.0
        for b in session.blocks {
            let projected = GymAssistedLoad.projected(b, custom: custom)
            for s in projected.sets where pred(s) { total += s.externalVolume }
        }
        return total
    }

    // 세트 완료 (좌 스와이프, §6-3-1) — 커밋/자동 세트 추가/상속은 GymSessionLogic.completeSet.
    // PR 판정은 유의미 중량 세트만 (isPRCandidate — 0·맨몸 오발화 방지), spec §6-11.
    // 햅틱: 커밋 heavy · PR heavy 더블펄스(PWA vibrate [12,28,12] 정합) — 사용자 강화 요청 2026-07-10.
    public func completeCurrentSet() {
        let bi = currentBlockIdx
        guard session.blocks.indices.contains(bi),
              !GymSessionLogic.isBlockLocked(session.blocks[bi]) else { return }
        let exId = session.blocks[bi].exerciseId
        let r = GymSessionLogic.completeSet(sets: session.blocks[bi].sets, cur: currentSetCursor,
                                            prevSessionSets: prevBlock(forExercise: exId)?.sets)
        session.blocks[bi].sets = r.sets
        guard let ci = r.committed else { impact(.light); return }
        touchSession()
        captureAssistedSet(block: bi, set: ci, isNewCommit: true)
        // 되돌려서 고친 뒤 다시 완료한 세트일 수 있다 — 고치기 전 값으로 남은 기록부터 걷어 낸다.
        if !isSamePR(session.blocks[bi].sets[ci], exId: exId) {
            session.blocks[bi].sets[ci].pr = false
            reconcilePRs([exId], touched: [session.id], excluding: session.blocks[bi].sets[ci].id)
        }
        let committed = session.blocks[bi].sets[ci]
        if isWeightExercise(exId), GymSessionLogic.isPRCandidate(committed) {
            let w = committed.weight ?? 0, reps = committed.reps ?? 0
            let res = GymPRLogic.evaluateSetPR(weight: w, reps: reps, prs: prs, exerciseId: exId)
            if res.isPR {
                session.blocks[bi].sets[ci].pr = true
                storePR(GymPRLogic.buildPR(exerciseId: exId, weight: w, reps: reps,
                                           date: session.date, sessionId: session.id))
                prMoment += 1
                impactPRDouble()
                return
            }
        }
        impact(.heavy)
    }
    /// 이 세트가 지금 저장된 최고기록 그 자체인가.
    private func isSamePR(_ s: GymSet, exId: String) -> Bool {
        guard let p = GymPRLogic.findBestE1RM(prs, exerciseId: exId) else { return false }
        return p.sessionId == session.id && p.weight == s.weight && p.reps == s.reps
    }
    /// 타이머가 돌 세트 — 지금 카드가 유산소이고 저장·완료 전일 때만. 바뀌면 세션 화면이 syncCardioTimer 를 부른다.
    public var cardioTimerTarget: UUID? {
        guard currentCardKind == .cardio, !currentBlockLocked else { return nil }
        return currentSet?.id
    }
    /// 화면에 나온 카드에 타이머를 맞춘다 — 유산소면 시작하거나 이어 재고, 아니면 재던 것을 멈춘다.
    public func syncCardioTimer() {
        guard session.status == .active,
              let next = GymSessionLogic.focusCardioTimer(session, on: cardioTimerTarget,
                                                          now: Double(nowMillis())) else { return }
        session = next
    }
    func restoreRunningCardioSelection() {
        if let bi = GymSessionLogic.runningCardioBlockIdx(session) { selectedBlockIdx = bi }
    }

    // 유산소 저장 (좌 스와이프) — 화면에 보이는 시간(입력 > 1분 넘은 타이머 > 직전 기록)을 확정한다.
    @discardableResult
    public func commitCardio() -> Bool {
        let bi = currentBlockIdx, si = currentSetIdx
        guard session.blocks.indices.contains(bi), session.blocks[bi].sets.indices.contains(si),
              !GymSessionLogic.isBlockLocked(session.blocks[bi]) else { return false }
        let ref = GymSessionLogic.recentCardioRuns(history: history, exerciseId: session.blocks[bi].exerciseId,
                                                   limit: 1).last?.durationSec
        guard let saved = GymSessionLogic.commitCardio(session.blocks[bi].sets[si], refDurationSec: ref,
                                                       now: Double(nowMillis())) else {
            impact(.light)
            return false
        }
        session.blocks[bi].sets[si] = saved
        touchSession()
        impact(.heavy)
        return true
    }
    // 이전 세트로 되돌리기 (우 스와이프 — 마지막 완료 세트를 미완료로, spec §6-3-1).
    public func revertToPreviousSet() {
        let bi = currentBlockIdx
        guard session.blocks.indices.contains(bi),
              !GymSessionLogic.isBlockLocked(session.blocks[bi]) else { return }
        let sets = session.blocks[bi].sets
        guard let lastDone = sets.lastIndex(where: { $0.done }) else { return }
        if GymAssistedLoad.isAssisted(session.blocks[bi], custom: custom) {
            // Undo edits an existing record: preserve its unknown bodyweight provenance.
            session.blocks[bi].sets[lastDone] = GymAssistedLoad.snapshot(session.blocks[bi].sets[lastDone], bodyWeightKg: nil)
        }
        if GymExercises.def(session.blocks[bi].exerciseId, custom: custom)?.isCardio == true {
            session.blocks[bi].sets[lastDone] = GymSessionLogic.revertCardio(session.blocks[bi].sets[lastDone],
                                                                             now: Double(nowMillis()))
        } else {
            session.blocks[bi].sets[lastDone].done = false   // pr 플래그는 유지 (handleRightSwipe 정합)
        }
        touchSession()
        impact(.medium)
    }

    // 현재 세트 중량 증감 — 장비별 증분 (spec §6-3). dir = ±1. 맨몸·유산소는 미동작.
    public func adjustWeight(_ dir: Int) {
        guard let def = GymExercises.def(currentExerciseId, custom: custom),
              def.weightIncrement > 0, !currentBlockLocked else { return }
        let bi = currentBlockIdx, si = currentSetIdx
        guard session.blocks.indices.contains(bi), session.blocks[bi].sets.indices.contains(si) else { return }
        let cur = session.blocks[bi].sets[si].weight ?? 0
        let next = def.steppedWeight(from: cur, direction: dir)
        if def.weightSteps != nil && next == cur { return }
        session.blocks[bi].sets[si].weight = next
        captureAssistedSet(block: bi, set: si)
        session.blocks[bi].sets[si].preset = false   // 사용자 입력 → placeholder 해제 (§6-3-3)
        touchSession()
        refreshPR(block: bi, set: si)
        impact(.light)
    }
    // 현재 세트 횟수 증감 (±1).
    public func adjustReps(_ dir: Int) {
        guard !currentBlockLocked else { return }
        let bi = currentBlockIdx, si = currentSetIdx
        guard session.blocks.indices.contains(bi), session.blocks[bi].sets.indices.contains(si) else { return }
        let cur = session.blocks[bi].sets[si].reps ?? 0
        session.blocks[bi].sets[si].reps = max(0, cur + dir)
        captureAssistedSet(block: bi, set: si)
        session.blocks[bi].sets[si].preset = false
        touchSession()
        refreshPR(block: bi, set: si)
        impact(.light)
    }

    // 키패드 값 적용 (§6-3-2) — duration 은 분 입력 → 초 저장 (§6-4).
    // 유산소 입력은 applyCardio를 경유한다. 저장 스와이프나 세션 종료에서 done이 확정된다.
    public enum KeypadField: String { case weight, reps, duration, distance, speed, incline, calories }
    public func applyKeypad(_ field: KeypadField, value: Double, setIdx: Int? = nil) {
        let bi = currentBlockIdx
        guard session.blocks.indices.contains(bi),
              !GymSessionLogic.isBlockLocked(session.blocks[bi]) else { return }
        let si = setIdx ?? currentSetIdx
        guard session.blocks[bi].sets.indices.contains(si) else { return }
        touchSession()
        switch field {
        case .weight:
            // 맨몸 운동에는 중량 칸이 없다 — 들어가면 보이지 않는 볼륨·최고기록이 된다.
            guard isWeightExercise(session.blocks[bi].exerciseId) else { return }
            session.blocks[bi].sets[si].weight = max(0, (value * 10).rounded() / 10)
        case .reps:     session.blocks[bi].sets[si].reps = max(0, Int(value))
        case .duration, .distance, .speed, .incline, .calories:
            let cf = GymSessionLogic.GymCardioField(rawValue: field.rawValue)!
            session.blocks[bi].sets[si] = GymSessionLogic.applyCardio(session.blocks[bi].sets[si],
                                                                      field: cf, value: value)
            // 저장한 값을 0 으로 지웠으면 저장도 푼다 — 0분짜리 완료 기록이 이력에 남았다.
            if session.blocks[bi].sets[si].done, !GymSessionLogic.cardioEntered(session.blocks[bi].sets[si]) {
                session.blocks[bi].sets[si].done = false
            }
            impact(.light)
            return
        }
        captureAssistedSet(block: bi, set: si)
        session.blocks[bi].sets[si].preset = false
        refreshPR(block: bi, set: si)
        impact(.light)
    }

    // MARK: - 세션 파생값 (요약·칼로리)

    private func parts(of s: GymSession) -> [String] {
        var seen: [String] = []
        for b in s.blocks {
            let p = GymExercises.resolvePart(b.exerciseId, custom: custom)
            if !p.isEmpty && !seen.contains(p) { seen.append(p) }
        }
        return seen
    }
    public func elapsedMinutes(endTime: Int64? = nil) -> Int {
        guard let st = session.startTime, st > 0 else { return 0 }
        let end = endTime ?? session.endTime ?? nowMillis()
        return max(0, Int((end - st) / 60000))
    }
    // 칼로리 = Σ(MET × 체중 × 시간(시) × 1.05), 종목별 시간 균등 배분 (spec §7-3).
    // 배분 로직은 GymSessionLogic.estimateCalories (유산소 실시간·done 세트 비례 — 2026-08-02 정확화).
    public func estimatedCalories(endTime: Int64? = nil) -> Int {
        let bodyKg = weights.first?.kg ?? 70
        let entries = session.blocks.map { b -> GymSessionLogic.GymCalorieEntry in
            let def = GymExercises.def(b.exerciseId, custom: custom)
            let isCardio = def?.isCardio ?? false
            // 손 댄 세트만 집계 — 전 세트 합산은 상속 프리셋의 시간까지 이중 계상 (설계 §1·§3)
            let touched = isCardio ? b.sets.filter { GymSessionLogic.cardioEntered($0) } : []
            let cardioSec = touched.reduce(0.0) { $0 + ($1.duration ?? 0) }
            let kcals = touched.compactMap(\.calories)
            return .init(met: def?.met ?? 4.0,
                         doneSets: isCardio ? 0 : b.sets.filter(\.done).count,
                         cardioSeconds: cardioSec,
                         enteredKcal: kcals.isEmpty ? nil : kcals.reduce(0, +))
        }
        return GymSessionLogic.estimateCalories(entries: entries, bodyKg: bodyKg,
                                                elapsedMin: elapsedMinutes(endTime: endTime))
    }

    var clock: () -> Date = { Date() }   // 테스트만 바꾼다
    private func nowMillis() -> Int64 { Int64(clock().timeIntervalSince1970 * 1000) }

    #if canImport(UIKit)
    // 세트 완료 진동은 제너레이터를 재사용하고 스와이프 시작에 prepare() 로 예열한다.
    // 매번 새로 만들어 바로 impactOccurred 하면 Taptic Engine 이 예열 전이라 첫 진동이
    // 지연되거나 아예 누락될 수 있다 (Apple 권장: 발생 직전 prepare). 2026-07-19 점검.
    private let commitGen = UIImpactFeedbackGenerator(style: .heavy)

    /// 히어로 스와이프 engage 시점에 호출 — 커밋 진동 예열.
    public func prepareCommitHaptic() { commitGen.prepare() }

    private func impact(_ style: UIImpactFeedbackGenerator.FeedbackStyle) {
        guard style == .heavy else {
            UIImpactFeedbackGenerator(style: style).impactOccurred(intensity: 1.0)
            return
        }
        commitGen.impactOccurred(intensity: 1.0)
        commitGen.prepare()   // 연속 세트 대비 재예열
    }
    // PR 더블 펄스 — PWA navigator.vibrate([12,28,12]) 정합 (두 번 진동, 사용자 강화 요청).
    private func impactPRDouble() {
        let g = commitGen
        g.impactOccurred(intensity: 1.0)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
            g.impactOccurred(intensity: 1.0)
            g.prepare()
        }
    }
    // 종목 전환 진동 — 세트완료(heavy)와 구별되는 medium 단발. selection 틱은 최약체라
    // 체육관 환경에서 인지 불가 + 예열 전 첫 발화 누락(위 commitGen 교훈과 동일 함정)으로
    // "피드백이 전혀 없다"는 실기기 보고(2026-07-24)의 원인이었다. 생성 시 예열해 첫 탭부터 보장.
    private let switchGen: UIImpactFeedbackGenerator = {
        let g = UIImpactFeedbackGenerator(style: .medium)
        g.prepare()
        return g
    }()
    private func selectionTick() {
        switchGen.impactOccurred(intensity: 1.0)
        switchGen.prepare()   // 로테이션 연속 전환 대비 재예열
    }
    // 안착 틱 — 출발 틱보다 약하게 (같은 제너레이터, 강도만 낮춰 예열 상태 재활용).
    private func landingTick() {
        switchGen.impactOccurred(intensity: 0.55)
        switchGen.prepare()
    }
    #else
    private enum Dummy { case light, medium, heavy }
    private func impact(_ style: Dummy) {}
    private func impactPRDouble() {}
    private func selectionTick() {}
    private func landingTick() {}
    public func prepareCommitHaptic() {}
    #endif

    // MARK: - 시드 (실 데이터 배선 전 데모 — 실 snake_case ID)

    // 진행 중 세션 (오늘, 가슴). session.js 시연값 정합.
    static func demoSession() -> GymSession {
        GymSession(id: "demo", date: "2026-05-06", startTime: 1_746_500_000_000, blocks: [
            GymBlock(exerciseId: "incline_bench", sets: [
                GymSet(weight: 50, reps: 10, done: true), GymSet(weight: 50, reps: 10, done: true),
                GymSet(weight: 50, reps: 8, done: true)], finishedAt: 1),
            GymBlock(exerciseId: "bench_press", sets: [
                GymSet(weight: 60, reps: 10, done: true), GymSet(weight: 65, reps: 10, done: true),
                GymSet(weight: 70, reps: 8, preset: true), GymSet(weight: 72, reps: 8, preset: true),
                GymSet(weight: 75, reps: 6, preset: true)]),
            GymBlock(exerciseId: "dumbbell_fly", sets: [
                GymSet(weight: 20, reps: 10, preset: true), GymSet(weight: 20, reps: 10, preset: true)]),
            GymBlock(exerciseId: "cable_crossover", sets: [
                GymSet(weight: 20, reps: 12, preset: true), GymSet(weight: 20, reps: 12, preset: true)]),
        ], tags: ["chest"], status: .active)
    }

    // 완료 세션 이력 (홈 캘린더·통계·직전기록·프리셋 구동). 총볼륨은 done 세트 합산.
    static func seedHistory() -> [GymSession] {
        func mk(_ id: String, _ date: String, _ start: Int64, _ dur: Int, _ tags: [String],
                _ blocks: [GymBlock]) -> GymSession {
            let vol = blocks.reduce(0.0) { $0 + $1.sets.filter(\.done).reduce(0) { $0 + $1.volume } }
            return GymSession(id: id, date: date, startTime: start, endTime: start + Int64(dur) * 60000,
                              blocks: blocks, tags: tags, totalVolume: vol, durationMin: dur, status: .completed)
        }
        func done(_ w: Double, _ r: Int) -> GymSet { GymSet(weight: w, reps: r, done: true) }
        return [
            // 이번 주 하체 (5/5) — 홈 주간 캘린더·부위밸런스 이번주 소스.
            mk("h_0505", "2026-05-05", 1_746_410_000_000, 57, ["legs"], [
                GymBlock(exerciseId: "squat", sets: [done(72, 10), done(76, 8), done(80, 6), done(80, 6)]),
                GymBlock(exerciseId: "leg_press", sets: [done(110, 10), done(120, 10), done(130, 8)]),
                GymBlock(exerciseId: "leg_curl", sets: [done(32, 12), done(32, 12), done(36, 10)]),
            ]),
            // 직전 가슴 (5/3) — bench_press 4세트 = 직전기록 바 소스.
            mk("h_0503", "2026-05-03", 1_746_240_000_000, 54, ["chest"], [
                GymBlock(exerciseId: "incline_bench", sets: [done(45, 10), done(45, 10), done(45, 9), done(45, 8)]),
                GymBlock(exerciseId: "bench_press", sets: [done(60, 10), done(62, 10), done(64, 8), done(64, 7)]),
                GymBlock(exerciseId: "dumbbell_fly", sets: [done(18, 12), done(18, 12), done(18, 10)]),
            ]),
            // 등 (5/1)
            mk("h_0501", "2026-05-01", 1_746_070_000_000, 58, ["back"], [
                GymBlock(exerciseId: "deadlift", sets: [done(90, 8), done(90, 8), done(95, 6), done(95, 5)]),
                GymBlock(exerciseId: "barbell_row", sets: [done(55, 10), done(55, 10), done(57, 8)]),
                GymBlock(exerciseId: "lat_pulldown", sets: [done(50, 10), done(50, 10), done(55, 8)]),
            ]),
            // 하체 (4/29)
            mk("h_0429", "2026-04-29", 1_745_900_000_000, 61, ["legs"], [
                GymBlock(exerciseId: "squat", sets: [done(70, 10), done(75, 8), done(80, 6), done(80, 6)]),
                GymBlock(exerciseId: "leg_press", sets: [done(100, 10), done(110, 10), done(120, 8)]),
                GymBlock(exerciseId: "leg_curl", sets: [done(30, 12), done(30, 12), done(35, 10)]),
            ]),
        ]
    }

    // 체중 로그 (관리·홈·칼로리 body 기준).
    static func seedWeights() -> [GymWeight] {
        [GymWeight(date: "2026-05-06", kg: 72.4, height: 173),
         GymWeight(date: "2026-05-04", kg: 72.6, height: 173),
         GymWeight(date: "2026-05-02", kg: 72.5, height: 173),
         GymWeight(date: "2026-04-29", kg: 72.8, height: 173)]
    }

    // 빈 상태일 때만 시드 (이력·체중 저장 + 이력에서 PR 유도).
    // 스냅샷(gymshot) 전용 — 실앱에 주입하면 가짜 이력이 첫 로그인 sync 때 서버 실데이터에 push 되어 오염된다.
    static func seedIfEmpty() {
        guard GymSnapshot.isActive else { return }
        guard LocalStore.loadSessions().isEmpty, LocalStore.loadWeights().isEmpty else { return }
        let hist = seedHistory()
        LocalStore.saveSessions(hist)
        LocalStore.saveWeights(seedWeights())
        LocalStore.saveSettings(GymUserSettings(weeklyGoal: 4, height: 173, birthYear: 1976, goalWeight: 69))
        var best: [String: GymPR] = [:]
        for s in hist {
            for (exId, bs) in GymPRLogic.findBestSetsInSession(s) {
                if best[exId] == nil || bs.e1rm > best[exId]!.e1rm {
                    best[exId] = GymPRLogic.buildPR(exerciseId: exId, weight: bs.weight, reps: bs.reps,
                                                    date: s.date, sessionId: s.id)
                }
            }
        }
        LocalStore.savePRs(Array(best.values))
    }
}
