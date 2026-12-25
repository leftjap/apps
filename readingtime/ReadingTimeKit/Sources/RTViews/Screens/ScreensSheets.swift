import SwiftUI

// v8 바텀시트 — 스펙: frames/07·09·13.html. rtshot 은 베이스 화면 + 딤 + 시트 합성.

/// 시트 닫기 동작 — RTRootView 가 넣는다. 손잡이를 끌어내려 닫을 때 쓴다(헤드리스 렌더엔 없음).
public struct RTSheetDismissKey: EnvironmentKey { public static let defaultValue: (() -> Void)? = nil }
public extension EnvironmentValues {
    var rtSheetDismiss: (() -> Void)? {
        get { self[RTSheetDismissKey.self] }
        set { self[RTSheetDismissKey.self] = newValue }
    }
}

// 시트 셸 (bottom-anchored, r26 top, v8Up 종료 상태)
struct SheetShell<Content: View>: View {
    var topPadding: CGFloat = 12
    @ViewBuilder var content: () -> Content
    @Environment(\.rtSheetDismiss) private var dismiss
    /// 손잡이 끌어내리기 — 손잡이가 있는데 끌리지 않았다(2026-11-08 검토). 목록·휠과 겹치지 않게 손잡이 줄(위 32pt)에서만 받는다.
    @State private var dragY: CGFloat = 0
    @GestureState private var dragging = false

    var body: some View {
        VStack {
            Spacer(minLength: 0)
            VStack(spacing: 0) {
                RoundedRectangle(cornerRadius: 99).fill(Color(hex: 0xE2DCCB))
                    .frame(width: 40, height: 4)
                    .padding(.bottom, 16)
                content()
            }
            .padding(EdgeInsets(top: topPadding, leading: 26, bottom: 30, trailing: 26))
            .frame(maxWidth: .infinity)
            .background(
                UnevenRoundedRectangle(topLeadingRadius: 26, topTrailingRadius: 26)
                    .fill(RT.sheet)
                    .shadow(color: Color(hex: 0x14100A, alpha: 0.4), radius: 24, x: 0, y: -20)
            )
            .overlay(alignment: .top) {
                if let dismiss {
                    Color.clear
                        .frame(height: topPadding + 20)
                        .contentShape(Rectangle())
                        .gesture(DragGesture(minimumDistance: 4)
                            .updating($dragging) { _, on, _ in on = true }
                            .onChanged { dragY = max(0, $0.translation.height) }
                            .onEnded { v in
                                if v.translation.height > 90 || v.predictedEndTranslation.height > 220 {
                                    dismiss()
                                    dragY = 0
                                } else {
                                    withAnimation(.easeOut(duration: 0.2)) { dragY = 0 }
                                }
                            })
                        .rtOnGestureStop(dragging) { if dragY != 0 { withAnimation(.easeOut(duration: 0.2)) { dragY = 0 } } }
                        .accessibilityIdentifier("sheet.handle")
                }
            }
            .offset(y: dragY)
        }
    }
}

struct SheetHead: View {
    let title: String
    var onClose: (() -> Void)? = nil
    var body: some View {
        HStack {
            Text(title).font(.sans(20, 900)).tracking(20 * -0.02).foregroundColor(RT.ink)
            Spacer()
            RoundedRectangle(cornerRadius: 9).fill(RT.segBg)
                .frame(width: 32, height: 32)
                .overlay(RTIcon(["M6 6l12 12M18 6L6 18"], size: 14, stroke: RT.muted, lineWidth: 2.4, cap: .round, join: .miter))
                .contentShape(Rectangle())
                .onTapGesture { onClose?() }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("닫기")
                .accessibilityAddTraits(.isButton)
        }
    }
}

// ── 07 시간 직접 추가 ──
// 실데이터(userData)면 책 행·일시가 실제 값이고, 일시 행을 누르면 날짜·시간 피커가 펼쳐진다.
// 08 기록 행을 누르면 같은 시트가 '기록 고치기'로 열린다(분·일시 수정 + 이 기록 삭제).
// 데모(rtshot 픽셀 오라클)는 시안 그대로 — 몰입 · 오늘 14:14 · 35분 · +15.
public struct Sheet07AddTime: View {
    var model: RTAppModel?
    private let value: Int
    private let selPreset: Int?
    private let live: Bool
    private let editing: Bool
    private let book: RTBook?
    private let choices: [RTBook]    // 책 고르기 목록 (종이책)
    private let when: String
    @State private var pickingDate = false
    @State private var pickingBook = false
    @State private var confirmDelete = false

