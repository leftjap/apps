import Foundation

// HomeC "다음" 미리보기 항목 — home.js formatBlockPreview 반환 shape.
public struct GymNextBlockPreview: Equatable, Sendable {
    public let name: String
    public let summary: String
    public init(name: String, summary: String) { self.name = name; self.summary = summary }
}

// 홈 부위 밸런스 — 캘린더 주 비교(이번 주 월~일 vs 지난 주 월~일) · 고정 부위순서 · 유산소 별도 행 · core 흡수.
// 범례("지난주 / 이번 주")·상단 주간 캘린더(월~일)와 같은 기준. 구현은 롤링 7일이었어서 화요일에도
// "이번 주" 가 지난주 수·목까지 합산되던 불일치를 바로잡았다.
public enum GymHomeLogic {

    public struct BalancePart: Equatable, Sendable {
        public let key: String
        public let name: String
        public let sets: Int
        public let prevSets: Int
    }
    public struct WeeklyBalance: Equatable, Sendable {
        public let parts: [BalancePart]     // 하체·어깨·등·가슴·팔·코어 고정 순서
        public let focusKey: String?        // 이번 주 최소 부위 (전부 0 이면 nil)
        public let max: Int                 // 막대 스케일 (최소 1)
    }

    public static let balanceParts: [(key: String, name: String)] = [
        ("legs", "하체"), ("shoulder", "어깨"), ("back", "등"),
        ("chest", "가슴"), ("arms", "팔"), ("core", "코어"),
    ]

    // 밸런스 분류 — equipment cardio → 'cardio'(별도 행), part core|cardio → 'core' (구데이터 흡수).
    public static func categorize(_ exId: String, custom: [GymCustomExercise]) -> String? {
        guard let def = GymExercises.def(exId, custom: custom) else { return nil }
        if def.equipment == "cardio" { return "cardio" }
        if def.part == "core" || def.part == "cardio" { return "core" }
        return def.part
    }

    public static func weeklyBalance(sessions: [GymSession], custom: [GymCustomExercise],
                                     now: Date) -> WeeklyBalance {
        let cal = GymWeightLogic.kst
        let fmt = GymWeightLogic.isoFmt
        // 이번 주 월요일 (KST). GymWeightLogic.kst 는 firstWeekday 미설정(일요일 시작)이라
        // weekOfYear 대신 weekday 성분으로 직접 계산한다 (1=일 … 7=토 → 월요일까지의 offset).
        let weekday = cal.component(.weekday, from: now)
        let monday = cal.date(byAdding: .day, value: -((weekday + 5) % 7), to: now) ?? now
        func shift(_ n: Int) -> String { fmt.string(from: cal.date(byAdding: .day, value: n, to: monday) ?? monday) }
        let thisFrom = shift(0), thisTo = shift(6)      // 이번 주 월~일
        let prevFrom = shift(-7), prevTo = shift(-1)    // 지난 주 월~일

        var thisSets: [String: Int] = [:], prevSets: [String: Int] = [:]

        func accumulate(_ s: GymSession, isThisWeek: Bool) {
            for b in s.blocks where b.type == "single" {
                guard let cat = categorize(b.exerciseId, custom: custom) else { continue }
                let done = b.sets.filter(\.done)
                guard !done.isEmpty else { continue }
                // 유산소는 부위 막대에 안 들어간다 — 독립 카드가 따로 집계 (cardioWeek).
                guard cat != "cardio" else { continue }
                if isThisWeek { thisSets[cat, default: 0] += done.count }
                else { prevSets[cat, default: 0] += done.count }
            }
        }
        for s in sessions {
            if s.date >= thisFrom && s.date <= thisTo { accumulate(s, isThisWeek: true) }
            else if s.date >= prevFrom && s.date <= prevTo { accumulate(s, isThisWeek: false) }
        }

        let parts = balanceParts.map {
            BalancePart(key: $0.key, name: $0.name,
                        sets: thisSets[$0.key] ?? 0, prevSets: prevSets[$0.key] ?? 0)
        }
        var focusKey: String? = nil
        if parts.contains(where: { $0.sets > 0 }) {
            var minSets = Int.max
            for p in parts where p.sets < minSets { minSets = p.sets; focusKey = p.key }
        }
        let maxBar = Swift.max(1, parts.map { Swift.max($0.sets, $0.prevSets) }.max() ?? 1)
        return WeeklyBalance(parts: parts, focusKey: focusKey, max: maxBar)
    }

