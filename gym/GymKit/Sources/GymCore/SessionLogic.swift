import Foundation

// 세션 상태머신 순수 로직 — PWA src/features/session.js 1:1 포팅.
// (buildPresetSets / addExerciseToActiveSession / handleLeftSwipe / resolveDotDisplay+formatSetSegment / pace)

// 카드 종류 — equipment 기반 분기 (spec §6-3·§6-4).
public enum GymCardKind: Equatable, Sendable {
    case weight, bodyweight, cardio
    public static func from(equipment: String) -> GymCardKind {
        equipment == "cardio" ? .cardio : equipment == "bodyweight" ? .bodyweight : .weight
    }
}

// 세트바 슬롯 표시 값 (formatSetSegment 정합 — top 굵게 / bottom 작게).
public struct GymDotDisplay: Equatable, Sendable {
    public let top: String
    public let bottom: String
    public let isPreview: Bool   // 미입력 preview(회색 톤) 여부
    public init(top: String, bottom: String, isPreview: Bool) {
        self.top = top; self.bottom = bottom; self.isPreview = isPreview
    }
}

public enum GymSessionLogic {

    // 소수 없는 값은 정수 표기 ("62.5"·"60") — JS 템플릿 문자열 정합.
    static func num(_ v: Double) -> String { String(format: "%g", v) }

    // MARK: - 프리셋 생성 (spec §6-3-3)

    // ③ 운동 기본값 prefill — defaultSets 개수만큼 preset:true. cardio 는 단일 세트(§6-4).
    public static func buildPresetSets(_ def: GymExerciseDef?) -> [GymSet] {
        guard let def else { return [] }
        let isCardio = def.equipment == "cardio"
        let isBodyweight = def.equipment == "bodyweight"
        let count = isCardio ? 1 : max(1, def.defaultSets)
        return (0..<count).map { _ in
            GymSet(weight: isCardio || isBodyweight ? nil : def.defaultWeight,
                   reps: isCardio ? nil : def.defaultReps,
                   preset: true)
        }
    }

    // ① 직전 세션 세트 카피 — weight/reps 만. 유산소 값(시간·거리 등)은 복사하지 않는다:
    // 프리셋에 값이 남으면 한 필드만 입력해도 나머지 상속값이 기록에 딸려 들어간다 (필드 단위
    // 유령 값, 설계 2026-08-10 §1). 직전 값 고스트는 세트가 아니라 이력(recentCardioRuns)으로 표시.
    public static func presetSets(fromPrev prevSets: [GymSet]) -> [GymSet] {
        prevSets.map { GymSet(weight: $0.weight, reps: $0.reps, preset: true) }
    }

    // MARK: - 운동 추가/제거 (spec §6-1·§6-2)

    // 첫 종목 선택 순간 = startTime. 중복 exerciseId 거부. tags 에 part 누적.
    public static func addExercise(to session: GymSession, exerciseId: String, part: String,
                                   presetSets: [GymSet], now: Int64) -> (session: GymSession, added: Bool) {
        var s = session
        if s.blocks.contains(where: { $0.type == "single" && $0.exerciseId == exerciseId }) {
            return (s, false)
        }
        if s.startTime == nil { s.startTime = now }
        s.blocks.append(GymBlock(exerciseId: exerciseId, sets: presetSets))
        if !part.isEmpty && !s.tags.contains(part) { s.tags.append(part) }
        return (s, true)
    }

    // 블록 제거 — 해당 part 의 다른 블록이 없으면 tags 에서도 제거.
    public static func removeExercise(from session: GymSession, exerciseId: String,
                                      partResolver: (String) -> String) -> (session: GymSession, removed: Bool) {
        var s = session
        guard let idx = s.blocks.firstIndex(where: { $0.type == "single" && $0.exerciseId == exerciseId }) else {
            return (s, false)
        }
        let part = partResolver(exerciseId)
        s.blocks.remove(at: idx)
        if !part.isEmpty, !s.blocks.contains(where: { partResolver($0.exerciseId) == part }) {
            s.tags.removeAll { $0 == part }
        }
        return (s, true)
    }

