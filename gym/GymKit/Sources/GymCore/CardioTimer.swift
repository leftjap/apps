import Foundation

// 유산소 타이머 — 종목 카드가 화면에 나오면 0:00 부터 저절로 돈다 (사용자 2026-12-30, 시안 A).
//
// 초를 세지 않는다. 시작 시각(epoch ms)과 멈출 때까지 쌓인 시간만 진행 중 세션에 저장하고, 흐른 시간은
// 읽을 때 계산한다 — 화면을 끄거나 앱을 다시 켜거나 자정을 넘겨도 맞다.
// 타이머가 돈 것은 기록이 아니다. 세트 값(duration·preset·done)은 저장 스와이프만 바꾼다.
public struct GymCardioTimer: Codable, Sendable, Hashable {
    public var startedAt: Double?   // 지금 재고 있으면 이번 구간의 시작 (ms epoch). nil = 멈춤
    public var bankedMs: Double     // 이전 구간까지 쌓인 시간
    public var filled: Bool         // 저장된 시간이 직접 입력이 아니다 (타이머·직전 기록) — 되돌리면 비운다

    public init(startedAt: Double? = nil, bankedMs: Double = 0, filled: Bool = false) {
        self.startedAt = startedAt; self.bankedMs = bankedMs; self.filled = filled
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        startedAt = try c.decodeIfPresent(Double.self, forKey: .startedAt)
        bankedMs = try c.decodeIfPresent(Double.self, forKey: .bankedMs) ?? 0
        filled = try c.decodeIfPresent(Bool.self, forKey: .filled) ?? false
    }

    /// 흐른 초 (내림 — 화면의 m:ss 와 같은 값). 기기 시계가 뒤로 가도 음수가 되지 않는다.
    public func elapsedSec(now: Double) -> Int {
        Int((bankedMs + max(0, startedAt.map { now - $0 } ?? 0)) / 1000)
    }
    mutating func pause(now: Double) {
        if let s = startedAt { bankedMs += max(0, now - s) }
        startedAt = nil
    }
}

extension GymSessionLogic {

    /// 이 시간을 넘겨야 타이머가 큰 숫자와 저장값이 된다. 그 전에는 직전 기록.
    public static let cardioTimerMinSec = 60

    /// 카드의 큰 숫자·저장·키패드가 함께 읽는 시간 한 값과 그 출처.
    public struct CardioReading: Equatable, Sendable {
        public enum Source: Equatable, Sendable { case saved, entered, timer, previous, empty }
        public let seconds: Double
        public let source: Source
    }

    /// 저장됨 > 직접 입력 > 1분 넘은 타이머 > 직전 기록 > 없음.
    /// 0분 입력은 저장할 수 없는 값이라 1분이 지나면 타이머가 대신한다 (그 전에는 0 그대로 보인다).
    public static func cardioReading(_ set: GymSet?, refDurationSec: Double?, now: Double) -> CardioReading {
        let typed = set?.duration
        if let typed, set?.done == true { return .init(seconds: typed, source: .saved) }
        if let typed, typed > 0 { return .init(seconds: typed, source: .entered) }
        if set?.done != true, let sec = set?.timer?.elapsedSec(now: now), sec >= cardioTimerMinSec {
            return .init(seconds: Double(sec), source: .timer)
        }
        if typed != nil { return .init(seconds: 0, source: .entered) }
        if let ref = refDurationSec, ref > 0 { return .init(seconds: ref, source: .previous) }
        return .init(seconds: 0, source: .empty)
    }

    /// 유산소 저장: 화면에 보이는 시간(cardioReading)을 확정하고 타이머를 멈춘다.
    /// 시간은 초 단위로 저장한다. 거리 등 다른 필드는 건드리지 않는다.
    public static func commitCardio(_ set: GymSet, refDurationSec: Double?, now: Double = 0) -> GymSet? {
        let r = cardioReading(set, refDurationSec: refDurationSec, now: now)
        guard r.seconds > 0 else { return nil }
        var s = set
        s.duration = r.seconds
        s.done = true
        s.preset = false
        s.timer?.pause(now: now)
        if r.source == .timer || r.source == .previous {
            var t = s.timer ?? GymCardioTimer()
            t.filled = true
            s.timer = t
        }
        return s
    }

