import SwiftUI
import GymCore

// 시트 공통 — 어두운 배경은 상태바까지, 시트 표면은 화면 맨 아래까지 덮는다.
// 안전 영역 안쪽만 칠하면 위에는 흰 띠가, 아래에는 12pt 틈이 남는다.
struct SheetBackdrop: View {
    var opacity: Double = 0.42
    let onTap: () -> Void
    var body: some View {
        Color(oklch: 0.22, 0.008, 60).opacity(opacity)
            .ignoresSafeArea()
            .contentShape(Rectangle())
            .onTapGesture(perform: onTap)
            .transition(.opacity)
    }
}
struct SheetSurface: View {
    var shadow: Double = 0.4
    var radius: CGFloat = 25
    var y: CGFloat = -10
    var body: some View {
        UnevenRoundedRectangle(cornerRadii: .init(topLeading: GY.rXl, topTrailing: GY.rXl))
            .fill(GY.card)
            .shadow(color: Color(hex: 0x14120E).opacity(shadow), radius: radius, y: y)
            .ignoresSafeArea(edges: .bottom)
    }
}

// 부위 칩 7개(…·유산소)가 375pt 폭에 가로 스크롤 없이 들어가야 한다 — 간격 8·좌우 15 였을 때
// 총 452pt 로 유산소가 화면 밖이었다 (2026-09-10 실측). 간격만 줄여선 모자라 칩 여백도 줄인다.
// 운동 추가와 관리 화면이 같이 쓴다.
struct PartChipsRow: View {
    let active: String
    var counts: [String: Int] = [:]     // 부위별 고른 종목 수 — 다른 부위를 보는 동안에도 보이게
    let onTap: (String) -> Void