    // MARK: - 유산소 카드 (홈 재설계 2026-08-17 §8·§11 — 밸런스 차트의 유산소 행을 대체)

    /// 날짜(ISO) → 그날 완료 유산소 총 거리(km)와 총 분. **"뛴 날" 의 단일 정의.**
    /// 캘린더의 유산소 링과 카드의 채운 원이 반드시 같은 날짜 집합이어야 해서(§14) 둘 다 여기서 나온다.
    /// 값이 없어도(거리·시간 미입력) done 세트면 날짜 키가 남고 값 0 — 크기는 술어 하나로 통일한다
    /// (사용자 확정 2026-08-17 "0 그대로 표시").
    ///
    /// 거리와 시간을 모두 유지한다. 옛 거리 기록과 새 시간 기록이 같은 날짜 집합을 사용한다.
    public static func cardioDays(sessions: [GymSession],
                                  custom: [GymCustomExercise]) -> [String: (km: Double, min: Int)] {
        var acc: [String: (km: Double, sec: Double)] = [:]
        for s in sessions {
            for b in s.blocks where b.type == "single" {
                guard categorize(b.exerciseId, custom: custom) == "cardio" else { continue }
                let done = b.sets.filter(\.done)
                guard !done.isEmpty else { continue }
                let cur = acc[s.date] ?? (0, 0)
                acc[s.date] = (cur.km + done.reduce(0) { $0 + ($1.distance ?? 0) },
                               cur.sec + done.reduce(0) { $0 + ($1.duration ?? 0) })
            }
        }
        // km 는 소수 1자리로 맞춘다 — 카드 총합이 원 안 숫자의 합과 어긋나지 않게 (분에서 쓰던 규칙).
        return acc.mapValues { (km: ($0.km * 10).rounded() / 10, min: Int(($0.sec / 60).rounded())) }
    }

    /// 근력(비유산소) 완료 세트가 있는 날 (§11 liftDays). 유산소만 한 날은 들어가지 않는다 —
    /// 캘린더의 crail 채움은 근력 신호이고 유산소는 teal 링이 따로 표현하므로(§5) 둘을 분리해야
    /// "유산소만" 상태(배경 없음 + 링)가 성립한다.
    public static func liftDays(sessions: [GymSession],
                                custom: [GymCustomExercise]) -> Set<String> {
        var out: Set<String> = []
        for s in sessions {
            for b in s.blocks {
                guard categorize(b.exerciseId, custom: custom) != "cardio",
                      b.sets.contains(where: \.done) else { continue }
                out.insert(s.date); break
            }
        }
        return out
    }

    /// 월~일 7칸 × (이번 주 / 지난주). nil = 그날 유산소 없음(빈 원).
    /// 0은 운동했지만 선택 지표가 없는 날이며 nil(운동 없음)과 구별된다.
    public struct CardioWeek: Equatable, Sendable {
        public let thisValues: [Double?]    // 7칸, 월→일 — 이번 주 실기록 (합계·일수의 출처)
        public let prevValues: [Double?]    // 지난주 같은 요일
        /// 화면에 실제로 그릴 값과, 그것이 참조인지 여부. 세션 트레드밀 카드(§5 시안 7a)와
        /// 같은 규칙이다 — 과거는 이번 주 기록만, 오늘은 없으면 직전 기록, 미래는 지난주 같은 요일.
        /// 홈이 과거 요일에도 지난주 값을 얹던 탓에 "이번 주 1일" 인데 원 네 개에 숫자가 뜨고,
        /// 오늘 칸 참조도 두 화면이 서로 달랐다 (실기기 화면 대조 2026-09-17).
        public let cellValues: [Double?]
        public let cellIsRef: [Bool]
        public let thisTotal: Double
        public let thisDays: Int
        public let prevTotal: Double
        public let prevDays: Int
        public let todayIndex: Int      // 0=월 … 6=일
    }

    /// 카드 원 안 숫자. 뛰었는데 거리가 0km 일 수는 없으므로 **0 은 "거리를 안 적은 날"** 이고
    /// "—" 로 쓴다 — 세션 트레드밀 카드가 같은 상황에 쓰는 표기와 맞춘다 (§5).
    /// 날짜 자체는 여전히 '뛴 날' 이라 일수·링에는 그대로 들어간다 (§14).
    /// nil = 그날 유산소 없음(빈 원).
    public static func cardioCellText(_ value: Double?, metric: GymCardioMetric = .distance) -> String? {
        guard let value else { return nil }
        return value > 0 ? metric.format(value) : "—"
    }

