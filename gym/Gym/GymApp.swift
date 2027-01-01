import SwiftUI
import GymViews
import GymCore

// Gym iOS 앱 진입점 — UI/상태는 GymViews(GymRootView + GymAppModel), 데이터는 GymCore(CloudStore).
@main
struct GymApp: App {
    @StateObject private var model: GymAppModel

    init() {
        let errs = GymFonts.register()
        if !errs.isEmpty { assertionFailure("폰트 등록 실패: \(errs.joined(separator: "; "))") }
        let model = GymAppModel()
        let args = ProcessInfo.processInfo.arguments
        if args.contains("--reset") { model.resetSession() }   // 검증용 영속 초기화
        // 검증 훅 — simctl launch ... --route session (ReadingTime --seq 패턴)
        var routeArg: String?
        if let i = args.firstIndex(of: "--route"), args.count > i + 1 {
            routeArg = args[i + 1]
            switch args[i + 1] {
            case "session": model.route = .session
            case "stats": model.route = .stats
            case "summary": model.route = .summary
            case "admin": model.route = .admin
            default: break
            }
        }
        if let i = args.firstIndex(of: "--tab"), args.count > i + 1 {
            if routeArg == "admin", let t = GymAppModel.adminTab(args[i + 1]) {
                model.adminInitialTab = t
            } else if let t = GymAppModel.statsTab(args[i + 1]) {
                model.statsInitialTab = t
            }
        }
        // 검증 훅 — 발급 세션 토큰 주입 (실기기 E2E sync 검증, restoreCloud 가 소비)
        if let i = args.firstIndex(of: "--auth-tokens"), args.count > i + 2 {
            model.pendingAuthTokens = (args[i + 1], args[i + 2])
        }
        // 빈 완료 세션 정리 (2026-09-17). **시뮬 전용 블록 밖**이라 실기기에서도 돈다 —
        // done 세트가 하나라도 있는 세션은 건드리지 않으므로 `--reset` 과 달리 실데이터
        // 소실 위험이 없다. 인자를 주지 않으면 아무 일도 하지 않는다.
        if let i = args.firstIndex(of: "--purge-empty-day"), args.count > i + 1 {
            model.purgeEmptyCompletedSessions(on: args[i + 1])
        }
        #if targetEnvironment(simulator)
        // 검증 훅(시뮬 전용) — 실 OAuth 없이 로그인 상태 UI 구동 (로그아웃 플로우 테스트).
        if args.contains("--fake-signin") {
            model.debugForceSignedIn = true   // restoreCloud 가 syncState 를 덮어쓰지 않게
            model.syncState = GymSyncState(signedIn: true, userEmail: "leftjap@gmail.com",
                                           lastSuccessAt: Int64(Date().timeIntervalSince1970 * 1000))
            if routeArg == nil { model.route = .home }
        }
        // 검증 훅(시뮬 전용) — 실 ScrollView 경로에서 레일 정렬을 눈검증하기 위한 데모 세션 주입.
        // (gymshot ImageRenderer 는 ScrollView 오프셋을 못 잡아 정렬 검증 불가)
        if args.contains("--demo-session") { model.loadDemoSessionForVerification() }
        if args.contains("--demo-week") { model.loadWeekStripDemoForVerification() }
        if args.contains("--demo-cardio") {
            // `--cardio-timer <초>` — 입력 없이 타이머가 그만큼 돌고 있는 상태로 시작
            let i = args.firstIndex(of: "--cardio-timer")
            model.loadCardioDemoForVerification(timerSec: i.flatMap { args.count > $0 + 1 ? Double(args[$0 + 1]) : nil })
        }
        if args.contains("--demo-assisted") { model.loadAssistedDemoForVerification() }
        if args.contains("--demo-weights") { model.loadWeightsDemoForVerification() }
        // 검증 훅(시뮬 전용) — 빈 세션에서 시작 (운동추가 시트 다중선택 검증)
        if args.contains("--empty-session") { model.loadEmptySessionForVerification() }
        #endif
        _model = StateObject(wrappedValue: model)
    }

    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            // 하단 세이프에어리어를 좁혀 콘텐츠를 홈 인디케이터에 더 가까이 — 시안/PWA 정합
            // (index.html:54 `padding-bottom: max(safe-area-inset-bottom - 22px, 0)`).
            // 풀 세이프에어리어(~34px)를 그대로 쓰면 세션 footer·홈 CTA 가 시안보다 ~22px 더 떠
            // 보인다(2026-07-18 실기기 보고). 하단만 무시하고 고정 12px 여백을 재적용해
            // 홈 인디케이터 침범 없이 시안 간격에 맞춘다.
            GymRootView(model: model)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(GY.shell.ignoresSafeArea())
                .padding(.bottom, -22)   // 하단 세이프에어리어 22px 축소 (음수 패딩으로 콘텐츠 하강)
                .task { await model.restoreCloud() }   // 기존 로그인 복원 (미로그인 시 no-op)
                // 포그라운드 복귀마다 재동기화 — 백그라운드 전환으로 죽은 sync 를 복구한다.
                // (콜드런치의 .task 만으로는, 로그인 직후 앱을 닫으면 백업이 영영 안 올라간다)
                .onChange(of: scenePhase) { _, phase in
                    guard phase == .active else { return }
                    model.handleForeground()   // 날짜를 넘겨 돌아왔으면 오늘로 갱신·전날 세션 마감
                    Task { await model.syncOnForeground() }
                }
        }
    }
}