    private var chips: some View {
        HStack(spacing: 5) {
            ForEach(GymExercises.partOrder, id: \.self) { pid in
                let on = pid == active, n = counts[pid] ?? 0
                Button { onTap(pid) } label: {
                    Text(GymExercises.partName(pid))
                        .font(.sans(14, on ? 600 : 500))
                        .lineLimit(1).fixedSize()
                        .foregroundStyle(on ? GY.ink1 : GY.ink3)
                        .padding(.horizontal, 10).padding(.vertical, 8)
                        .background(on ? GY.crailSoft : GY.card, in: Capsule())
                        .overlay(Capsule().strokeBorder(on ? GY.crailBase : GY.line, lineWidth: 1))
                        .overlay(alignment: .topTrailing) {
                            if n > 0 {
                                Text("\(n)").font(.mono(10.5, 700)).foregroundStyle(.white)
                                    .frame(minWidth: 17, minHeight: 17)
                                    .background(GY.crailDeep, in: Circle())
                                    .offset(x: 3, y: -7)
                            }
                        }
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(GymExercises.partName(pid))
                .accessibilityValue(n > 0 ? "\(n)개 선택" : "")
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(.horizontal, 18).padding(.top, 8)   // 위 8 = 개수 표시가 잘리지 않을 자리
        .fixedSize(horizontal: true, vertical: false)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    var body: some View {
        // 스냅샷 모드는 평면 (ImageRenderer 가 ScrollView 내부 미렌더)
        if GymSnapshot.isActive {
            chips.frame(width: 390, alignment: .leading).clipped()
        } else {
            ScrollView(.horizontal, showsIndicators: false) { chips }
        }
    }
}

// 운동 추가 (spec §6-2). 부위 칩 → 종목 리스트 (숨김/삭제 제외·관리 순서 반영).
// 첫 화면(picks 있음)은 고르기만 하고 아래 버튼으로 시작한다. 운동 중에는 누르는 즉시 추가/제거된다.
struct AddExerciseSheet: View {
    @ObservedObject var model: GymAppModel
    @State var part: String
    var picks: Binding<[String]>?
    var onDone: () -> Void

    init(model: GymAppModel, initialPart: String = "chest", picks: Binding<[String]>? = nil,
         onDone: @escaping () -> Void = {}) {
        self.model = model
        _part = State(initialValue: initialPart)
        self.picks = picks
        self.onDone = onDone
    }

    /// 종목 옆 값 — 직전에 한 값. 처음 하는 종목만 기본값을 보여 준다.
    static func meta(_ def: GymExerciseDef, prev: GymBlock? = nil) -> String {
        let s = prev?.sets.first { $0.done } ?? prev?.sets.first
        let w = s?.weight ?? def.defaultWeight, r = s?.reps ?? def.defaultReps
        switch def.equipment {
        case "cardio":
            guard let s else { return "시간 (분)" }
            return GymSessionLogic.cardioSummary(distanceKm: s.distance, durationSec: s.duration)
        case "assisted":   return String(format: "보조 %gkg × %d회", w, r)
        case "bodyweight": return "자체 × \(r)회"
        default:           return String(format: "%gkg × %d회", w, r)
        }
    }

    private func isOn(_ id: String) -> Bool { picks?.wrappedValue.contains(id) ?? model.hasExercise(id) }
    private func tap(_ id: String) {
        guard let picks else { model.toggleExercise(id); return }
        if let i = picks.wrappedValue.firstIndex(of: id) { picks.wrappedValue.remove(at: i) }
        else { picks.wrappedValue.append(id) }
        model.pickHaptic()
    }
    private var counts: [String: Int] {
        Dictionary(uniqueKeysWithValues: GymExercises.partOrder.map { p in
            (p, model.selectableExercises(part: p).filter { isOn($0.id) }.count)
        })
    }

    var listColumn: some View {
        let items = model.selectableExercises(part: part)
        return VStack(spacing: 0) {
            if items.isEmpty {
                Text("이 부위에 표시할 종목이 없습니다")
                    .font(.sans(14, 500)).foregroundStyle(GY.ink4)
                    .padding(.vertical, 24)
            }
            ForEach(Array(items.enumerated()), id: \.element.id) { i, def in
                let on = isOn(def.id)
                let recorded = picks == nil && model.hasRecord(def.id)   // 이미 한 종목은 여기서 못 끈다
                Button { tap(def.id) } label: {
                    HStack(spacing: 12) {
                        HStack(alignment: .firstTextBaseline) {
                            Text(def.name).font(.sans(16, 500)).foregroundStyle(GY.ink1).lineLimit(1)
                            Spacer(minLength: 8)
                            Text(recorded ? "기록 있음" : Self.meta(def, prev: model.prevBlock(forExercise: def.id)))
                                .font(.mono(13, 500)).foregroundStyle(recorded ? GY.crailDeep : GY.ink4)
                                .lineLimit(1).fixedSize()
                        }
                        // 토글 스위치 (mock .ex-toggle 36×22)
                        Capsule().fill(on ? GY.crailBase : GY.line)
                            .frame(width: 36, height: 22)
                            .overlay(alignment: on ? .trailing : .leading) {
                                Circle().fill(GY.card)
                                    .shadow(color: Color(hex: 0x14120E).opacity(0.15), radius: 2, y: 1)
                                    .padding(2)
                            }
                            .opacity(recorded ? 0.45 : 1)
                    }
                    .padding(.vertical, 14).padding(.horizontal, 12)
                    .overlay(alignment: .top) {
                        if i > 0 { Rectangle().fill(GY.lineSoft).frame(height: 1) }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("addex-\(def.id)")
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(.horizontal, 12)
    }

    private var doneButton: some View {
        let n = picks?.wrappedValue.count
        let enabled = n != 0
        return Button(action: onDone) {
            Text(n.map { $0 == 0 ? "종목을 골라 주세요" : "\($0)개로 시작" } ?? "완료")
                .font(.sans(16, 600))
                .foregroundStyle(enabled ? Color(hex: 0xFBF8F2) : GY.ink3)
                .frame(maxWidth: .infinity).frame(height: 52)
                .background(enabled ? GY.ink1 : GY.sunken, in: RoundedRectangle(cornerRadius: GY.rMd))
        }
        .buttonStyle(.plain).disabled(!enabled)
        .accessibilityIdentifier(picks == nil ? "exercise-sheet-done" : "session-start-picked")
        .padding(.horizontal, 20).padding(.top, 10)
    }

    var body: some View {
        VStack(spacing: 0) {
            if picks == nil {   // 첫 화면의 목록은 내려 닫을 수 있는 시트가 아니다 — 손잡이를 그리지 않는다
                Capsule().fill(GY.line).frame(width: 38, height: 4).padding(.bottom, 8)
            }
            PartChipsRow(active: part, counts: counts) { part = $0 }
            if GymSnapshot.isActive {
                listColumn.clipped()
                Spacer(minLength: 0)
            } else {
                ScrollView { listColumn }.padding(.top, 12)
            }
            doneButton
        }
        .padding(.top, 14).padding(.bottom, 22)
        .frame(maxWidth: .infinity)
        // 첫 화면은 제목 아래 남은 높이를 다 쓰고, 운동 중 시트는 화면의 66% (mock height:66%).
        .frame(height: picks == nil ? HomeScreenView.screenHeight * 0.66 : nil)
        .background { SheetSurface(shadow: 0.18, radius: 20, y: -8) }
    }
}

// 액션 시트 (spec §6-9, mocks #actionSheet 정합). 파괴 액션은 선택 → 확인 2단계.
struct GymActionItem: Identifiable {
    let id: String
    let label: String
    var danger: Bool = false
}

struct GymActionSheet: View {
    let title: String
    let items: [GymActionItem]
    let onSelect: (String) -> Void
    let onCancel: () -> Void
    @State private var confirming: GymActionItem? = nil

    var body: some View {
        VStack(spacing: 0) {
            Capsule().fill(GY.line).frame(width: 38, height: 4).padding(.bottom, 14)
            Text(title).font(.sans(14, 600)).foregroundStyle(GY.ink3).padding(.bottom, 14)
            VStack(spacing: 6) {
                if let c = confirming {
                    // 확인 단계 — danger solid 버튼 (mock .action-confirm)
                    Button { onSelect(c.id) } label: {
                        Text("\(c.label) 확인").font(.sans(16, 600)).foregroundStyle(.white)
                            .frame(maxWidth: .infinity).frame(height: 50)
                            .background(GY.danger, in: RoundedRectangle(cornerRadius: GY.rMd))
                    }.buttonStyle(.plain).accessibilityIdentifier("action-confirm")
                } else {
                    ForEach(items) { item in
                        Button {
                            if item.danger { confirming = item } else { onSelect(item.id) }
                        } label: {
                            Text(item.label).font(.sans(16, item.danger ? 600 : 500))
                                .foregroundStyle(item.danger ? GY.danger : GY.ink1)
                                .frame(maxWidth: .infinity).frame(height: 50)
                                .background(GY.sunken, in: RoundedRectangle(cornerRadius: GY.rMd))
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("action-\(item.id)")
                    }
                }
            }
            Button(action: onCancel) {
                Text("취소").font(.sans(15, 600)).foregroundStyle(GY.ink3)
                    .frame(maxWidth: .infinity).frame(height: 48)
                    .background(GY.card, in: RoundedRectangle(cornerRadius: GY.rMd))
                    .overlay(RoundedRectangle(cornerRadius: GY.rMd).strokeBorder(GY.line, lineWidth: 1))
            }
            .buttonStyle(.plain).accessibilityIdentifier("action-cancel")
            .padding(.top, 14)
        }
        .padding(.top, 12).padding(.horizontal, 16).padding(.bottom, 24)
        .background {
            SheetSurface()
        }
    }
}
