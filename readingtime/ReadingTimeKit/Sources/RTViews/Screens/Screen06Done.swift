import SwiftUI

// v8 06 세션 완료 — 스펙: frames/06.html (모션 종료 상태 = 타임라인 완료 프레임)
// userData 주입 시 오늘 카드·원장(시작/종료/일시정지)·책 칩 실데이터 (init 스냅샷)
public struct Screen06Done: View {
    struct Live {
        let bookTitle: String
        let dayTitle: String       // "오늘의 리딩타임" — 어제 끝난 세션을 오늘 저장하면 "8월 27일의 리딩타임"
        let todayMin: Int          // 저장될 날의 저장 전 누적(분)
        let todayAfterMin: Int     // 저장 뒤 누적(분) — 초를 더한 뒤 나눈다. 분끼리 더하면 저장 뒤 홈보다 1분 적을 수 있다
        let startHM: String
        let endHM: String
        let pauseLabel: String     // "2회 · 3분"
        let baseFrac: CGFloat      // 진행바 기존 구간 (axisHours 기준)
        let addFrac: CGFloat       // 이번 세션 구간
        let axisHours: Int         // 축 오른쪽 끝 (시간)
    }

    /// 오늘 막대 축 — 1시간 단위로 늘린다. 1시간에 고정하면 1시간 넘게 읽은 날 기존 구간이 막대를 다 채워
    /// 이번 세션 구간이 0 이 된다(2026-11-08 검토).
    static func barScale(todaySeconds: Int, sessionSeconds: Int) -> (hours: Int, base: CGFloat, add: CGFloat) {
        let hours = max(1, (todaySeconds + sessionSeconds + 3599) / 3600)
        let span = Double(hours * 3600)
        return (hours, CGFloat(Double(todaySeconds) / span), CGFloat(Double(sessionSeconds) / span))
    }

    var model: RTAppModel?
    private let elapsed: Int
    private let isFlip: Bool
    let live: Live?                            // 테스트 핀(원장·저장될 날)
    @State private var confirmDelete = false   // 파괴적 액션 확인 뎁스 (2026-07-04 피드백)
    @State private var confirmShort = false    // 1분 미만 세션 — 저장할지 묻는다

    public init(model: RTAppModel? = nil) {
        self.model = model
        self.elapsed = model?.session?.elapsed ?? RTAppModel.demoElapsed
        self.isFlip = model.map { $0.session?.mode != .tap } ?? true
        if let m = model, m.userData != nil, let s = m.session {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US_POSIX")
            f.dateFormat = "HH:mm"
            // 끝난 시각 = 마지막으로 읽은 시각(저장 시각과 같은 값). 지금 시각을 쓰면 밤에 멈추고 아침에 끝낸 세션이
            // '종료 08:00 · 일시정지 570분' 으로 보였다 (2026-12-25 점검).
            let cal = Calendar(identifier: .gregorian)
            let end = s.stoppedAt ?? m.now()
            let isToday = cal.isDate(end, inSameDayAs: m.now())
            let today = m.secondsRead(on: end)
            let pausedSec = max(0, Int(end.timeIntervalSince(s.startedAt)) - s.elapsed)
            // 기록 중에 끝냈다 '이어 읽기' 로 돌아간 사이처럼 횟수에 안 잡힌 쉼도 있다 — 시작·종료·읽은 시간과 합이 맞게
            let pauses = max(s.pauseCount, pausedSec >= 60 ? 1 : 0)
            let scale = Self.barScale(todaySeconds: today, sessionSeconds: s.elapsed)
            self.live = Live(
                bookTitle: m.sessionBook?.title ?? m.currentBook?.title ?? "기록",
                dayTitle: isToday ? "오늘의 리딩타임"
                    : "\(cal.component(.month, from: end))월 \(cal.component(.day, from: end))일의 리딩타임",
                todayMin: today / 60,
                todayAfterMin: (today + s.elapsed) / 60,
                startHM: f.string(from: s.startedAt),
                endHM: f.string(from: end),
                pauseLabel: pauses > 0 ? "\(pauses)회 · \(pausedSec / 60)분" : "없음",
                baseFrac: scale.base,
                addFrac: scale.add,
                axisHours: scale.hours)
        } else {
            self.live = nil
        }
    }

    var minutes: Int { elapsed / 60 }
    var seconds: Int { elapsed % 60 }