    // MARK: - 좌 스와이프 커밋 (spec §6-3-1 handleLeftSwipe)

    // cur 세트 done 커밋. 마지막 세트면 preset 카피 추가. cur == -1(전부 완료)이면 추가만.
    // 다음 세트 상속(②)은 미수정 preset + 직전 세션 같은 세트번호 기록(reps>0) 없을 때만 (① 보존).
    public static func completeSet(sets: [GymSet], cur: Int,
                                   prevSessionSets: [GymSet]?) -> (sets: [GymSet], committed: Int?) {
        var out = sets
        if cur == -1 {
            let last = out.last
            out.append(GymSet(weight: last?.weight, reps: last?.reps, preset: true,
                              duration: last?.duration, distance: last?.distance))
            return (out, nil)
        }
        guard out.indices.contains(cur) else { return (out, nil) }
        out[cur].done = true
        out[cur].preset = false
        let committed = out[cur]
        if cur == out.count - 1 {
            out.append(GymSet(weight: committed.weight, reps: committed.reps, preset: true,
                              duration: committed.duration, distance: committed.distance))
        } else if out[cur + 1].preset {
            let ps: GymSet? = prevSessionSets.flatMap { $0.indices.contains(cur + 1) ? $0[cur + 1] : nil }
            let hasPrevSame = (ps?.reps ?? 0) > 0
            if !hasPrevSame {
                out[cur + 1].weight = committed.weight
                out[cur + 1].reps = committed.reps
            }
        }
        return (out, cur)
    }

    // PR 평가 대상 — 유의미한 중량 세트만 (0·nil·맨몸 제외, session.js (g) 가드 정합).
    public static func isPRCandidate(_ set: GymSet) -> Bool {
        set.weightMode != "assistance" && (set.weight ?? 0) > 0 && (set.reps ?? 0) > 0
    }

    // MARK: - 블록 완료·잠금 (spec §6-8·§6-9)

    // 명시적 "완료" 액션 — done 세트만 보존(빈 세트 폐기) + finishedAt 스탬프.
    // 유산소(isCardio)는 스와이프로 done 을 만드는 흐름이 없어 입력값(시간·거리)이 완료 순간
    // 통째로 폐기됐다 (실기기 보고 2026-08-02: 25분·3km → 완료 → 0/0, 요약 누락, 홈 '기록 없음').
    // 확정 술어는 "손 댐(preset false) + 값 있음" — "값>0"만 보면 직전 값을 상속한 프리셋까지
    // 확정해 유령 기록이 된다 (2026-08-06 실데이터: 동일값 세트 2개 이중 집계, 설계 §1).
    public static func finishBlock(_ block: GymBlock, now: Double, isCardio: Bool = false) -> GymBlock {
        var b = block
        if isCardio {
            b.sets = b.sets.compactMap { s in
                var s = s
                if cardioEntered(s) { s.done = true }
                return s.done && !s.preset ? s : nil
            }
            b.sets = withoutCardioTimers(b.sets)
        } else {
            b.sets = b.sets.filter(\.done)
        }
        b.finishedAt = now
        return b
    }

    /// 유산소 입력됨 술어 — 손 댄 세트(preset false)에 어느 필드든 값이 있으면 기록이다 (설계 §1).
    public static func cardioEntered(_ s: GymSet) -> Bool {
        !s.preset && ((s.duration ?? 0) > 0 || (s.distance ?? 0) > 0
                      || s.speed != nil || s.incline != nil || s.calories != nil)
    }

    // MARK: - 유산소 5필드 입력 (설계 §1 — 입력 즉시 확정)

    public enum GymCardioField: String, CaseIterable, Sendable {
        case duration, distance, speed, incline, calories
    }