    public init(model: RTAppModel? = nil) {
        self.model = model
        self.value = model?.addtimeValue ?? 35
        // model 없음(정적 데모) = +15 선택 / model 있고 preset nil = 미선택 (이중 옵셔널 구분)
        self.selPreset = model.map(\.addtimePreset) ?? 15
        if let m = model, m.userData != nil {
            live = true
            editing = m.editingRecord != nil
            book = m.addtimeBook ?? (m.editingRecord == nil ? m.selectedBook : nil)
            choices = m.addtimeBookChoices
            when = Self.whenLabel(m.addtimeDate ?? m.now(), now: m.now())
        } else {
            live = false; editing = false; book = nil; choices = []
            when = "오늘 · 14:14"
        }
    }

    /// "오늘 · 09:05" / "어제 · 21:40" / "11.3 · 08:00"
    static func whenLabel(_ date: Date, now: Date) -> String {
        let c = Calendar(identifier: .gregorian)
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "HH:mm"
        let day: String
        if c.isDate(date, inSameDayAs: now) { day = "오늘" }
        else if let y = c.date(byAdding: .day, value: -1, to: now), c.isDate(date, inSameDayAs: y) { day = "어제" }
        else { day = "\(c.component(.month, from: date)).\(c.component(.day, from: date))" }
        return "\(day) · \(f.string(from: date))"
    }

    public var body: some View {
        SheetShell {
            VStack(spacing: 0) {
                SheetHead(title: editing ? "기록 고치기" : "시간 직접 추가", onClose: { model?.closeSheet() })
                bookRow.padding(.top, 18)
                if pickingBook { bookList.padding(.top, 8) }
                stepper.padding(.top, 24)
                presets.padding(.top, 20)
                whenRow.padding(.top, 20)
                if pickingDate { datePicker }
                RTCTAPlain(editing ? "\(value)분으로 고치기" : "\(value)분 추가하기")
                    .contentShape(Rectangle())
                    .onTapGesture { model?.addTime() }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("addtime.cta")
                    .padding(.top, 18)
                if editing {
                    Text("이 기록 삭제").font(.sans(12.5, 600)).foregroundColor(Color(hex: 0xB56A55))
                        .padding(.vertical, 12)
                        .frame(maxWidth: .infinity)
                        .contentShape(Rectangle())
                        .onTapGesture { confirmDelete = true }
                        .accessibilityIdentifier("addtime.delete")
                        // alert(중앙 배치)이어야 취소가 렌더된다 — lessons/swiftui-confirmation-dialog-scaled-shell.md
                        .alert("이 기록을 삭제할까요?", isPresented: $confirmDelete) {
                            Button("삭제", role: .destructive) { model?.deleteEditingRecord() }
                            Button("취소", role: .cancel) {}
                        } message: {
                            Text("삭제한 기록은 되돌릴 수 없어요.")
                        }
                }
            }
        }
    }

    var bookRow: some View {
        HStack(spacing: 11) {
            if live {
                RTRemoteCover(url: book?.coverUrl ?? "", size: .init(width: 30, height: 42), radius: 3,
                              title: book?.title ?? "", author: book?.author)
                    .shadow(color: Color(hex: 0x3A2C1C, alpha: 0.3), radius: 3, x: 0, y: 3)
            } else {
                ZStack(alignment: .topLeading) {
                    RT.kraftGrad(CGSize(width: 30, height: 42))
                    Rectangle().fill(Color.black.opacity(0.16)).frame(width: 2)
                    Text("몰입").font(.sans(8, 900)).foregroundColor(Color(hex: 0x241C0D))
                        .frame(maxWidth: .infinity).padding(.top, 12)
                }
                .frame(width: 30, height: 42)
                .clipShape(RoundedRectangle(cornerRadius: 3))
                .shadow(color: Color(hex: 0x3A2C1C, alpha: 0.3), radius: 3, x: 0, y: 3)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(live ? (book?.title ?? "책 미지정") : "몰입").font(.sans(13.5, 700)).foregroundColor(RT.ink)
                    .lineLimit(1)
                Text(live ? (book?.author ?? "") : "미하이 칙센트미하이").font(.sans(11, 500)).foregroundColor(RT.faintText)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            // ›(책 변경) — 실데이터에선 고를 책이 둘 이상일 때만 그린다 (고치기면 잘못 붙은 기록을 다른 책으로 옮긴다)
            if !live || choices.count > 1 {
                ChevronRight(width: 7, height: 12, color: Color(hex: 0xC4BCA6))
                    .rotationEffect(.degrees(pickingBook ? 90 : 0))
            }
        }
        .padding(EdgeInsets(top: 10, leading: 13, bottom: 10, trailing: 13))
        .background(RT.surface)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(RT.hair, lineWidth: 1))
        .contentShape(Rectangle())
        .onTapGesture { if live && choices.count > 1 { pickingBook.toggle() } }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityHint(live && choices.count > 1 ? "기록할 책 바꾸기" : "")
        .accessibilityIdentifier("addtime.book")
    }

