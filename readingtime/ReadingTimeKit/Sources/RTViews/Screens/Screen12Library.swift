import SwiftUI

// v8 12 서재 — 스펙: frames/12.html. userData 주입 시 실데이터 (init 스냅샷).
public struct Screen12Library: View {
    struct Live {
        let total: Int
        let reading: [RTBook]
        let readingMeta: [String: String]   // isbn → "0:01 · 1회 · 1일째"
        let finished: [RTBook]
    }

    var model: RTAppModel?
    private let filter: RTLibraryFilter
    private let sort: RTLibrarySort
    private let live: Live?
    /// 상세에서 돌아온 책 — 그 자리로 스크롤하고 표지 등장 효과를 건너뛴다. 끄는 동안의 미리보기(route 는 아직 상세)도 같다.
    private let returnISBN: String?
    @FocusState private var searchFocused: Bool
    @Environment(\.rtSkipEntrance) private var skipEntrance

    public init(model: RTAppModel? = nil) {
        self.model = model
        self.filter = model?.libraryFilter ?? .all
        self.sort = model?.librarySort ?? .recent
        self.returnISBN = model.flatMap { $0.route == .detail ? $0.selectedISBN : $0.libraryReturnISBN }
        if let m = model, let d = m.userData {
            let cal = Calendar(identifier: .gregorian)
            let query = m.libraryQuery.trimmingCharacters(in: .whitespacesAndNewlines)
            let books = d.books.filter {
                query.isEmpty || $0.title.localizedCaseInsensitiveContains(query)
                    || $0.author.localizedCaseInsensitiveContains(query)
            }
            // 정렬 고르기는 읽는 중 목록에도 적용한다 — 완독 격자만 바뀌고 이 목록은 그대로였다 (2026-12-25 점검)
            var lastRead: [String: Date] = [:]
            for s in d.sessions { if let i = s.isbn, s.endedAt > (lastRead[i] ?? .distantPast) { lastRead[i] = s.endedAt } }
            let reading = books.filter { !$0.finished }.readingSortedForLibrary(m.librarySort, lastRead: lastRead)
            var meta: [String: String] = [:]
            for b in reading {
                let days = (cal.dateComponents([.day], from: cal.startOfDay(for: b.addedAt),
                                               to: cal.startOfDay(for: m.now())).day ?? 0) + 1
                // 밀리 편입 책은 세션이 없다 — "0:00 · 0회" 대신 자동 기록임을 표기
                meta[b.isbn] = b.millieBookId != nil
                    ? "밀리 · 자동 기록 · \(days)일째"
                    : "\(RTAppModel.hmString(m.totalSeconds(isbn: b.isbn))) · \(m.sessionCount(isbn: b.isbn))회 · \(days)일째"
            }
            self.live = Live(total: d.books.count, reading: reading, readingMeta: meta,
                             finished: books.filter { $0.finished })
        } else {
            self.live = nil
        }
    }