    /// 키패드 값 적용 — 단위 변환 + 터치 표시(preset false). duration 은 분 입력 → 초 저장(§6-4).
    /// done 은 여기서 세우지 않는다: 즉시 done 이면 블록이 완료 판정돼 히어로가 다른 종목으로
    /// 이동, 5필드 입력 흐름이 끊긴다. 보존은 cardioEntered 술어 + 종료/마감 확정이 보장.
    public static func applyCardio(_ set: GymSet, field: GymCardioField, value: Double) -> GymSet {
        var s = set
        switch field {
        case .duration:
            s.duration = max(0, (value * 60).rounded())
            s.timer?.filled = false   // 저장한 뒤 고친 값도 직접 입력이다
        case .distance: s.distance = max(0, (value * 10).rounded() / 10)
        case .speed:    s.speed = max(0, (value * 10).rounded() / 10)
        case .incline:  s.incline = max(0, (value * 10).rounded() / 10)
        case .calories: s.calories = max(0, value.rounded())
        }
        s.preset = false
        return s
    }

    /// 유산소 한 줄 표기 — 있는 값만 쓴다 ("2.2km" · "3km · 25분" · "30분" · "—").
    /// 요약·날짜 상세·홈 미리보기가 시간이 늘 있다고 가정해 거리만 있는 기록을 "0kg"·"—"·
    /// "2.2km · 0분" 으로 그리던 것을 한곳에서 정한다.
    public static func cardioSummary(distanceKm: Double?, durationSec: Double?) -> String {
        var parts: [String] = []
        if let km = distanceKm, km > 0 { parts.append("\(num(km))km") }
        if let sec = durationSec, sec > 0 { parts.append("\(Int((sec / 60).rounded()))분") }
        return parts.isEmpty ? "—" : parts.joined(separator: " · ")
    }

    // MARK: - 최근 러닝 추출 (설계 §2 — 회 단위 축, 과거→최신)

    public struct GymCardioRun: Sendable, Equatable {
        public let date: String
        public let durationSec: Double
        public let distanceKm: Double?
        public let incline: Double?
        public let speed: Double?
        public let kcal: Double?
    }

    /// completed 세션에서 해당 종목의 done 세트를 날짜순으로 모아 마지막 limit 개 반환.
    public static func recentCardioRuns(history: [GymSession], exerciseId: String,
                                        limit: Int = 8) -> [GymCardioRun] {
        let runs = history
            .filter { $0.status == .completed }
            .sorted { ($0.date, $0.startTime ?? 0) < ($1.date, $1.startTime ?? 0) }
            .flatMap { s in
                s.blocks.filter { $0.exerciseId == exerciseId }.flatMap { b in
                    b.sets.filter { $0.done && (($0.duration ?? 0) > 0 || ($0.distance ?? 0) > 0) }
                        .map { GymCardioRun(date: s.date, durationSec: $0.duration ?? 0,
                                            distanceKm: $0.distance, incline: $0.incline,
                                            speed: $0.speed, kcal: $0.calories) }
                }
            }
        return Array(runs.suffix(limit))
    }

    // 잠금(read-only) = 명시적 완료만. 세트 전부 done 은 잠금 아님 (push/revert 보존).
    public static func isBlockLocked(_ block: GymBlock) -> Bool { block.finishedAt != nil }

    // 푸터 pill done 판정 = finishedAt 또는 세트 전부 done.
    public static func isBlockDone(_ block: GymBlock) -> Bool {
        block.finishedAt != nil || block.sets.allSatisfy(\.done)
    }

    // 완료 후 현재 종목 = 첫 미완료 블록 (전부 완료면 nil — 마지막 카드 read-only 유지).
    public static func firstUnfinishedBlockIdx(_ session: GymSession) -> Int? {
        session.blocks.firstIndex { $0.type == "single" && !isBlockDone($0) }
    }

    // MARK: - 하단 운동종목 레일 (session.js computeFooterOrder + classifyBlockState 정합)

