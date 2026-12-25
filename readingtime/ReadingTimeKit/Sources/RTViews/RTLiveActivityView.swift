import SwiftUI

// 잠금 화면 Live Activity 프레젠테이션 (순수 SwiftUI) — 위젯 익스텐션이 래핑, rtshot 이 헤드리스 렌더.
// ActivityKit 비의존 → macOS 로 픽셀 검증 가능. 익스텐션엔 커스텀 폰트 없어 시스템 폰트 사용.

/// 잠금 화면에 보낼 내용 — 세션에서 계산한다. 같은 값이면 보낼 필요가 없다(초 틱마다 불려도 상태가 바뀔 때만 갱신).
public struct RTLockScreenState: Equatable, Sendable {
    public let bookTitle: String
    public let paused: Bool
    public let startedAt: Date       // 기록 중 기준 시각 = 기준점 − 그때 경과. 기록하는 동안 변하지 않는다
    public let pausedElapsed: Int    // 멈춘 경과(초) — 멈춘 상태에서 값이 바뀌면(꺼져 있던 시간 넣기) 다시 보낸다
    public let tapMode: Bool
    public let flipIdle: Bool        // 엎기 대기가 끝남 — 엎어도 이어지지 않으니 안내가 달라야 한다

    public init(session s: RTSession, bookTitle: String, flipIdle: Bool = false, now: Date) {
        self.bookTitle = bookTitle
        paused = s.status == .paused
        tapMode = s.mode == .tap
        self.flipIdle = flipIdle
        if s.status == .paused {
            startedAt = s.startedAt
            pausedElapsed = s.elapsed
        } else {
            // 기준점이 없는 예전 저장본은 지금 − 경과 (togglePause 가 기준점을 만들어 실제로는 오지 않는다)
            startedAt = s.anchorAt.map { $0.addingTimeInterval(-TimeInterval(s.anchorElapsed ?? 0)) }
                ?? now.addingTimeInterval(-TimeInterval(s.elapsed))
            pausedElapsed = s.anchorElapsed ?? 0
        }
    }
}

public struct RTLiveActivityLockView: View {
    let bookTitle: String
    let paused: Bool
    let startedAt: Date       // 기록 기준 시각(now − elapsed) — 시스템 자동 타이머
    let pausedElapsed: Int    // 일시정지 시 고정 표시
    let staticElapsed: Int?   // rtshot 헤드리스 렌더 전용: 자동 타이머 대신 고정 초 표시
    let tapMode: Bool         // 탭 모드 — '다시 엎으면' 안내 대신 버튼(위젯이 trailing 으로 넣는다)
    let flipIdle: Bool        // 엎기 대기가 끝남 — 앱을 열어야 이어진다
    let trailing: AnyView?

    public init(bookTitle: String, paused: Bool, startedAt: Date, pausedElapsed: Int, staticElapsed: Int? = nil,
                tapMode: Bool = false, flipIdle: Bool = false, trailing: AnyView? = nil) {
        self.bookTitle = bookTitle
        self.paused = paused
        self.startedAt = startedAt
        self.pausedElapsed = pausedElapsed
        self.staticElapsed = staticElapsed
        self.tapMode = tapMode
        self.flipIdle = flipIdle
        self.trailing = trailing
    }

    static func statusLabel(paused: Bool, tapMode: Bool, flipIdle: Bool) -> String {
        guard paused else { return "기록 중" }
        if tapMode { return "일시정지됨" }
        return flipIdle ? "일시정지됨 · 앱을 열어 이어서" : "일시정지됨 · 다시 엎으면 이어서"
    }

    static let gold = Color(red: 0.886, green: 0.812, blue: 0.62)
    static let amber = Color(red: 0.91, green: 0.745, blue: 0.47)
    static let bg = Color(red: 0.075, green: 0.11, blue: 0.09)
    static let timerColor = Color(red: 0.949, green: 0.933, blue: 0.867)

    public var body: some View {
        HStack(spacing: 14) {
            RoundedRectangle(cornerRadius: 3)
                .fill(LinearGradient(colors: [Color(red: 0.933, green: 0.882, blue: 0.737),
                                              Color(red: 0.89, green: 0.816, blue: 0.62)],
                                     startPoint: .topLeading, endPoint: .bottomTrailing))
                .frame(width: 26, height: 36)
            VStack(alignment: .leading, spacing: 3) {
                Text(bookTitle)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(.white)
                HStack(spacing: 5) {
                    Circle().fill(paused ? Self.amber : Self.gold).frame(width: 6, height: 6)
                    Text(Self.statusLabel(paused: paused, tapMode: tapMode, flipIdle: flipIdle))
                        .font(.caption)
                        .foregroundStyle(paused ? Self.amber : Self.gold)
                }
            }
            Spacer()
            timerText
                .font(.title2.weight(.semibold).monospacedDigit())
                .foregroundStyle(Self.timerColor)
                .frame(maxWidth: 110, alignment: .trailing)
            if let trailing { trailing }
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 14)
    }

    @ViewBuilder var timerText: some View {
        if let staticElapsed {
            Text(Self.hms(staticElapsed))   // 헤드리스 렌더: 고정 표시
        } else if paused {
            Text(Self.hms(pausedElapsed))
        } else {
            Text(timerInterval: startedAt...startedAt.addingTimeInterval(86_400), countsDown: false)
        }
    }

    public static func hms(_ sec: Int) -> String {
        String(format: "%d:%02d:%02d", sec / 3600, sec / 60 % 60, sec % 60)
    }
}
