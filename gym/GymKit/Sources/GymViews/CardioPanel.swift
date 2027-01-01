import SwiftUI
import GymCore

// 유산소 카드 — 확정 시안 7a / 작업지시서 2026-08-18 (`specs/2026-08-18-cardio-input-design.md`).
//
// 운동 시간(분)만 입력한다. 왼쪽 스와이프는 저장, 오른쪽은 되돌리기다.
// 카드가 나오면 타이머가 저절로 돈다 (시안 A, 2026-12-30). 1분이 지나면 큰 숫자가 타이머를 따라가고
// 입력 없이 밀면 그 시간이 저장된다. 1분 전에는 직전 기록의 시간이 저장된다. 직접 넣은 값이 늘 우선이다.
//
// 집계는 **이 종목만** (트레드밀 카드는 트레드밀 기록만). 홈 유산소 행(전 종목 합산)과 수치가
// 달라지는 것은 의도된 것이다 (§5).
struct CardioPanel: View {
    let history: [GymSession]
    let set: GymSet?              // 히어로가 읽는 현재 세트
    let exerciseId: String
    let locked: Bool
    var onKeypad: (() -> Void)? = nil
    var onSetValue: ((Double) -> Void)? = nil
    var onCommit: (() -> Bool)? = nil     // 좌 스와이프 저장 — false 면 저장할 값이 없다
    var onRevert: (() -> Void)? = nil     // 우 스와이프 되돌리기

    private let metric = GymCardioMetric.duration
    @State private var dragX: CGFloat = 0
    @State private var dragging = false
    @GestureState private var gestureActive = false
    @State private var flash = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var prevRun: GymSessionLogic.GymCardioRun? {
        GymSessionLogic.recentCardioRuns(history: history, exerciseId: exerciseId, limit: 1).last
    }

    var body: some View {
        GeometryReader { geo in
            let L = GymCardioLayout(cardWidth: geo.size.width)   // §6-1 치수는 기기 폭에서 유도
            // 이번 주 합계는 SessionScreen 이 이 패널 위에 그리는 이번 주 원 모듈로 옮겼다 (2026-09-28).
            VStack(spacing: 0) {
                gestureArea(L)
            }
            .padding(.horizontal, GymCardioLayout.horizontalPadding)
            .padding(.top, 20)
            .frame(width: geo.size.width, height: geo.size.height, alignment: .top)
        }
        .accessibilityIdentifier("cardio-card")
        .onChange(of: gestureActive) { _, active in
            guard !active, dragging else { return }
            dragging = false
            withAnimation(.easeOut(duration: 0.18)) { dragX = 0 }
        }
        .onChange(of: exerciseId) { _, _ in
            dragging = false
            dragX = 0
        }
        .onDisappear {
            dragging = false
            dragX = 0
        }
    }

    // MARK: - 제스처 영역 — 좌우 여백 탭 = ±1분, 숫자 탭 = 키패드, 수평 드래그 = 저장/되돌리기

    private func gestureArea(_ L: GymCardioLayout) -> some View {
        let revealP = GymSwipeMath.revealProgress(Double(dragX))
        return ZStack {
            HStack(spacing: 0) {
                stepZone(-1).frame(width: L.tapZone)
                Spacer(minLength: 0)
                stepZone(1).frame(width: L.tapZone)
            }
            VStack(spacing: 0) {
                Spacer(minLength: 0)
                // 초마다 다시 읽는다. 박자를 시작 시각에 맞춰 1초가 찬 순간에 바뀐다.
                TimelineView(.periodic(from: timerAnchor, by: 1)) { ctx in
                    heroCell(W: L.contentWidth, now: ctx.date)
                }
                .offset(x: dragX)
                Spacer(minLength: 0)
            }
        }
        .frame(maxHeight: .infinity)
        .contentShape(Rectangle())
        // "저장" 칩 비례 노출 — 근력 히어로의 완료 칩(complete-reveal)과 같은 모양·진행도
        .overlay(alignment: .trailing) {
            HStack(spacing: 7) {
                Image(systemName: "checkmark").font(.system(size: 12, weight: .bold))
                Text("저장").font(.sans(13, 600))
            }
            .foregroundStyle(GY.crailDeep)
            .padding(.init(top: 7, leading: 11, bottom: 7, trailing: 14))
            .background(GY.crailSoft, in: Capsule())
            .overlay(Capsule().strokeBorder(GY.crailBase, lineWidth: 1))
            .opacity(revealP)
            .scaleEffect(0.9 + CGFloat(revealP) * 0.1)
            .offset(x: (1 - CGFloat(revealP)) * 14)
            .allowsHitTesting(false)
            .accessibilityIdentifier("cardio-save-reveal")
        }
        .gesture(
            DragGesture(minimumDistance: GymCardioLayout.dragSlop)
                .updating($gestureActive) { _, active, _ in active = true }
                .onChanged { v in
                    guard !locked else { return }
                    let dx = Double(v.translation.width), dy = Double(v.translation.height)
                    if !dragging {
                        guard GymSwipeMath.engaged(dx: dx, dy: dy) else { return }
                        dragging = true
                    }
                    dragX = CGFloat(GymSwipeMath.heroTranslate(dx))
                }
                .onEnded { v in
                    let was = dragging
                    dragging = false
                    if was {
                        switch GymSwipeMath.endAction(dx: Double(v.translation.width),
                                                      dy: Double(v.translation.height)) {
                        case .commit: _ = onCommit?()
                        case .revert: onRevert?()
                        case .tap, .springBack: break
                        }
                    }
                    withAnimation(.easeOut(duration: 0.18)) { dragX = 0 }
                }
        )
    }