    // 레일 칩 3단 깊이 (작업지시서 §4). PWA 'hold'(일부만 완료)는 예정과 같은 평면 아웃라인 룩.
    public enum GymRailState: String, Sendable { case done, current, upcoming }
    public struct GymFooterItem: Equatable, Sendable {
        public let index: Int          // 원본 blocks 인덱스 (탭·꾹누르기 타깃)
        public let state: GymRailState
    }

    /// 레일·액션시트용 현재 블록 — **전 종목 완료면 nil** (완료 칩을 탭해 selected 가 잡혀도 nil).
    /// 히어로는 heroBlockIdx 로 따로 뽑아 read-only 카드를 계속 그린다.
    /// PWA session.js footerCurrentBlock 과 같은 규칙 (전부 완료면 null, 그 외 pickedBlock).
    public static func activeBlockIdx(session: GymSession, selected: Int?) -> Int? {
        guard firstUnfinishedBlockIdx(session) != nil else { return nil }  // 전부 완료 — 선택돼 있어도 nil
        return heroBlockIdx(session: session, selected: selected)
    }

    /// 히어로 표시용 블록 — 명시 선택 우선, 없으면 첫 미완료, 그마저 없으면(전부 완료) 마지막 블록.
    /// 레일과 달리 전부 완료여도 nil 이 아니다 (read-only 카드를 계속 그려야 한다).
    /// PWA session.js:702 pickedBlock 과 같은 규칙.
    public static func heroBlockIdx(session: GymSession, selected: Int?) -> Int? {
        guard !session.blocks.isEmpty else { return nil }
        if let s = selected, session.blocks.indices.contains(s) { return s }
        return firstUnfinishedBlockIdx(session) ?? (session.blocks.count - 1)
    }

    // 꾹누르기 액션시트 항목 (session.js:1943 getActionMenuFor 'footer-exercise').
    // '이동' 은 PWA 에서 제거됨 — long-press hold + drag 재정렬로 대체 (spec §6-9 갱신).
    public enum GymBlockAction: String, Sendable { case finish, edit, delete }
    public static func blockActions(state: GymRailState) -> [GymBlockAction] {
        switch state {
        case .current: return [.finish, .delete]     // exState 'active'
        case .done: return [.edit, .delete]          // exState 'completed'
        case .upcoming: return [.delete]             // exState 'hold' | 'upcoming'
        }
    }

    /// [완료(finishedAt 오름차순) · 나머지(삽입 순서)] — 두 규칙의 분리 (사용자 2026-07-24).
    /// - **완료는 좌측으로**: 완료 처리가 '정리됨'을 위치로 표현한다 (1,2,3 중 2 완료 → 2,1,3).
    /// - **현재·미완료는 자리 유지**: 로테이션 전환에서 순서가 흔들리면 재정렬·스크롤·승격이 동시에
    ///   일어나 "무슨 일이 났는지" 읽을 수 없다. current 를 pending 앞으로 당기지 않는 것이
    ///   구 동작(PWA computeFooterOrder)과의 유일한 차이.
    /// 완료 칩 접힘과 현재 칩 노출은 railScrollTarget(스크롤)이 담당. 현재는 완료여도 current.
    public static func footerOrder(blocks: [GymBlock], currentIdx: Int) -> [GymFooterItem] {
        let entries = blocks.enumerated().filter { $0.element.type == "single" }
        // 위치 그룹핑은 완료 여부만 본다 — current 를 완료군에서 빼면 완료 칩을 탭해 열람하는
        // 것만으로 순서가 흔들린다 (감사 확정 #1). 선택은 상태(state)에만 반영한다.
        // 정렬키: 명시 완료(finishedAt)가 암묵 완료(전 세트 done·스탬프 없음)보다 앞. `?? 0` 은
        // 암묵 완료를 가장 오래된 것으로 만들어 완료군 맨 왼쪽으로 튀게 했다 (감사 확정 #15).
        let done = entries.filter { isBlockDone($0.element) }
            .sorted { ($0.element.finishedAt ?? .greatestFiniteMagnitude)
                    < ($1.element.finishedAt ?? .greatestFiniteMagnitude) }
        let rest = entries.filter { !isBlockDone($0.element) }
        return (done + rest).map {
            GymFooterItem(index: $0.offset,
                          state: $0.offset == currentIdx ? .current
                              : (isBlockDone($0.element) ? .done : .upcoming))
        }
    }