    /// 저장 되돌리기: 멈췄던 타이머를 이어서 잰다 (저장돼 있던 동안은 빼고).
    /// 직접 넣은 시간은 남기고, 타이머나 직전 기록이 채운 시간은 비운다 — 남겨 두면 큰 숫자가 타이머를
    /// 따라가지 못하고, 그대로 종료했을 때 하지 않은 입력이 기록이 된다.
    public static func revertCardio(_ set: GymSet, now: Double) -> GymSet {
        var s = set
        s.done = false
        if s.timer?.filled == true {
            s.duration = nil
            s.preset = !cardioEntered(s)
            s.timer?.filled = false
        }
        if s.timer != nil, s.timer?.startedAt == nil { s.timer?.startedAt = now }
        return s
    }

    /// 화면에 나온 세트(focus)의 타이머만 돌린다. 다른 종목으로 넘어가면 재던 것은 멈추고 돌아오면 이어진다.
    /// 1분도 안 재고 넘어간 것은 지나친 카드로 보고 버린다 — 여러 종목을 고르는 동안 잠깐 떠 있던 카드가
    /// 나중에 0:00 부터 시작하도록. 바뀐 것이 없으면 nil (불필요한 저장을 막는다).
    public static func focusCardioTimer(_ session: GymSession, on focus: UUID?, now: Double) -> GymSession? {
        var out = session
        var changed = false
        for bi in out.blocks.indices {
            for si in out.blocks[bi].sets.indices {
                let set = out.blocks[bi].sets[si]
                if set.id == focus {
                    guard !set.done, set.timer?.startedAt == nil else { continue }
                    var t = set.timer ?? GymCardioTimer()
                    t.startedAt = now
                    out.blocks[bi].sets[si].timer = t
                    changed = true
                } else if var t = set.timer, t.startedAt != nil {
                    t.pause(now: now)
                    out.blocks[bi].sets[si].timer =
                        !set.done && t.elapsedSec(now: now) < cardioTimerMinSec ? nil : t
                    changed = true
                }
            }
        }
        return changed ? out : nil
    }

    /// 지금 재고 있는 종목 — 앱을 다시 켰을 때 그 카드로 돌아가기 위한 것 (선택한 종목은 저장되지 않는다).
    public static func runningCardioBlockIdx(_ session: GymSession) -> Int? {
        session.blocks.firstIndex { b in
            !isBlockLocked(b) && b.sets.contains { !$0.done && $0.timer?.startedAt != nil }
        }
    }

    /// 자정을 넘겨 아직 뛰는 중인가 — 날짜가 바뀌었다는 이유로 진행 중 세션을 마감·폐기하지 않는다.
    /// 어제 켜 둔 채 잊은 타이머까지 살리지 않도록 이번 구간이 3시간 안에 시작한 것만 본다.
    public static func isCardioRunning(_ session: GymSession, now: Double) -> Bool {
        session.blocks.contains { b in
            !isBlockLocked(b) && b.sets.contains { s in
                guard !s.done, let st = s.timer?.startedAt else { return false }
                return (0..<(3 * 3_600_000)).contains(now - st)
            }
        }
    }

    /// 진행 상태를 뗀 사본 — 완료 기록과 서버에는 타이머를 남기지 않는다.
    public static func withoutCardioTimers(_ sets: [GymSet]) -> [GymSet] {
        sets.map { var s = $0; s.timer = nil; return s }
    }

    /// 경과 표기 — <1h: m:ss, ≥1h: h:mm:ss. 맨 위 운동 시간과 유산소 타이머 공용.
    public static func clockText(seconds: Int) -> String {
        let t = max(0, seconds), h = t / 3600, m = (t % 3600) / 60, s = t % 60
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, s) : String(format: "%d:%02d", m, s)
    }
}