    public var body: some View {
        ZStack(alignment: .top) {
            RT.paper
            VStack(spacing: 0) {
                ZStack {
                    Circle().stroke(Color(hex: 0x3A5C4B, alpha: 0.4), lineWidth: 1.5)
                        .frame(width: 116, height: 116) // inset -14 정지 프레임
                        .rtRippleLoop(duration: 2.8, delay: 0.5)
                    Circle().fill(RT.ctaGrad(CGSize(width: 88, height: 88)))
                        .frame(width: 88, height: 88)
                        .shadow(color: Color(hex: 0x26413A, alpha: 0.45), radius: 11, x: 0, y: 14)
                        .overlay(
                            RTIcon(RTIconPath.check, size: 38, stroke: RT.ctaText, lineWidth: 2.6)
                                .rtFadeIn(delay: 0.35, duration: 0.7)   // v5Draw 근사
                        )
                        .rtPop(duration: 0.45)
                }
                .frame(width: 88, height: 88)
                // 저장 전이다 — "기록됐어요" 는 저장된 것처럼 읽혔다(2026-11-08 검토). 저장은 아래 '저장하기'.
                Text("이만큼 읽었어요").font(.sans(14, 700)).foregroundColor(RT.muted)
                    .padding(.top, 20)
                    .rtEntrance(delay: 0.5, duration: 0.6)
                Text("\(minutes):\(String(format: "%02d", seconds))")
                    .font(.mono(52, 700)).tracking(52 * -0.04)
                    .foregroundColor(RT.ink).padding(.top, 8)
                    .rtEntrance(delay: 0.65, duration: 0.6)
                HStack(spacing: 7) {
                    HStack(spacing: 6) {
                        if isFlip {
                            FlipIcon(size: 12, color: RT.green, lineWidth: 2)
                            Text("엎기 · 자동").font(.sans(11.5, 600)).foregroundColor(RT.green)
                        } else {
                            TapIcon(size: 12, color: RT.green)
                            Text("탭").font(.sans(11.5, 600)).foregroundColor(RT.green)
                        }
                    }
                    .padding(EdgeInsets(top: 5, leading: 12, bottom: 5, trailing: 12))
                    .background(Capsule().fill(RT.greenTint))
                    Text(live?.bookTitle ?? "몰입").font(.sans(11.5, 600)).foregroundColor(RT.body)
                        .lineLimit(1)
                        .padding(EdgeInsets(top: 5, leading: 12, bottom: 5, trailing: 12))
                        .background(Capsule().fill(RT.segBg))
                }
                .padding(.top, 14)
                .rtEntrance(delay: 0.8, duration: 0.6)
            }
            .frame(maxWidth: .infinity)
            .padding(.top, 112)
            VStack(spacing: 13) {
                todayCard
                ledger
            }
            .padding(.horizontal, 24)
            .padding(.top, 406)
            VStack(spacing: 0) {
                Spacer()
                ctaRow
                Text("이 기록 삭제").font(.sans(12.5, 600)).foregroundColor(Color(hex: 0xB56A55))
                    .padding(.top, 12)
                    .contentShape(Rectangle())
                    .onTapGesture { confirmDelete = true }
                    // alert(중앙 배치)이어야 취소가 렌더된다 — lessons/swiftui-confirmation-dialog-scaled-shell.md
                    .alert("이 기록을 삭제할까요?", isPresented: $confirmDelete) {
                        Button("삭제", role: .destructive) { model?.deleteSession() }
                        Button("취소", role: .cancel) {}
                    } message: {
                        Text("이번 세션 기록이 저장되지 않고 사라집니다.")
                    }
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 36)
        }
        .frame(width: 390, height: 844)
    }