    private func stepZone(_ dir: Int) -> some View {
        Color.clear.contentShape(Rectangle())
            .onTapGesture { step(dir) }
            .accessibilityIdentifier(dir > 0 ? "cardio-inc" : "cardio-dec")
    }

    // 증감 — 화면에 보이는 값(입력 · 타이머 · 직전 러닝) ± 1분, 하한 0. 쓰기는 호출부가 applyCardio 로 넘긴다 (§5-1).
    private func step(_ dir: Int) {
        guard !locked else { return }
        onSetValue?(metric.stepped(from: minutes(reading(at: Date())), dir: dir))
        flash = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { flash = false }
    }

    // MARK: - 히어로

    private func heroCell(W: CGFloat, now: Date) -> some View {
        let d = display(at: now)
        let size = heroFontSize(d.text, unit: metric.unit, W: W)
        return VStack(spacing: 0) {
            // 저장되면 라벨이 pine + 체크 — 레일 완료 칩과 같은 글리프 (2026-09-28 §6-2). 문구는 그대로.
            HStack(spacing: 5) {
                if d.source == .saved {
                    CheckGlyph().stroke(GY.pine, style: CheckGlyph.stroke(11)).frame(width: 11, height: 11)
                }
                Text(Self.heroLabel(metric, source: d.source)).font(.sans(12, 600)).tracking(1.2)
                    .foregroundStyle(Self.labelColor(d.source))
                    .lineLimit(1)
            }
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(d.text).font(.mono(size, 300)).tracking(-0.05 * size)
                    .foregroundStyle(d.color)
                    .accessibilityIdentifier("cardio-hero-\(metric.rawValue)")
                Text(metric.unit).font(.sans(15, 500)).foregroundStyle(Color(oklch: 0.74, 0.006, 60))
            }
            .padding(.top, 12)
            .opacity(flash ? 0.45 : 1)
            .contentShape(Rectangle())
            .onTapGesture { if !locked { onKeypad?() } }
            // 타이머와 직전 대비 칩은 숫자 행 아래 같은 자리를 번갈아 쓴다. VStack 에 넣으면 저장 순간
            // 높이가 바뀌어 히어로 전체가 튄다 (§6-3). 겹쳐 두므로 레이아웃 높이는 바뀌지 않는다.
            // alignmentGuide 는 `if` 블록 바깥에 건다 — 안쪽 뷰에 걸면 SwiftUI 가 무시하고 하단 정렬로
            // 둔다 (2026-09-29 실측, lessons/swiftui-alignment-guide-in-conditional.md).
            .overlay(alignment: .bottom) {
                ZStack {
                    if let sec = timerSeconds(at: now) {
                        timerRow(sec).transition(.opacity)
                    } else if let chip = renewChip(d) {
                        HStack(alignment: .firstTextBaseline, spacing: 3) {
                            if let v = chip.value { Text(v).font(.mono(11.5, 700)) }
                            Text(chip.label).font(.sans(10.5, 600))
                        }
                        .foregroundStyle(GY.pine)
                        .padding(.horizontal, 9).padding(.vertical, 3)
                        .background(GY.ghostTint, in: Capsule())
                        .transition(.opacity)
                    }
                }
                .frame(height: 28)
                .animation(reduceMotion || GymSnapshot.isActive ? nil : .easeOut(duration: 0.18),
                           value: d.source == .saved)
                .alignmentGuide(.bottom) { $0[.top] - 10 }
                .allowsHitTesting(false)
            }
        }
        .frame(width: W)
    }

    // 맨 위 전체 운동 시간(18pt 잉크 · crail 점)과 색·크기로 구별한다. 유산소 색은 teal/pine.
    // 글꼴이 고정폭 숫자라 초가 바뀌어도 폭이 흔들리지 않는다.
    private func timerRow(_ sec: Int) -> some View {
        HStack(spacing: 8) {
            Circle().fill(GY.teal).frame(width: 7, height: 7)
            Text(GymSessionLogic.clockText(seconds: sec)).font(.mono(22, 500)).foregroundStyle(GY.pine)
        }
        .lineLimit(1).fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("유산소 타이머")
        .accessibilityValue(Self.spokenTime(sec))
        .accessibilityAddTraits([.isStaticText, .updatesFrequently])
    }

    static func spokenTime(_ sec: Int) -> String {
        let h = sec / 3600, m = (sec % 3600) / 60, s = sec % 60
        return [h > 0 ? "\(h)시간" : nil, h > 0 || m > 0 ? "\(m)분" : nil, "\(s)초"]
            .compactMap { $0 }.joined(separator: " ")
    }

    /// 값+단위가 넘치면 단계 축소 100 → 88 → 76 (§6-1). 줄바꿈·생략 없음.
    /// 임계는 콘텐츠 폭 W — 규칙의 목적이 넘침 방어라서다 (탭 영역을 빼면 두 자리 값도 줄어든다).
    private func heroFontSize(_ text: String, unit: String, W: CGFloat) -> CGFloat {
        for s in [CGFloat(100), 88, 76] {
            let digits = GymMonoFont.width(text, size: s, weight: 300) - 0.05 * s * CGFloat(max(0, text.count - 1))
            if digits + 6 + CGFloat(unit.count) * 8.5 <= W { return s }
        }
        return 76
    }

    // MARK: - 표시값

    typealias HeroSource = GymSessionLogic.CardioReading.Source

    /// 숫자의 값과 출처 — 저장·키패드와 같은 규칙을 읽어 화면과 저장값이 갈리지 않는다.
    /// 출처는 라벨이 밝혀 고스트를 이번 기록으로 오인하는 것을 막는다.
    /// 시간 없는 과거 거리 기록은 0분 프리필로 쓰지 않는다.
    private func reading(at now: Date) -> GymSessionLogic.CardioReading {
        GymSessionLogic.cardioReading(self.set, refDurationSec: prevRun?.durationSec,
                                      now: now.timeIntervalSince1970 * 1000)
    }
    private func minutes(_ r: GymSessionLogic.CardioReading) -> Double { (r.seconds / 60).rounded() }

    /// 저장됨·입력값(ink1) > 타이머(ink3 — 재는 중이지만 뛰면서 읽힌다) > 직전 기록·"0"(ink4).
    private func display(at now: Date) -> (text: String, color: Color, source: HeroSource, value: Double) {
        let r = reading(at: now), v = minutes(r)
        let color: Color = switch r.source {
        case .saved, .entered: locked ? GY.ink4 : GY.ink1
        case .timer: GY.ink3
        case .previous, .empty: GY.ink4
        }
        return (metric.format(v), color, r.source, v)
    }

    /// 돌고 있는 타이머의 초. 저장했거나 완료한 카드에는 없다.
    private func timerSeconds(at now: Date) -> Int? {
        guard !locked, let s = self.set, !s.done, let t = s.timer else { return nil }
        return t.elapsedSec(now: now.timeIntervalSince1970 * 1000)
    }
    /// 0초였을 시각 — 이 박자로 초가 바뀐다.
    private var timerAnchor: Date {
        guard let t = self.set?.timer, let st = t.startedAt else { return Date(timeIntervalSince1970: 0) }
        return Date(timeIntervalSince1970: (st - t.bankedMs) / 1000)
    }

    /// 저장 시간 − 직전 기록 시간. 늘었으면 "+2분 갱신", 같으면 "직전과 동률",
    /// 줄었으면 칩 없음. 저장 전이거나 직전 기록이 없으면 칩 없음.
    private func renewChip(_ d: (text: String, color: Color, source: HeroSource, value: Double))
        -> (value: String?, label: String)? {
        guard d.source == .saved, let ref = prevRun?.durationSec, ref > 0 else { return nil }
        let delta = d.value - (ref / 60).rounded()
        if delta > 0 { return ("+\(metric.format(delta))\(metric.unit)", "갱신") }
        if delta == 0 { return (nil, "직전과 동률") }
        return nil
    }

    private static func labelColor(_ source: HeroSource) -> Color {
        switch source {
        case .saved: GY.pine
        case .timer: GY.ink3
        case .entered, .previous, .empty: Color(oklch: 0.70, 0.006, 60)
        }
    }

    /// 고스트 숫자는 회색이라는 것만으로는 이번 기록과 구별되지 않는다 — 값을 넣지 않고 넘어가
    /// 기록이 비는 사고가 있었다 (2026-09-10 실데이터 8/21·9/8). 라벨로 밝힌다.
    static func heroLabel(_ m: GymCardioMetric, source: HeroSource) -> String {
        switch source {
        case .saved:   "\(m.label) · 저장됨"
        case .entered: m.label
        case .timer:   "\(m.label) · 타이머"
        case .previous: "\(m.label) · 직전 기록"
        case .empty:   "\(m.label) · 미입력"
        }
    }
}