    /// 책 고르기 목록 — 읽는 중 → 완독. 넷까지 보이고 나머지는 스크롤.
    var bookList: some View {
        ScrollView(showsIndicators: false) {
            VStack(spacing: 0) {
                ForEach(Array(choices.enumerated()), id: \.element.isbn) { i, b in
                    HStack(spacing: 10) {
                        RTRemoteCover(url: b.coverUrl, size: .init(width: 22, height: 32), radius: 2, title: b.title)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(b.title).font(.sans(12.5, 700)).foregroundColor(RT.ink).lineLimit(1)
                            Text(b.finished ? "완독" : "읽는 중").font(.sans(10.5, 500)).foregroundColor(RT.muted)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        if b.isbn == book?.isbn {
                            RTIcon(RTIconPath.check, size: 14, stroke: RT.green, lineWidth: 2.4)
                        }
                    }
                    .padding(EdgeInsets(top: 7, leading: 13, bottom: 7, trailing: 13))
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                    .onTapGesture {
                        model?.chooseAddtimeBook(b.isbn)
                        pickingBook = false
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(b.isbn == book?.isbn ? [.isButton, .isSelected] : .isButton)
                    .accessibilityIdentifier("addtime.bookOption.\(b.isbn)")
                    if i < choices.count - 1 { Rectangle().fill(RT.hair2).frame(height: 1).padding(.horizontal, 13) }
                }
            }
        }
        .frame(maxHeight: 4 * 45)
        .background(RT.surface)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(RT.hair, lineWidth: 1))
    }

    var stepper: some View {
        HStack(spacing: 26) {
            Circle().fill(RT.surface)
                .frame(width: 46, height: 46)
                .overlay(Circle().stroke(Color(hex: 0xE5DFCD), lineWidth: 1))
                .overlay(RTIcon(["M5 12h14"], size: 16, stroke: RT.body, lineWidth: 2.4))
                .shadow(color: Color(hex: 0x16140F, alpha: 0.15), radius: 4, x: 0, y: 3)
                .contentShape(Circle())
                .onTapGesture { model?.step(-5) }
                .accessibilityLabel("5분 빼기")
                .accessibilityAddTraits(.isButton)
                .accessibilityIdentifier("addtime.minus")
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                Text("\(value)").font(.mono(56, 700)).tracking(56 * -0.04).foregroundColor(RT.ink)
                Text("분").font(.sans(19, 700)).foregroundColor(RT.muted)
            }
            .frame(minWidth: 130)
            Circle().fill(RT.ctaGrad(CGSize(width: 46, height: 46)))
                .frame(width: 46, height: 46)
                .overlay(RTIcon(RTIconPath.plus, size: 16, stroke: RT.ctaText, lineWidth: 2.4))
                .shadow(color: Color(hex: 0x26413A, alpha: 0.42), radius: 5, x: 0, y: 6)
                .contentShape(Circle())
                .onTapGesture { model?.step(5) }
                .accessibilityLabel("5분 더하기")
                .accessibilityAddTraits(.isButton)
                .accessibilityIdentifier("addtime.plus")
        }
    }

    var presets: some View {
        HStack(spacing: 8) {
            preset(5)
            preset(10)
            preset(15)
            preset(30)
        }
    }

    func preset(_ n: Int) -> some View {
        let sel = selPreset == n
        return Text("+\(n)").font(.mono(12.5, 600))
            .foregroundColor(sel ? RT.ctaText : RT.body)
            .padding(EdgeInsets(top: 8, leading: 15, bottom: 8, trailing: 15))
            .background(Capsule().fill(sel ? RT.ink : RT.segBg))
            .contentShape(Capsule())
            .onTapGesture { model?.preset(n) }
    }

    var whenRow: some View {
        HStack {
            Text("일시").font(.sans(13, 500)).foregroundColor(RT.muted)
            Spacer()
            HStack(spacing: 7) {
                Text(when).font(.mono(13, 600)).foregroundColor(RT.ink)
                ChevronRight(width: 7, height: 12, color: Color(hex: 0xC4BCA6))
                    .rotationEffect(.degrees(pickingDate ? 90 : 0))
            }
        }
        .padding(EdgeInsets(top: 13, leading: 15, bottom: 13, trailing: 15))
        .background(RT.surface)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(RT.hair, lineWidth: 1))
        .contentShape(Rectangle())
        .onTapGesture { if live { pickingDate.toggle() } }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("addtime.when")
    }

    /// 일시 피커 — 지난 시각만 (미래 기록 금지는 모델 addTime 도 한 번 더 막는다)
    @ViewBuilder var datePicker: some View {
        if let m = model {
            DatePicker("", selection: Binding(get: { m.addtimeDate ?? m.now() },
                                              set: { m.addtimeDate = $0 }),
                       in: ...m.now(), displayedComponents: [.date, .hourAndMinute])
                .labelsHidden()
                #if os(iOS)
                .datePickerStyle(.wheel)
                #endif
                .environment(\.locale, Locale(identifier: "ko_KR"))
                .frame(maxWidth: .infinity)
                .accessibilityIdentifier("addtime.picker")
        }
    }
}