    // 레일 스크롤 정렬 대상. `.id(items 위치)` 로 스크롤한다.
    public enum GymRailScroll: Equatable, Sendable {
        case leading                             // 선두(완료 칩)부터 보이게 — 스크롤 안 함과 동치
        case anchored(idx: Int, anchorX: Double) // idx 칩의 scrollTo anchor UnitPoint.x
    }

    /// 완료 칩 우측 끝 노출폭(16) + 레일 gap(10). 16 은 완료 칩 corner radius(14) 의
    /// 둥근 우측 캡이 온전히 드러나는 최소치. PWA `FP_LEFT_INSET` 정합.
    public static let railLeftInset: Double = 26
    private static let railRightInset: Double = 22 // 우측 페이드 안쪽까지 선택 칩을 노출

    /// 완료 종목만 접고, 이미 보이는 미완료 종목은 자리를 유지한다.
    /// leadingChipMinX 는 첫 미완료 칩(완료 종목을 직접 선택한 경우 그 칩)의 콘텐츠 좌표.
    /// 선택 칩이 잘릴 때만 현재 오프셋에서 최소한 이동하며 우측 페이드도 피한다.
    /// 현재 칩이 없으면(전 종목 완료) 완료 목록 선두로 복귀한다.
    public static func railScrollTarget(states: [GymRailState],
                                        currentChipMinX: Double,
                                        currentChipMaxX: Double,
                                        leadingChipMinX: Double,
                                        scrollOffset: Double = 0,
                                        viewportWidth: Double) -> GymRailScroll? {
        guard !states.isEmpty else { return nil }
        guard let idx = states.firstIndex(of: .current) else { return .leading }
        let w = currentChipMaxX - currentChipMinX
        guard w > 0, viewportWidth > w else { return .anchored(idx: idx, anchorX: 0) }
        let base = max(0, leadingChipMinX - railLeftInset)
        let rightInset = min(railRightInset, viewportWidth - w)
        let lower = max(base, currentChipMaxX + rightInset - viewportWidth)
        let upper = max(base, currentChipMinX - railLeftInset)
        let offset = max(lower, min(scrollOffset, upper))
        guard offset > 0 else { return .leading }
        // scrollLeft = minX + a·w − a·vpW → a = (minX − scrollLeft) / (vpW − w).
        return .anchored(idx: idx, anchorX: (currentChipMinX - offset) / (viewportWidth - w))
    }

    /// 완료 종목을 접는 데 필요한 여백만 채운다. 미완료 앞부분을 숨기는 빈 공간은 만들지 않는다.
    /// 마지막 선택 칩도 우측 페이드를 피할 수 있도록 최소 여백을 둔다.
    public static func railTrailingSpacer(hasCurrent: Bool,
                                          leadingChipMinX: Double,
                                          chipsMaxX: Double,
                                          viewportWidth: Double) -> Double {
        guard hasCurrent, chipsMaxX > 0, viewportWidth > 0 else { return 0 }
        return max(railRightInset, (viewportWidth - railLeftInset) - (chipsMaxX - leadingChipMinX))
    }

    // MARK: - 칼로리 추정 (spec §7-3: MET × 체중 × 시간(시) × 1.05)