    /// 주 시작 = 월요일 고정 (§11). GymWeightLogic.kst 는 firstWeekday 미설정(일요일 시작)이라
    /// weekOfYear 가 아니라 weekday 성분으로 직접 계산한다 — weeklyBalance 와 같은 규칙.
    static func mondayIndex(_ weekday: Int) -> Int { (weekday + 5) % 7 }

    public static func cardioWeek(sessions: [GymSession], custom: [GymCustomExercise],
                                  now: Date, metric: GymCardioMetric = .distance) -> CardioWeek {
        let cal = GymWeightLogic.kst
        let fmt = GymWeightLogic.isoFmt
        let byDay = cardioDays(sessions: sessions, custom: custom).mapValues {
            metric == .duration ? Double($0.min) : $0.km
        }
        let todayIdx = mondayIndex(cal.component(.weekday, from: now))
        let monday = cal.date(byAdding: .day, value: -todayIdx, to: now) ?? now
        func slot(_ offset: Int) -> Double? {
            cal.date(byAdding: .day, value: offset, to: monday)
                .flatMap { byDay[fmt.string(from: $0)] }
        }
        let this = (0..<7).map { slot($0) }
        let prev = (0..<7).map { slot($0 - 7) }
        func sum(_ xs: [Double?]) -> Double {
            (xs.compactMap { $0 }.reduce(0, +) * 10).rounded() / 10   // 부동소수 누적 오차 제거
        }
        // 오늘 칸 참조값 — 가장 최근에 유산소를 한 날의 값 (오늘 이전). 세션 카드의 직전 기록과 같다.
        let todayISO = fmt.string(from: cal.date(byAdding: .day, value: todayIdx, to: monday) ?? now)
        let prevRunValue = byDay.filter { $0.key < todayISO }.max { $0.key < $1.key }?.value
        var cells: [Double?] = [], isRef: [Bool] = []
        for i in 0..<7 {
            if i < todayIdx { cells.append(this[i]); isRef.append(false) }          // 과거 — 이번 주만
            else if i == todayIdx {
                if let v = this[i] { cells.append(v); isRef.append(false) }         // 오늘 기록 있음
                else { cells.append(prevRunValue); isRef.append(prevRunValue != nil) }    // 없으면 직전 기록
            } else { cells.append(prev[i]); isRef.append(prev[i] != nil) }          // 미래 — 지난주 같은 요일
        }
        return CardioWeek(thisValues: this, prevValues: prev, cellValues: cells, cellIsRef: isRef,
                          thisTotal: sum(this),
                          thisDays: this.compactMap { $0 }.count,
                          prevTotal: sum(prev),
                          prevDays: prev.compactMap { $0 }.count,
                          todayIndex: todayIdx)
    }

    /// 하단 갱신 칩 3갈래 (사용자 2026-08-17 — 동률은 갱신이 아니다).
    /// 부족 = warn(주황), 동률·초과 = pine. 유산소를 한 번도 안 했으면 nil(칩 숨김, §14).
    public struct CardioRenewChip: Equatable, Sendable {
        public let value: String?    // "1.8km" / "+0.8km". 동률이면 없음
        public let label: String
        public let isWarn: Bool
    }
    /// 거리는 소수라 비교도 소수 1자리로 맞춰서 한다 — 5.70000001 같은 잔차가 "동률"을 깨뜨리지 않게.
    public static func cardioRenewChip(thisTotal: Double, prevTotal: Double,
                                       metric: GymCardioMetric = .distance) -> CardioRenewChip? {
        guard thisTotal > 0 || prevTotal > 0 else { return nil }
        let short = ((prevTotal - thisTotal) * 10).rounded() / 10
        func display(_ v: Double) -> String { metric.format(v) + metric.unit }
        if short > 0 { return CardioRenewChip(value: display(short), label: "더 하면 갱신", isWarn: true) }
        if short == 0 { return CardioRenewChip(value: nil, label: "지난주와 동률", isWarn: false) }
        return CardioRenewChip(value: "+" + display(-short), label: "갱신", isWarn: false)
    }

    // MARK: - HomeC "다음" 미리보기 (home.js summarizeNextBlocks + formatBlockPreview 정합)