// ── 09 완독 · 별점 ──
// userData 주입 시 selectedBook 실데이터 (08 상세와 같은 init 스냅샷 문법).
// 실기기 보고 2026-09-19: 여기가 시안 문자열(몰입 · 4:12 · 8회 · 18일)을 그대로 들고 있어
// 어떤 책을 완독해도 시안 책이 떴다. 저장(saveFinished)은 selectedBook 기준이라 옳았다.
public struct Sheet09Finish: View {
    struct Live {
        let title: String        // 대체 표지용 — 시안 표지엔 제목이 그려져 있었다(FlowCover)
        let author: String
        let subtitle: String     // "제목 · 저자 · N일 동안"
        let coverUrl: String
        let total: String        // "0:46"
        let count: Int
        let countUnit: String    // 종이 "회" / 밀리 "일"
        let countLabel: String   // 종이 "세션" / 밀리 "읽은 날"
        let days: Int
    }

    var model: RTAppModel?
    let live: Live?
    private let rating: Int

    public init(model: RTAppModel? = nil) {
        self.model = model
        self.rating = model?.rating ?? 4
        if let m = model, let data = m.userData, let book = m.selectedBook {
            let days = m.daysSinceAdded(book)
            let totals = m.bookTotals(book, in: data)
            let millie = book.millieBookId != nil
            self.live = Live(
                title: book.title,
                author: book.author,
                subtitle: [book.title, book.author, "\(days)일 동안"]
                    .filter { !$0.isEmpty }.joined(separator: " · "),
                coverUrl: book.coverUrl,
                total: RTAppModel.hmString(totals.seconds),
                count: totals.count,
                countUnit: millie ? "일" : "회",
                countLabel: millie ? "읽은 날" : "세션",
                days: days)
        } else {
            self.live = nil   // 데모(rtshot 픽셀 오라클) — 시안 고정값 유지
        }
    }

    public var body: some View {
        SheetShell(topPadding: 13) {
            VStack(spacing: 0) {
                coverStage
                Text("다 읽었어요").font(.sans(24, 900)).tracking(24 * -0.03)
                    .foregroundColor(RT.ink).padding(.top, 18)
                // 긴 제목은 한 줄에 안 들어간다. 1줄로 자르면 저자와 'N일 동안'이 통째로 잘려
                // 나간다(실측: 김초엽 장편 제목). 2줄까지 흘리고 가운데 정렬한다.
                Text(live?.subtitle ?? "몰입 · 미하이 칙센트미하이 · 18일 동안").font(.sans(12.5, 500))
                    .foregroundColor(RT.muted).padding(.top, 6)
                    .lineLimit(2)
                    .multilineTextAlignment(.center)
                Text("이 책, 어떠셨나요?").font(.sans(12.5, 700))
                    .foregroundColor(Color(hex: 0x4A5A44)).padding(.top, 22)
                stars.padding(.top, 13)
                Text(RTAppModel.ratingLabels[rating] ?? "").font(.sans(12.5, 700))
                    .foregroundColor(Color(hex: 0xB3841F)).padding(.top, 12)
                tiles.padding(.top, 22)
                ctaFinish
                    .contentShape(Rectangle())
                    .onTapGesture { model?.saveFinished() }
                    .padding(.top, 16)
            }
        }
    }