    /// 블록별 집계 입력 — met · done 세트 수(근력 시간 배분 가중치) · 유산소 입력 시간(초)
    /// · 유산소 입력 칼로리(콘솔 값 — 있으면 MET 추정 대신 그대로 쓴다, 설계 2026-08-10 §3).
    public struct GymCalorieEntry: Sendable {
        public let met: Double
        public let doneSets: Int
        public let cardioSeconds: Double
        public let enteredKcal: Double?
        public init(met: Double, doneSets: Int, cardioSeconds: Double, enteredKcal: Double? = nil) {
            self.met = met; self.doneSets = doneSets; self.cardioSeconds = cardioSeconds
            self.enteredKcal = enteredKcal
        }
    }

    /// 구 구현('전 블록 균등 시간 배분')의 세 가지 부정확을 바로잡는다 (실기기 검토 2026-08-02):
    /// ① 유산소는 입력된 실제 시간을 쓴다 (균등 배분이 유산소 시간을 뭉갬)
    /// ② 근력은 (경과 − 유산소) 시간을 done 세트 수 비례로 배분
    /// ③ done 0 인 블록(추가만 하고 안 함)은 시간 배정 없음
    public static func estimateCalories(entries: [GymCalorieEntry], bodyKg: Double,
                                        elapsedMin: Int) -> Int {
        let cardioHr = entries.reduce(0.0) { $0 + $1.cardioSeconds } / 3600
        // 유산소 — 입력 kcal 우선(콘솔 실측), 없으면 MET 추정 fallback (설계 §3)
        var kcal = entries.reduce(0.0) {
            $0 + ($1.enteredKcal ?? $1.met * bodyKg * ($1.cardioSeconds / 3600) * 1.05)
        }
        let strengthHr = max(0, Double(elapsedMin) / 60 - cardioHr)
        let totalSets = entries.reduce(0) { $0 + $1.doneSets }
        if strengthHr > 0, totalSets > 0 {
            for e in entries where e.doneSets > 0 {
                kcal += e.met * bodyKg * strengthHr * (Double(e.doneSets) / Double(totalSets)) * 1.05
            }
        }
        return Int(kcal.rounded())
    }

    /// 종목 볼륨 링 중앙 % 글꼴 (pt). 시안 #6b 676행 미돌파 15/10 · 693행 돌파 13.5/9.5.
    /// 돌파 시 3자리(`107%`)가 되므로 시안이 한 단계 축소한다.
    public static func exRingPctFont(isOver: Bool) -> (num: Double, unit: Double) {
        isOver ? (num: 13.5, unit: 9.5) : (num: 15, unit: 10)
    }

    // MARK: - 세트바 표시 (resolveDotDisplay + formatSetSegment)

    // done/current 는 실값, 미입력 preview 는 ① 직전 세션 같은 세트번호 → (직전 세션 없을 때만)
    // ② 이번 세션 직전 세트 → ③ sets[i] 자체 preset → '—'.
    public static func dotDisplay(sets: [GymSet], i: Int, cur: Int,
                                  prevSessionSets: [GymSet]?, kind: GymCardKind) -> GymDotDisplay {
        let bw = kind == .bodyweight
        func hasVal(_ s: GymSet?) -> Bool {
            guard let s else { return false }
            return s.reps != nil && (bw || s.weight != nil)
        }
        func meaningful(_ s: GymSet?) -> Bool { hasVal(s) && (s?.reps ?? 0) > 0 }
        func seg(_ s: GymSet, preview: Bool) -> GymDotDisplay {
            bw ? GymDotDisplay(top: "\(s.reps ?? 0)", bottom: "회", isPreview: preview)
               : GymDotDisplay(top: num(s.weight ?? 0), bottom: "×\(s.reps ?? 0)", isPreview: preview)
        }
        func dash(_ preview: Bool) -> GymDotDisplay { GymDotDisplay(top: "—", bottom: "", isPreview: preview) }

        let set: GymSet? = sets.indices.contains(i) ? sets[i] : nil
        if i == cur {
            if let set, hasVal(set) { return seg(set, preview: false) }
            return dash(false)
        }
        if let set, set.done, hasVal(set) { return seg(set, preview: false) }
        // ① 직전 세션 같은 세트번호 — 직전 세션이 존재하면 그 값만 (없는 세트번호는 '—').
        if let prev = prevSessionSets, !prev.isEmpty {
            if prev.indices.contains(i), hasVal(prev[i]) { return seg(prev[i], preview: true) }
            return dash(true)
        }
        // ② 이번 세션 직전 세트 (done 또는 현재 세트 값) — 첫 운동일 때만.
        var j = i - 1
        while j >= 0 {
            let s = sets[j]
            if meaningful(s), s.done || j == cur { return seg(s, preview: true) }
            j -= 1
        }
        // ③ sets[i] 자체 preset
        if let set, hasVal(set) { return seg(set, preview: true) }
        return dash(true)
    }