    // 미완료 판정 — home.js isSingleBlockIncomplete: single + finishedAt 없음 + (빈 세트 or 일부 미완료).
    static func isSingleBlockIncomplete(_ b: GymBlock) -> Bool {
        guard b.type == "single", b.finishedAt == nil else { return false }
        if b.sets.isEmpty { return true }
        return b.sets.contains { !$0.done }
    }

    static func blockPreview(_ b: GymBlock, custom: [GymCustomExercise]) -> GymNextBlockPreview {
        let name = GymExercises.resolveName(b.exerciseId, custom: custom)
        let equipment = GymExercises.def(b.exerciseId, custom: custom)?.equipment
        let first = b.sets.first
        func g(_ v: Double) -> String { String(format: "%g", v) }
        switch equipment {
        case "cardio":
            // 거리 먼저 (사용자 2026-09-17). 있는 값만 쓴다 — 거리만 받게 된 뒤(2026-09-26) "· 0분" 이 붙었다.
            return GymNextBlockPreview(name: name,
                                       summary: GymSessionLogic.cardioSummary(distanceKm: first?.distance,
                                                                              durationSec: first?.duration))
        case "assisted":
            return GymNextBlockPreview(name: name, summary: "보조 \(g(first?.weight ?? 0))kg × \(first?.reps ?? 0)회 · \(b.sets.count)세트")
        case "bodyweight":
            return GymNextBlockPreview(name: name,
                                       summary: "맨몸 \(first?.reps ?? 0)회 · \(b.sets.count)세트")
        default:
            return GymNextBlockPreview(name: name,
                                       summary: "\(g(first?.weight ?? 0))×\(first?.reps ?? 0) · \(b.sets.count)세트")
        }
    }

    // 현재 진행 블록(첫 미완료) 이후의 미완료 블록 미리보기 — active 세션만, 최대 limit 개.
    public static func nextBlockPreviews(session: GymSession, custom: [GymCustomExercise],
                                         limit: Int = 2) -> [GymNextBlockPreview] {
        guard session.status == .active,
              let curIdx = session.blocks.firstIndex(where: { isSingleBlockIncomplete($0) }) else { return [] }
        var out: [GymNextBlockPreview] = []
        for b in session.blocks.dropFirst(curIdx + 1) where isSingleBlockIncomplete(b) {
            out.append(blockPreview(b, custom: custom))
            if out.count >= limit { break }
        }
        return out
    }

    /// 운동 중 홈(HomeC) 이어하기 카드 요약. 전 종목 완료면 카드가 종목 이름 공백 + "SET 1/0" 으로
    /// 깨졌고(감사 확정 #11), 세트 0개로 건너뛴 완료 종목을 '현재 운동중' 으로 표시해 레일·히어로와
    /// 어긋났다(#12). 세션 화면의 heroBlockIdx 규칙(선택 → 첫 미완료 → 마지막)과 같은 블록을 고른다.
    public struct GymResumeSummary: Equatable, Sendable {
        public let blockIdx: Int?      // 표시 블록 (블록 없으면 nil)
        public let setLine: String?    // "SET 3/5" — 표시할 세트가 없으면 nil
        public let allDone: Bool       // 전 종목 완료 → "마무리" 상태 표기
        public init(blockIdx: Int?, setLine: String?, allDone: Bool) {
            self.blockIdx = blockIdx; self.setLine = setLine; self.allDone = allDone
        }
    }
    public static func resumeSummary(session: GymSession, selectedIdx: Int? = nil) -> GymResumeSummary {
        let singles = session.blocks.enumerated().filter { $0.element.type == "single" }
        guard !singles.isEmpty else { return GymResumeSummary(blockIdx: nil, setLine: nil, allDone: false) }
        let pending = singles.first { GymSessionLogic.firstUnfinishedBlockIdx(session) == $0.offset }
        // 세션 화면에서 보던 종목을 그대로 보여 준다 — 눌러서 들어가면 다른 종목이 나오지 않게.
        let shown = singles.first { $0.offset == selectedIdx } ?? pending ?? singles.last!
        let sets = shown.element.sets
        let cursor = sets.firstIndex { !$0.done }
        let line: String? = sets.isEmpty ? nil
            : "SET \((cursor ?? sets.count - 1) + 1)/\(sets.count)"
        return GymResumeSummary(blockIdx: shown.offset, setLine: line, allDone: pending == nil)
    }
}