    public var body: some View {
        ZStack(alignment: .top) {
            RT.paper
            VStack(alignment: .leading, spacing: 0) {
                search
                toolbar.padding(.top, 12)
                GeometryReader { geo in
                    ScrollViewReader { proxy in
                    RTCappedScroll(height: geo.size.height) {
                        VStack(alignment: .leading, spacing: 0) {
                            if filter != .finished, live == nil || !(live!.reading.isEmpty) {
                                Text("읽는 중").font(.mono(10, 600)).tracking(10 * 0.18)
                                    .foregroundColor(RT.faintText)
                                    .padding(EdgeInsets(top: 16, leading: 2, bottom: 10, trailing: 0))
                                if let live {
                                    VStack(spacing: 10) {
                                        ForEach(live.reading, id: \.isbn) { b in
                                            liveReadingCard(b)
                                        }
                                    }
                                } else {
                                    readingCard
                                }
                            }
                            if filter != .reading, live == nil || !(live!.finished.isEmpty) {
                                HStack(spacing: 4) {
                                    Text("완독").font(.mono(10, 600)).tracking(10 * 0.18).foregroundColor(RT.faintText)
                                    Text(live.map { "\($0.finished.count)" } ?? "13")
                                        .font(.mono(10, 600)).tracking(10 * 0.18).foregroundColor(RT.faintText)
                                }
                                .padding(EdgeInsets(top: 20, leading: 2, bottom: 12, trailing: 0))
                                grid
                            }
                            if let live, (filter == .finished || live.reading.isEmpty),
                               (filter == .reading || live.finished.isEmpty) {
                                Text("표시할 책이 없어요").font(.sans(13, 500)).foregroundColor(RT.muted)
                                    .frame(maxWidth: .infinity).padding(.top, 32)
                                    .accessibilityIdentifier("library.empty")
                            }
                        }
                        .padding(.bottom, 32)
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .onAppear { if let returnISBN { proxy.scrollTo(returnISBN, anchor: .center) } }
                    }
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 102)
            header
        }
        .frame(width: 390, height: 844)
    }

    var header: some View {
        HStack {
            HStack(spacing: 4) {
                RTIcon(RTIconPath.back, size: 17, viewBox: 20, stroke: RT.body, lineWidth: 2.2)
                    .frame(width: 38, height: 38)
                    .contentShape(Rectangle())
                    .onTapGesture { model?.nav(.home) }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("뒤로")
                    .accessibilityAddTraits(.isButton)
                Text("서재").font(.sans(17, 800)).foregroundColor(RT.ink)
                Text(live.map { "\($0.total)" } ?? "14")
                    .font(.mono(12, 600)).foregroundColor(RT.faintText).padding(.leading, 3)
            }
            Spacer()
            RoundedRectangle(cornerRadius: 11).fill(RT.ctaGrad(CGSize(width: 36, height: 36)))
                .frame(width: 36, height: 36)
                .overlay(RTIcon(RTIconPath.plus, size: 17, stroke: RT.ctaText, lineWidth: 2.6))
                .shadow(color: Color(hex: 0x26413A, alpha: 0.42), radius: 5, x: 0, y: 6)
                .contentShape(Rectangle())
                .onTapGesture { model?.openSheet(.addbook) }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("책 추가")
                .accessibilityAddTraits(.isButton)
                .padding(.trailing, 2)
        }
        .padding(EdgeInsets(top: 52, leading: 18, bottom: 0, trailing: 18))
    }

    var search: some View {
        HStack(spacing: 9) {
            RTIcon(["M20 20l-3.6-3.6"], size: 16, stroke: Color(hex: 0xA59D87), lineWidth: 2)
                .overlay(Circle().stroke(Color(hex: 0xA59D87), lineWidth: 2 * 16 / 24)
                    .frame(width: 14 * 16 / 24, height: 14 * 16 / 24).offset(x: -16 / 24, y: -16 / 24))
            if let model, live != nil {
                TextField("내 책 · 저자 검색", text: Binding(
                    get: { model.libraryQuery }, set: { model.libraryQuery = $0 }),
                    prompt: Text("내 책 · 저자 검색").foregroundColor(Color(hex: 0xA59D87)))
                    .textFieldStyle(.plain)
                    .font(.sans(13.5, 500)).foregroundColor(RT.ink)
                    .autocorrectionDisabled()
                    .focused($searchFocused)
                    .submitLabel(.search)
                    .onSubmit { searchFocused = false }
                    .accessibilityIdentifier("library.search")
                if !model.libraryQuery.isEmpty {
                    Button { model.libraryQuery = "" } label: {
                        Image(systemName: "xmark.circle.fill").foregroundColor(RT.muted)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("검색 지우기")
                    .accessibilityIdentifier("library.search.clear")
                }
            } else {
                Text("내 책 · 저자 검색").font(.sans(13.5, 500)).foregroundColor(Color(hex: 0xA59D87))
                Spacer()
            }
        }
        .padding(.horizontal, 14)
        .frame(height: 44)
        .background(Color(hex: 0xEFEADB))
        .clipShape(RoundedRectangle(cornerRadius: 13))
        .overlay(RoundedRectangle(cornerRadius: 13).stroke(Color(hex: 0xE5DFCD), lineWidth: 1))
    }

    static let sortLabels: [RTLibrarySort: String] = [.recent: "최근순", .name: "이름순", .rating: "별점순"]

    var toolbar: some View {
        HStack {
            HStack(spacing: 0) {
                filterSeg("전체", .all)
                filterSeg("읽는 중", .reading)
                filterSeg("완독", .finished)
            }
            .padding(3)
            .background(Capsule().fill(RT.segBg))
            Spacer()
            HStack(spacing: 5) {
                RTIcon(["M7 4v13M7 17l-3-3M7 17l3-3M17 20V7M17 7l-3 3M17 7l3 3"], size: 12, stroke: RT.muted, lineWidth: 2.2)
                Text(Self.sortLabels[sort] ?? "최근순").font(.sans(11.5, 600)).foregroundColor(RT.body)
            }
            .padding(EdgeInsets(top: 7, leading: 11, bottom: 7, trailing: 11))
            .background(Capsule().fill(RT.segBg))
            .rtHitArea(top: 8, bottom: 8)   // 28pt 칩 → 44pt
            .onTapGesture { model?.openSheet(.sort) }
        }
    }

    func filterSeg(_ t: String, _ f: RTLibraryFilter) -> some View {
        let on = filter == f
        return Text(t).font(.sans(12, on ? 700 : 600))
            .foregroundColor(on ? RT.ink : RT.muted)
            .padding(EdgeInsets(top: 6, leading: 14, bottom: 6, trailing: 14))
            .background(Capsule().fill(on ? RT.surface : Color.clear))
            .shadow(color: on ? Color(hex: 0x16140F, alpha: 0.06) : .clear, radius: 1, x: 0, y: 1)
            .rtHitArea(top: 8, bottom: 8)   // 28pt 세그먼트 → 44pt (위 12pt 틈·아래 목록 여백 안)
            .onTapGesture { model?.setLibraryFilter(f) }
    }

    var readingCard: some View {
        HStack(spacing: 14) {
            FlowCover(.init(width: 54, height: 79, spine: 3, frameInset: 4,
                            padTop: 22, padBottom: 6, authorEN: nil,
                            titleSize: 13, titleTop: 0, flowSize: 4.5, flowTop: 3,
                            ruleWidth: nil, authorKR: nil))
                .shadow(color: Color(hex: 0x3A2C1C, alpha: 0.4), radius: 7, x: 0, y: 8)
            VStack(alignment: .leading, spacing: 0) {
                Text("몰입").font(.sans(15.5, 800)).foregroundColor(RT.ink)
                Text("미하이 칙센트미하이").font(.sans(11.5, 500)).foregroundColor(RT.muted)
                    .padding(.top, 3)
                Text("4:12 · 8회 · 18일째").font(.mono(11, 600)).foregroundColor(RT.faintText)
                    .padding(.top, 9)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Circle().fill(RT.ctaGrad(CGSize(width: 40, height: 40)))
                .frame(width: 40, height: 40)
                .overlay(RTIcon(RTIconPath.play, size: 15, fill: RT.ctaText))
                .shadow(color: Color(hex: 0x26413A, alpha: 0.42), radius: 5, x: 0, y: 6)
                .contentShape(Circle())
                .onTapGesture { model?.start() }
        }
        .padding(12)
        .background(RT.surface)
        .clipShape(RoundedRectangle(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).stroke(RT.hair, lineWidth: 1))
        .shadow(color: Color(hex: 0x16140F, alpha: 0.03), radius: 1, x: 0, y: 1)
        .shadow(color: Color(hex: 0x16140F, alpha: 0.12), radius: 5, x: 0, y: 6) // 0 10 22 -18 근사
        .contentShape(Rectangle())
        .onTapGesture { model?.nav(.detail) }
    }

    // 라이브 읽는 중 카드 — 데모 readingCard 와 동일 레이아웃, 원격 표지·실 메타
    func liveReadingCard(_ b: RTBook) -> some View {
        HStack(spacing: 14) {
            RTRemoteCover(url: b.coverUrl, size: .init(width: 54, height: 79), radius: 4,
                          title: b.title, author: b.author)   // 표지 없는 책 = 제목 찍힌 대체 표지 (빈 사각형 금지)
                .accessibilityHidden(true)   // 표지 안 제목이 옆 제목과 겹쳐 두 번 읽히지 않게 (장식)
                .shadow(color: Color(hex: 0x3A2C1C, alpha: 0.4), radius: 7, x: 0, y: 8)
            VStack(alignment: .leading, spacing: 0) {
                Text(b.title).font(.sans(15.5, 800)).foregroundColor(RT.ink).lineLimit(1)
                Text(b.author).font(.sans(11.5, 500)).foregroundColor(RT.muted)
                    .padding(.top, 3).lineLimit(1)
                Text(live?.readingMeta[b.isbn] ?? "").font(.mono(11, 600)).foregroundColor(RT.faintText)
                    .padding(.top, 9)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if b.millieBookId == nil {   // 밀리 편입 책엔 ▶ 없음 — 종이 세션 시작이 무의미(자동 수집)
                Circle().fill(RT.ctaGrad(CGSize(width: 40, height: 40)))
                    .frame(width: 40, height: 40)
                    .overlay(RTIcon(RTIconPath.play, size: 15, fill: RT.ctaText))
                    .shadow(color: Color(hex: 0x26413A, alpha: 0.42), radius: 5, x: 0, y: 6)
                    .contentShape(Circle())
                    .onTapGesture { model?.start(isbn: b.isbn) }   // 누른 카드의 책 (isbn 없이 부르면 홈에서 고른 책으로 기록됐다)
                    .accessibilityIdentifier("library.play.\(b.isbn)")
            }
        }
        .padding(12)
        .background(RT.surface)
        .clipShape(RoundedRectangle(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).stroke(RT.hair, lineWidth: 1))
        .shadow(color: Color(hex: 0x16140F, alpha: 0.03), radius: 1, x: 0, y: 1)
        .shadow(color: Color(hex: 0x16140F, alpha: 0.12), radius: 5, x: 0, y: 6)
        .contentShape(Rectangle())
        .onTapGesture {
            model?.selectedISBN = b.isbn
            model?.nav(.detail)
        }
    }

    // 완독 목록 (prototype FINISHED — 정렬용 제목 포함)
    static let finished: [(key: String, title: String, rating: Int)] = [
        ("money", "돈의 심리학", 4), ("farewell", "작별하지 않는다", 5), ("trend", "트렌드 코리아 2026", 3),
        ("light", "우리가 빛의 속도로 갈 수 없다면", 5), ("same", "불변의 법칙", 4), ("focus", "도둑맞은 집중력", 3),
    ]

    static let gridCovers: [String: AnyView] = [
        "money": AnyView(GridCover.money), "farewell": AnyView(GridCover.farewell),
        "trend": AnyView(GridCover.trend), "light": AnyView(GridCover.light),
        "same": AnyView(GridCover.same), "focus": AnyView(GridCover.focus),
    ]

    var sortedFinished: [(key: String, title: String, rating: Int)] {
        switch sort {
        case .recent: return Self.finished
        case .name: return Self.finished.sorted { $0.title.compare($1.title, locale: Locale(identifier: "ko")) == .orderedAscending }
        case .rating:
            // 동률은 원본 순서 유지 — Swift sort 는 안정성 비보장이라 인덱스로 명시 (프로토타입 JS 안정 정렬 정합)
            return Self.finished.enumerated()
                .sorted { $0.element.rating != $1.element.rating
                    ? $0.element.rating > $1.element.rating
                    : $0.offset < $1.offset }
                .map(\.element)
        }
    }

    /// 라이브 완독 정렬 (데모 sortedFinished 와 동일 규칙 — RTUserData 확장, 유닛 고정)
    var sortedLiveFinished: [RTBook] {
        live?.finished.sortedForLibrary(sort) ?? []
    }

    var grid: some View {
        Group {
            if live != nil {
                let items = sortedLiveFinished
                let rows = stride(from: 0, to: items.count, by: 3).map { Array(items[$0..<min($0 + 3, items.count)]) }
                VStack(spacing: 16) {
                    ForEach(Array(rows.enumerated()), id: \.offset) { r, row in
                        HStack(spacing: 12) {
                            ForEach(Array(row.enumerated()), id: \.offset) { c, b in
                                VStack(spacing: 7) {
                                    RTRemoteCover(url: b.coverUrl, size: .init(width: 86, height: 124), radius: 4,
                                                  title: b.title, author: b.author)
                                        .accessibilityHidden(true)
                                        .shadow(color: Color(hex: 0x3A2C1C, alpha: 0.42), radius: 9, x: 0, y: 10)
                                    stars(b.rating ?? 0)
                                }
                                .frame(maxWidth: .infinity)
                                // 시안은 6권 기준이라 가장 늦은 표지가 0.3초 뒤다 — 책이 많아도 그보다 늦추지 않는다 (60번째 = 3초였다)
                                .rtEntrance(delay: min(0.3, 0.05 + Double(r * 3 + c) * 0.05), duration: 0.45)
                                .environment(\.rtSkipEntrance, returnISBN != nil || skipEntrance)
                                // 스크롤 자리 표시 — 칸 자체에 id 를 주면 정렬을 바꿀 때 칸이 새로 만들어진다
                                .background(Color.clear.id(b.isbn))
                                .contentShape(Rectangle())
                                .accessibilityLabel(b.title)   // 대체 표지엔 제목 텍스트가 없음 (VoiceOver·UI 테스트 앵커)
                                .accessibilityIdentifier("library.grid.\(b.isbn)")
                                .onTapGesture {
                                    model?.selectedISBN = b.isbn
                                    model?.nav(.detail)
                                }
                            }
                            // 마지막 행 빈 칸 채움 (3열 균등폭 유지 — 높이 0 고정: Color 세로 팽창 방지)
                            ForEach(0..<(3 - row.count), id: \.self) { _ in
                                Color.clear.frame(maxWidth: .infinity).frame(height: 0)
                            }
                        }
                    }
                }
            } else {
                let items = sortedFinished
                let rows = stride(from: 0, to: items.count, by: 3).map { Array(items[$0..<min($0 + 3, items.count)]) }
                VStack(spacing: 16) {
                    ForEach(Array(rows.enumerated()), id: \.offset) { r, row in
                        HStack(spacing: 12) {
                            ForEach(Array(row.enumerated()), id: \.offset) { c, item in
                                VStack(spacing: 7) {
                                    (Self.gridCovers[item.key] ?? AnyView(EmptyView()))
                                        .frame(width: 86, height: 124)
                                        .clipShape(RoundedRectangle(cornerRadius: 4))
                                        .shadow(color: Color(hex: 0x3A2C1C, alpha: 0.42), radius: 9, x: 0, y: 10)
                                    stars(item.rating)
                                }
                                .frame(maxWidth: .infinity)
                                .rtEntrance(delay: 0.05 + Double(r * 3 + c) * 0.05, duration: 0.45)
                            }
                        }
                    }
                }
            }
        }
    }

    func stars(_ n: Int) -> some View {
        HStack(spacing: 1.4) {
            ForEach(0..<5, id: \.self) { i in
                Text("★").font(.system(size: 6.5))
                    .foregroundColor(i < n ? RT.amber : Color(hex: 0xDDD6C3))
            }
        }
    }
}

// ── 13 책 추가 (검색 시트, top 96 고정) ──
public struct Sheet13AddBook: View {
    var model: RTAppModel?
    private let added: Set<String>
    private let results: [RTBookHit]?
    // 검색 진행·실패도 init 스냅샷 — 참조만 들면 @Published 변경에 body 재평가를 건너뛴다
    // (lessons/swiftui-observableobject-child-skip.md)
    private let searching: Bool
    private let searchError: String?
    /// 결과를 낸 검색어와 지금 검색칸 글자 — 다르면 결과를 "이전 검색 · 검색어" 로 표시
    private let resultsQuery: String?
    private let typedQuery: String
    /// 최근 검색어 — 검색칸이 비어 있으면 결과 대신 목록으로 (누르면 다시 검색, × 로 지우기)
    private let recentQueries: [String]
    /// 라이브(실 검색 배선) vs 데모(rtshot 오라클). 데모만 시안 정적 렌더(몰입/32건/5권).
    let isLive: Bool
    /// 시트가 다 올라오면 검색칸을 자동 선택 — 앱을 켠 뒤 첫 키보드는 iOS 준비 시간(시뮬레이터 실측 0.3~0.43초) 동안
    /// 무반응이라, 검색칸을 누른 뒤에 기다리지 않게 한다 (2026-11-08)
    @FocusState private var searchFocused: Bool
    /// 키보드가 가린 캔버스 높이 — 결과 목록 끝을 키보드 위까지 스크롤하기 위한 아래 여백
    @Environment(\.rtKeyboardInset) private var keyboardInset
    @Environment(\.rtSheetDismiss) private var dismiss
    @State private var dragY: CGFloat = 0   // 손잡이 끌어내리기 (SheetShell 과 같은 규칙)
    @GestureState private var dragging = false

    public init(model: RTAppModel? = nil) {
        self.model = model
        self.added = model?.added ?? ["flow"]
        self.results = model?.searchResults
        self.searching = model?.searching ?? false
        self.searchError = model?.searchError
        self.resultsQuery = model?.resultsQuery
        self.typedQuery = model?.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        self.recentQueries = model?.recentQueries ?? []
        self.isLive = model?.searchProvider != nil
    }

    /// 검색 진행 중 표시 (라이브 한정 — 데모 오라클 불변).
    var isSearching: Bool { isLive && searching }

    /// 검색칸이 비어 있으면(라이브) 결과 대신 최근 검색어 목록 — 목록이 없으면 공란.
    /// 검색 중이면 search() 가 검색칸을 채우므로 여기 해당하지 않는다.
    var showsRecent: Bool { isLive && typedQuery.isEmpty }

    /// 렌더되는 최근 검색어 (실패 안내가 떠 있으면 안내가 먼저)
    var recentRows: [String] {
        guard showsRecent, !searching, searchError == nil else { return [] }
        return recentQueries
    }

    /// "검색 결과 · N건" 라벨 (nil = 숨김). 라이브: 검색 중 "검색 중…" / 최근 검색어 / 이력없음 숨김 / 결과 실제 개수.
    /// 데모는 시안 32.
    var countLabel: String? {
        if isLive {
            if searching { return "검색 중…" }
            if showsRecent { return recentRows.isEmpty ? nil : "최근 검색" }
            guard let results else { return nil }
            if let resultsQuery, resultsQuery != typedQuery { return "이전 검색 · \(resultsQuery)" }
            return "검색 결과 · \(results.count)건"
        }
        return "검색 결과 · 32건"
    }

    /// 실패 안내 (라이브 한정, 검색 중이 아닐 때). 결과 영역에 "다시 시도" 와 함께 표시.
    var errorLabel: String? {
        guard isLive, !searching else { return nil }
        return searchError
    }

    /// 0건 안내 (라이브 한정 — 검색이 정상 완료됐는데 비었을 때만. nil 이력없음과 구분).
    var emptyLabel: String? {
        guard isLive, !showsRecent, !searching, searchError == nil, let results, results.isEmpty else { return nil }
        return "검색 결과가 없어요"
    }

    /// 렌더되는 행 제목 — 라이브는 실 결과(없으면 공란), 데모는 시안 5권.
    var rowTitles: [String] {
        if isLive { return showsRecent ? [] : results?.map(\.title) ?? [] }
        return Self.searchRows.map(\.title)
    }

    // 데모 검색 결과 (prototype SEARCH_ROWS)
    static let searchRows: [(key: String, title: String, meta: String)] = [
        ("flow", "몰입", "미하이 칙센트미하이 · 한울림"),
        ("farewell", "작별하지 않는다", "한강 · 문학동네"),
        ("money", "돈의 심리학", "모건 하우절 · 인플루엔셜"),
        ("light", "우리가 빛의 속도로 갈 수 없다면", "김초엽 · 허블"),
        ("trend", "트렌드 코리아 2026", "김난도 외 · 미래의창"),
    ]

    static let searchCovers: [String: AnyView] = [
        "flow": AnyView(SearchCover.flow), "farewell": AnyView(SearchCover.farewell),
        "money": AnyView(SearchCover.money), "light": AnyView(SearchCover.light),
        "trend": AnyView(SearchCover.trend),
    ]

    public var body: some View {
        VStack {
            Spacer().frame(height: 96)
            VStack(spacing: 0) {
                RoundedRectangle(cornerRadius: 99).fill(Color(hex: 0xE2DCCB))
                    .frame(width: 40, height: 4)
                    .padding(.top, 10)
                HStack {
                    Text("책 추가").font(.sans(20, 900)).tracking(20 * -0.02).foregroundColor(RT.ink)
                    Spacer()
                    RoundedRectangle(cornerRadius: 9).fill(RT.segBg)
                        .frame(width: 32, height: 32)
                        .overlay(RTIcon(["M6 6l12 12M18 6L6 18"], size: 14, stroke: RT.muted, lineWidth: 2.4, cap: .round, join: .miter))
                        .contentShape(Rectangle())
                        .onTapGesture { model?.closeSheet() }
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("닫기")
                        .accessibilityAddTraits(.isButton)
                }
                .padding(EdgeInsets(top: 15, leading: 24, bottom: 14, trailing: 24))
                VStack(alignment: .leading, spacing: 11) {
                    HStack(spacing: 10) {
                        RTIcon(["M20 20l-3.6-3.6"], size: 18, stroke: RT.muted, lineWidth: 2)
                            .overlay(Circle().stroke(RT.muted, lineWidth: 2 * 18 / 24)
                                .frame(width: 14 * 18 / 24, height: 14 * 18 / 24).offset(x: -18 / 24, y: -18 / 24))
                            .contentShape(Rectangle())
                            // 돋보기 탭 = 검색 (키보드 리턴과 동일 — 키보드를 내린 뒤에도 트리거 가능)
                            .onTapGesture { if let model { Task { await model.search(model.searchQuery) } } }
                        if isLive, let model {
                            // 라이브 검색 (실기기·rtapp — 알라딘 프록시). 기본 공란(placeholder).
                            TextField("책 · 저자 검색", text: Binding(
                                get: { model.searchQuery },
                                set: { model.searchQuery = $0 }))
                                .textFieldStyle(.plain)
                                .font(.sans(15, 500)).foregroundColor(RT.ink)
                                .submitLabel(.search)   // 키보드 리턴 키 = "검색" (제출이 트리거임을 드러냄)
                                .onSubmit { Task { await model.search(model.searchQuery) } }
                                .focused($searchFocused)
                                // 시트가 다 올라온 뒤(rtSheetUp 0.55초) 선택 — 바로 선택하면 키보드 준비가 시트 첫 프레임을 막아
                                // + 를 누른 뒤 189ms 동안 무반응이었다(시뮬레이터 실측)
                                .onAppear { DispatchQueue.main.asyncAfter(deadline: .now() + 0.55) { searchFocused = true } }
                                .accessibilityIdentifier("addbook.search")
                        } else {
                            // 데모(rtshot 오라클) — 시안 "몰입" 프리필 + 커서
                            Text("몰입").font(.sans(15, 500)).foregroundColor(RT.ink)
                            Rectangle().fill(RT.green).frame(width: 2, height: 19)
                                .rtBlink(duration: 1.1)
                            Spacer()
                        }
                    }
                    .padding(.horizontal, 15)
                    .frame(height: 50)
                    .background(RT.surface)
                    .clipShape(RoundedRectangle(cornerRadius: 14))
                    .overlay(RoundedRectangle(cornerRadius: 14).stroke(RT.green, lineWidth: 1.5))
                    .shadow(color: Color(hex: 0x16140F, alpha: 0.05), radius: 3, x: 0, y: 2)
                    // 카운트 — 라이브+이력없음이면 숨김(공란), 검색 중이면 스피너+"검색 중…", 그 외 실제 개수/시안 32
                    if let countLabel {
                        HStack(spacing: 6) {
                            if isSearching {
                                ProgressView().controlSize(.small)
                            }
                            Text(countLabel)
                                .lineLimit(1)
                                .font(.mono(10.5, 500)).tracking(10.5 * 0.06)
                                .foregroundColor(RT.faintText)
                                .accessibilityIdentifier("addbook.count")
                        }
                    }
                }
                .padding(EdgeInsets(top: 0, leading: 24, bottom: 12, trailing: 24))
                Group {
                    if isLive {
                        // 라이브: 실패 안내(+다시 시도) > 0건 안내 > 실 결과. 이력 없으면(nil) 공란.
                        if let errorLabel {
                            statusBlock(errorLabel, retry: true)
                        } else if showsRecent {
                            ScrollView(showsIndicators: false) {
                                VStack(spacing: 0) {
                                    ForEach(recentRows, id: \.self) { recentRow($0) }
                                }
                                .padding(.bottom, keyboardInset)
                            }
                        } else if let emptyLabel {
                            statusBlock(emptyLabel, retry: false)
                        } else if let results {
                            ScrollView(showsIndicators: false) {
                                VStack(spacing: 0) {
                                    ForEach(results, id: \.isbn) { hit in
                                        row(cover: AnyView(liveCover(hit)),
                                            title: hit.title, meta: "\(hit.author) · \(hit.publisher)",
                                            added: added.contains(hit.isbn),
                                            toggle: { model?.toggleAdd(hit.isbn) })
                                    }
                                }
                                .padding(.bottom, keyboardInset)   // 키보드가 떠도 마지막 행까지 키보드 위로 스크롤
                            }
                        }
                    } else {
                        // 데모(오라클) — 시안 5권 정적
                        VStack(spacing: 0) {
                            ForEach(Array(Self.searchRows.enumerated()), id: \.offset) { _, r in
                                row(cover: Self.searchCovers[r.key] ?? AnyView(EmptyView()),
                                    title: r.title, meta: r.meta,
                                    added: added.contains(r.key),
                                    toggle: { model?.toggleAdd(r.key) })
                            }
                        }
                    }
                }
                .padding(EdgeInsets(top: 0, leading: 16, bottom: 20, trailing: 16))
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity)
            .background(
                UnevenRoundedRectangle(topLeadingRadius: 26, topTrailingRadius: 26)
                    .fill(RT.sheet)
                    .shadow(color: Color.black.opacity(0.28), radius: 23, x: 0, y: -14)
            )
            .overlay(alignment: .top) {
                if let dismiss {
                    Color.clear
                        .frame(height: 26)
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

    // 검색 실패·0건 안내 — 결과 영역 상단. 실패면 "다시 시도" (마지막 쿼리 재검색).
    // 식별자는 말단 요소에만 (lessons/swiftui-accessibility-identifier-container.md)
    func statusBlock(_ message: String, retry: Bool) -> some View {
        VStack(spacing: 12) {
            Text(message)
                .font(.sans(13.5, 500)).foregroundColor(RT.muted)
                .multilineTextAlignment(.center)
                .accessibilityIdentifier(retry ? "addbook.error" : "addbook.empty")
            if retry {
                Button {
                    if let model { Task { await model.retrySearch() } }
                } label: {
                    Text("다시 시도")
                        .font(.sans(13, 700)).foregroundColor(RT.ctaText)
                        .padding(.horizontal, 16)
                        .frame(height: 34)
                        .background(Capsule().fill(RT.green))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("addbook.retry")
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 28)
    }

    // 최근 검색어 한 줄 — 누르면 그 검색어로 다시 검색, × 는 그 검색어만 지운다 (44pt 터치 영역)
    func recentRow(_ q: String) -> some View {
        HStack(spacing: 12) {
            RTIcon(["M20 20l-3.6-3.6"], size: 15, stroke: RT.faint, lineWidth: 2)
                .overlay(Circle().stroke(RT.faint, lineWidth: 2 * 15 / 24)
                    .frame(width: 14 * 15 / 24, height: 14 * 15 / 24).offset(x: -15 / 24, y: -15 / 24))
            Text(q).font(.sans(15, 500)).foregroundColor(RT.ink).lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("addbook.recent")
            RTIcon(["M6 6l12 12M18 6L6 18"], size: 12, stroke: RT.faintText, lineWidth: 2.2, cap: .round, join: .miter)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
                .onTapGesture { model?.removeRecentQuery(q) }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(q) 지우기")
                .accessibilityAddTraits(.isButton)
                .accessibilityIdentifier("addbook.recent.remove")
        }
        .padding(.leading, 8)
        .frame(height: 48)
        .overlay(alignment: .bottom) { Rectangle().fill(RT.hair).frame(height: 1).padding(.leading, 8) }
        .contentShape(Rectangle())
        .onTapGesture { if let model { Task { await model.search(q) } } }
    }

    // 라이브 검색 표지 — 알라딘 커버 URL (실패 시 크라프트 그라데이션)
    func liveCover(_ hit: RTBookHit) -> some View {
        AsyncImage(url: URL(string: RTCoverURL.fullSize(hit.coverUrl))) { image in
            image.resizable().aspectRatio(contentMode: .fill)
        } placeholder: {
            RT.kraftGrad(CGSize(width: 46, height: 64))
        }
        .frame(width: 46, height: 64)
        .clipped()
    }

    func row(cover: AnyView, title: String, meta: String, added: Bool, toggle: @escaping () -> Void = {}) -> some View {
        HStack(spacing: 13) {
            cover
                .frame(width: 46, height: 64)
                .clipShape(RoundedRectangle(cornerRadius: 3))
                .shadow(color: Color.black.opacity(0.25), radius: 4, x: 0, y: 4)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.sans(14.5, 700)).foregroundColor(RT.ink)
                Text(meta).font(.sans(12, 400)).foregroundColor(RT.muted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Group {
                if added {
                    Circle().fill(RT.green)
                        .frame(width: 32, height: 32)
                        .overlay(RTIcon(RTIconPath.check, size: 15, stroke: RT.ctaText, lineWidth: 2.8))
                        .shadow(color: Color(hex: 0x26413A, alpha: 0.5), radius: 4.5, x: 0, y: 4)
                        .rtPop(duration: 0.4)   // v5Pop 추가됨 ✓
                } else {
                    Circle().fill(RT.segBg)
                        .frame(width: 32, height: 32)
                        .overlay(RTIcon(RTIconPath.plus, size: 15, stroke: RT.muted, lineWidth: 2.6))
                }
            }
            .contentShape(Circle())
            .onTapGesture { toggle() }
        }
        .padding(EdgeInsets(top: 11, leading: 8, bottom: 11, trailing: 8))
        .background(RoundedRectangle(cornerRadius: 13).fill(added ? RT.greenTint : Color.clear))
        // 행 어디를 눌러도 추가 (32pt 원만 눌리던 것 — 축소 배율 적용 시 약 31pt). 해제는 ✓ 원으로만.
        .contentShape(Rectangle())
        .onTapGesture { if !added { toggle() } }
    }
}
