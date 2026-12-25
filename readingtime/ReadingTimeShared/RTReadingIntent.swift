#if canImport(ActivityKit) && os(iOS)
import AppIntents

/// 잠금 화면 Live Activity 의 탭 모드 일시정지·재개 버튼 (2026-11-08 검토 — 탭 모드는 엎기와 달리 잠금 화면에서
/// 멈출 방법이 없었다). LiveActivityIntent 는 위젯이 아니라 앱 프로세스에서 실행된다: 앱이 백그라운드에 있으면
/// 그대로, 꺼져 있으면 시스템이 띄운 뒤 perform 을 부른다. 동작은 앱이 RTLiveActivityBridge.setPaused 에 배선한다.
/// 뒤집기가 아니라 목표 상태를 보낸다 — 꺼진 앱을 버튼이 깨우면 세션이 일시정지로 복원돼 있어, 뒤집으면 '일시정지'가
/// 재개가 됐다 (2026-12-25 점검). 버튼을 두 번 눌러도 결과가 같다.
/// 무료 개발 팀 서명으로도 쓸 수 있다 — App Intents 는 별도 권한 항목(entitlement)이 필요 없다.
public struct RTToggleReadingIntent: LiveActivityIntent {
    public static var title: LocalizedStringResource = "읽기 일시정지·재개"
    public static var openAppWhenRun = false

    /// true = 일시정지, false = 이어 읽기. 위젯이 그 순간 보여 주던 상태의 반대를 넣는다.
    @Parameter(title: "일시정지") public var pause: Bool

    public init() { pause = true }
    public init(pause: Bool) { self.pause = pause }

    public func perform() async throws -> some IntentResult {
        let pause = self.pause
        await MainActor.run { RTLiveActivityBridge.setPaused?(pause) }
        return .result()
    }
}

@MainActor public enum RTLiveActivityBridge {
    /// 앱이 시작할 때 채운다 — 세션을 목표 상태로 맞추고 Live Activity 를 갱신한다
    public static var setPaused: ((Bool) -> Void)?
}
#endif