    // MARK: - 세션 마감 (finalizeActiveSession 정합 — §7-1·§8)

    // done 세트만 보존 + 빈 블록 제거 + totalVolume/durationMin(최소 1)/completed.
    // date 는 세션 생성일 유지 (PWA 정합 — 지난 밤 넘긴 세션도 시작일 기록).
    public static func finalize(_ session: GymSession, endTime: Int64) -> GymSession {
        var s = session
        s.blocks = s.blocks
            .map { b -> GymBlock in var x = b; x.sets = withoutCardioTimers(x.sets.filter(\.done)); return x }
            .filter { !($0.type == "single" && $0.sets.isEmpty) }
        s.totalVolume = s.blocks.reduce(0.0) { $0 + $1.sets.reduce(0.0) { $0 + $1.externalVolume } }
        s.endTime = endTime
        s.activityAt = nil
        let start = s.startTime ?? endTime
        s.durationMin = max(1, Int((Double(endTime - start) / 60_000).rounded()))
        // 귀속일 = 실제 운동 시각(startTime = 첫 종목 추가 순간, 없으면 endTime) 의 KST 날짜.
        // 세션 생성일을 그대로 쓰면, 전날 만들어져 방치된 활성 세션을 오늘 재사용할 때
        // (startSession 은 active 세션이 있으면 그대로 씀) 오늘 운동이 어제로 기록된다.
        s.date = GymWeightLogic.isoFmt.string(from: Date(timeIntervalSince1970: Double(start) / 1000))
        s.status = .completed
        return s
    }

    // 마지막 활동 시각 — 세트를 만진 시각·블록 완료·시작 중 가장 늦은 것 (§8 sweep — duration 과대계산 방지).
    // 블록 완료만 보면, 종목 완료를 안 누른 세션은 끝이 시작과 같아져 1분 운동으로 남았다.
    public static func lastActivityMillis(_ session: GymSession) -> Int64 {
        let finished = session.blocks.compactMap(\.finishedAt).max().map { Int64($0) }
        return max(finished ?? 0, session.activityAt ?? 0, session.startTime ?? 0)
    }

    /// 지난 날짜 세션이 아직 진행 중인가 — 자정을 넘겨 운동하는 중이면 3시간 안에 만진 흔적이 있다.
    public static func isStillWorkingOut(_ session: GymSession, now: Double) -> Bool {
        guard !session.blocks.isEmpty else { return false }
        return isCardioRunning(session, now: now)
            || (0..<(3 * 3_600_000)).contains(now - Double(lastActivityMillis(session)))
    }

    // MARK: - 유산소 페이스 (spec §6-4) — "9:23/km". 시간·거리 둘 다 있어야 표시.

    public static func paceText(durationSec: Double?, distanceKm: Double?) -> String? {
        guard let d = durationSec, d > 0, let km = distanceKm, km > 0 else { return nil }
        let pace = d / km
        let mm = Int(pace / 60)
        let ss = Int((pace.truncatingRemainder(dividingBy: 60)).rounded())
        return String(format: "%d:%02d/km", mm, ss)
    }
}