    var coverStage: some View {
        ZStack {
            Ellipse().stroke(Color(hex: 0x3A5C4B, alpha: 0.35), lineWidth: 1.5)
                .frame(width: 110, height: 146) // inset -16, border-radius 50% = 타원
                .rtRippleLoop(duration: 3, delay: 0.4)
            Group {
                if let live {
                    // title 을 넘겨야 표지 이미지가 없을 때 제목이 찍힌 대체 표지가 나온다.
                    // 안 넘기면 빈 사각형이라, 시안에서 표지에 있던 제목이 사라진다.
                    RTRemoteCover(url: live.coverUrl, size: .init(width: 78, height: 114), radius: 5,
                                  title: live.title, author: live.author)
                } else {
                    FlowCover(.init(width: 78, height: 114, frameInset: 6,
                                    padTop: 0, padBottom: 0, authorEN: nil,
                                    titleSize: 21, titleTop: 0, flowSize: 5.5, flowTop: 5,
                                    ruleWidth: nil, authorKR: nil, centered: true))
                }
            }
            .shadow(color: Color(hex: 0x3A2C1C, alpha: 0.45), radius: 13, x: 0, y: 16)
            .rtPop(duration: 0.5)
            Circle().fill(RT.ctaGrad(CGSize(width: 30, height: 30)))
                .frame(width: 30, height: 30)
                .overlay(RTIcon(RTIconPath.check, size: 14, stroke: RT.ctaText, lineWidth: 3))
                .shadow(color: Color(hex: 0x26413A, alpha: 0.55), radius: 6, x: 0, y: 6)
                .offset(x: 78 / 2 + 9 - 15, y: 114 / 2 + 9 - 15)
        }
        .frame(width: 78, height: 114)
    }

    static let starPath = "M12 2.6l2.85 5.98 6.55.86-4.8 4.55 1.2 6.5L12 18.2l-5.8 3.29 1.2-6.5-4.8-4.55 6.55-.86z"

    var stars: some View {
        HStack(spacing: 11) {
            ForEach(0..<5, id: \.self) { i in
                Group {
                    if i < rating {
                        ZStack {
                            RTIcon([Self.starPath], size: 34, fill: Color(hex: 0xC9973B))
                            RTIcon([Self.starPath], size: 34, stroke: Color(hex: 0xB3841F), lineWidth: 1, join: .round)
                        }
                        .rtStarPop(delay: Double(i) * 0.08)
                    } else {
                        RTIcon([Self.starPath], size: 34, stroke: Color(hex: 0xD8D2C1), lineWidth: 1.6, join: .round)
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture { model?.rate(i + 1) }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("별점 \(i + 1)점")
                .accessibilityAddTraits(i < rating ? [.isButton, .isSelected] : .isButton)
            }
        }
    }

    var tiles: some View {
        HStack(spacing: 9) {
            tile(value: live?.total ?? "4:12", unit: nil, label: "총 시간")
            tile(value: live.map { "\($0.count)" } ?? "8", unit: live?.countUnit ?? "회",
                 label: live?.countLabel ?? "세션")
            tile(value: live.map { "\($0.days)" } ?? "18", unit: "일", label: "함께한 기간")
        }
    }

    func tile(value: String, unit: String?, label: String) -> some View {
        VStack(spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Text(value).font(.mono(16, 700)).tracking(16 * -0.02).foregroundColor(RT.ink)
                if let unit { Text(unit).font(.sans(11, 400)).foregroundColor(RT.muted) }
            }
            Text(label).font(.sans(10, 600)).foregroundColor(RT.faintText)
        }
        .frame(maxWidth: .infinity)
        .padding(EdgeInsets(top: 13, leading: 6, bottom: 13, trailing: 6))
        .background(RT.surface)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(RT.hair, lineWidth: 1))
    }

    var ctaFinish: some View {
        GeometryReader { geo in
            Text("완독으로 저장").font(.sans(15.5, 800)).foregroundColor(RT.ctaText)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(RT.ctaGrad(geo.size))
                .clipShape(RoundedRectangle(cornerRadius: 16))
                .shadow(color: Color(hex: 0x26413A, alpha: 0.38), radius: 9, x: 0, y: 12)
        }
        .frame(height: 54)
    }
}

// rtshot 합성: 베이스 + 딤 + 시트
struct SheetSnapshot<Base: View, Sheet: View>: View {
    let base: Base
    let dim: Color
    let dimOpacity: Double
    let sheet: Sheet

    var body: some View {
        ZStack {
            base
            dim.opacity(dimOpacity)
            sheet
        }
        .frame(width: 390, height: 844)
    }
}