    /// 저장하기(주) + 이어 읽기(보조) — 08 상세 CTA 행과 같은 1.6 : 1. 이어 읽기 = 실수로 끝냈을 때
    /// 저장하지 않고 일시정지 상태로 타이머에 돌아간다(2026-11-08 검토).
    var ctaRow: some View {
        GeometryReader { row in
            let mainW = (row.size.width - 9) * 1.6 / 2.6
            HStack(spacing: 9) {
                RTCTAPlain("저장하기")
                    .frame(width: mainW)
                    .contentShape(Rectangle())
                    .onTapGesture {
                        if model?.sessionUnderOneMinute == true { confirmShort = true } else { model?.saveSession() }
                    }
                    .accessibilityIdentifier("done.save")
                    .alert("1분이 안 되는 기록이에요", isPresented: $confirmShort) {
                        Button("저장하지 않기", role: .destructive) { model?.deleteSession() }
                        Button("저장하기") { model?.saveSession() }
                        Button("취소", role: .cancel) {}
                    } message: {
                        Text("1분 미만은 읽은 날과 마지막 기록에 포함되지 않아요.")
                    }
                HStack(spacing: 6) {
                    RTIcon(RTIconPath.play, size: 13, fill: RT.green)
                    Text("이어 읽기").font(.sans(13.5, 700)).foregroundColor(Color(hex: 0x4A5A44))
                }
                .frame(maxWidth: .infinity)
                .frame(height: 54)
                .background(RoundedRectangle(cornerRadius: 16).fill(RT.surface))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(Color(hex: 0xE5DFCD), lineWidth: 1))
                .contentShape(Rectangle())
                .onTapGesture { model?.resumeFromDone() }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isButton)
                .accessibilityIdentifier("done.resume")
            }
        }
        .frame(height: 54)
    }

    var todayCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                Text(live?.dayTitle ?? "오늘의 리딩타임").font(.sans(14, 800)).foregroundColor(RT.ink)
                Spacer()
                (Text("\(live?.todayMin ?? 32)분 → ").foregroundColor(RT.faintText)
                    + Text("\(live?.todayAfterMin ?? 32 + minutes)분").fontWeight(.bold).foregroundColor(RT.green))
                    .font(.mono(12, 500))
            }
            bar.padding(.top, 28)
            HStack {
                Text("0분").font(.mono(10, 400)).foregroundColor(RT.faintText)
                Spacer()
                Text("\(live?.axisHours ?? 1)시간").font(.mono(10, 400)).foregroundColor(RT.faintText)
            }
            .padding(.top, 12)
        }
        .padding(EdgeInsets(top: 18, leading: 18, bottom: 20, trailing: 18))
        .background(RT.surface)
        .clipShape(RoundedRectangle(cornerRadius: 20))
        .overlay(RoundedRectangle(cornerRadius: 20).stroke(RT.hair, lineWidth: 1))
        .shadow(color: Color(hex: 0x16140F, alpha: 0.03), radius: 1, x: 0, y: 1)
        .shadow(color: Color(hex: 0x16140F, alpha: 0.15), radius: 5, x: 0, y: 7) // 0 14 30 -22 근사
    }

    var bar: some View {
        GeometryReader { geo in
            let w = geo.size.width
            let base = live?.baseFrac ?? 0.36
            let add = live?.addFrac ?? 0.29
            ZStack(alignment: .topLeading) {
                Capsule().fill(Color(hex: 0xECE5D2)).frame(height: 12)
                UnevenRoundedRectangle(topLeadingRadius: 99, bottomLeadingRadius: 99)
                    .fill(Color(hex: 0x3A5C4B))
                    .frame(width: w * base, height: 12)
                UnevenRoundedRectangle(bottomTrailingRadius: 99, topTrailingRadius: 99)
                    .fill(Color(hex: 0x729A80))
                    .frame(width: w * add, height: 12)
                    .offset(x: w * base)
                    .rtSweep(delay: 1.2, duration: 1.1)
                Text("+\(minutes)분").font(.mono(11, 600)).foregroundColor(RT.ctaText)
                    .padding(EdgeInsets(top: 3, leading: 9, bottom: 3, trailing: 9))
                    .background(RoundedRectangle(cornerRadius: 8).fill(RT.ink))
                    .fixedSize()
                    .rtDrop(delay: 1.9)
                    .position(x: w * 0.5, y: -27 + 10.5) // top -27, 칩 h≈21 의 중심
            }
        }
        .frame(height: 12)
    }

    var ledger: some View {
        VStack(spacing: 0) {
            row("시작", live?.startHM ?? "14:14", divider: true)
            row("종료", live?.endHM ?? "14:40", divider: true)
            row("일시정지", live?.pauseLabel ?? "2회 · 3분", divider: false)
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 6)
        .background(RT.surface)
        .clipShape(RoundedRectangle(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).stroke(RT.hair, lineWidth: 1))
    }

    func row(_ label: String, _ value: String, divider: Bool) -> some View {
        VStack(spacing: 0) {
            HStack {
                Text(label).font(.sans(12.5, 500)).foregroundColor(RT.muted)
                Spacer()
                Text(value).font(.mono(12.5, 600)).foregroundColor(RT.ink)
            }
            .padding(.vertical, 10)
            if divider { Rectangle().fill(Color(hex: 0xF0EAD9)).frame(height: 1) }
        }
    }
}

// 아이콘 없는 그린 CTA (06 저장하기 등)
public struct RTCTAPlain: View {
    let label: String
    public init(_ label: String) { self.label = label }
    public var body: some View {
        GeometryReader { geo in
            Text(label).font(.sans(16, 800)).foregroundColor(RT.ctaText)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(RT.ctaGrad(geo.size))
                .clipShape(RoundedRectangle(cornerRadius: 16))
                .shadow(color: Color(hex: 0x26413A, alpha: 0.38), radius: 9, x: 0, y: 12)
        }
        .frame(height: 54)
    }
}
