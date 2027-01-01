import Foundation

// 날짜 상세 시트 로직 — PWA stats.js sessionToWorkoutEntry/mergeWorkoutEntries +
// day-detail-sheet.js formatDayLabel 1:1 포팅 (§9-1·§5-2 날짜 탭 바텀시트).

public struct GymDayEntryEx: Equatable, Sendable {
    public var n: String          // 운동명
    public var s: String          // 요약 ("2세트 · 1,250kg" / "30분 · 3.2km" / "—")
    public var key: String
    public var kind: String       // "weight" | "cardio"
    public var setCount: Int
    public var vol: Double
    public var durSec: Double
    public var distKm: Double
}

public struct GymDayEntry: Equatable, Sendable {
    public var tag: String        // 부위 풀네임 ("가슴 · 어깨")
    public var vol: Double
    public var min: Int
    public var pr: Int
    public var ex: [GymDayEntryEx]
    public var sessionId: String?
}

public enum GymDayDetailLogic {

    static let nf: NumberFormatter = {
        let f = NumberFormatter(); f.numberStyle = .decimal; f.maximumFractionDigits = 0; return f
    }()
    public static func loc(_ v: Double) -> String { nf.string(from: NSNumber(value: v.rounded())) ?? "\(Int(v))" }

    // 세션 → 상세 entry. done 0 종목 제외, cardio 는 시간·거리 표기 (stats.js formatExEntrySpec).
    public static func entry(for storedSession: GymSession, custom: [GymCustomExercise], now: Int64? = nil) -> GymDayEntry {
        let session = GymAssistedLoad.projected(storedSession, custom: custom)
        var ex: [GymDayEntryEx] = []
        var prCount = 0
        for b in session.blocks where b.type == "single" {
            let doneSets = b.sets.filter(\.done)
            guard !doneSets.isEmpty else { continue }
            prCount += doneSets.filter(\.pr).count
            let name = GymExercises.resolveName(b.exerciseId, custom: custom)
            let first = doneSets[0]
            // 유산소 — 있는 값만 쓴다 (거리 먼저, 사용자 2026-09-17). 거리만 받게 된 뒤(2026-09-26)
            // 시간 없는 기록이 정상이라, 시간 유무가 아니라 장비로 가른다. 값이 전혀 없으면 "—".
            if first.duration != nil || GymExercises.def(b.exerciseId, custom: custom)?.equipment == "cardio" {
                ex.append(GymDayEntryEx(n: name, s: GymSessionLogic.cardioSummary(distanceKm: first.distance,
                                                                                   durationSec: first.duration),
                                        key: b.exerciseId, kind: "cardio", setCount: doneSets.count,
                                        vol: 0, durSec: first.duration ?? 0, distKm: first.distance ?? 0))
                continue
            }
            if GymAssistedLoad.isAssisted(b, custom: custom) {
                let total = GymAssistedLoad.estimatedTotal(doneSets)
                let label = total.map { "추정 \(loc($0))kg" } ?? "당시 체중 없음 · 추정값 없음"
                ex.append(GymDayEntryEx(n: name, s: "\(doneSets.count)세트 · \(label)", key: b.exerciseId,
                                       kind: total == nil ? "assisted-unknown" : "assisted", setCount: doneSets.count,
                                       vol: total ?? 0, durSec: 0, distKm: 0))
                continue
            }
            let total = doneSets.reduce(0.0) { $0 + $1.volume }
            let label = total > 0 ? "\(doneSets.count)세트 · \(loc(total))kg" : "\(doneSets.count)세트"
            ex.append(GymDayEntryEx(n: name, s: label, key: b.exerciseId, kind: "weight",
                                    setCount: doneSets.count, vol: total, durSec: 0, distKm: 0))
        }
        let tag = session.tags.map { GymExercises.partName($0) }.joined(separator: " · ")
        // 진행 중 세션은 합계가 아직 저장되지 않았다 — 지금까지의 값으로 채운다.
        let live = session.status == .active
        let vol = live ? session.blocks.reduce(0.0) { $0 + $1.sets.filter(\.done).reduce(0.0) { $0 + $1.externalVolume } }
                       : session.totalVolume
        let min = live ? now.flatMap { n in session.startTime.map { max(1, Int((Double(n - $0) / 60_000).rounded())) } } ?? 0
                       : session.durationMin
        return GymDayEntry(tag: tag, vol: vol, min: min,
                           pr: prCount, ex: ex, sessionId: session.id)
    }

    // 같은 날 다중 세션 병합 — vol/min/pr 합산, 같은 종목 행 합침 (stats.js mergeWorkoutEntries).
    public static func merged(_ entries: [GymDayEntry]) -> GymDayEntry {
        guard !entries.isEmpty else {
            return GymDayEntry(tag: "", vol: 0, min: 0, pr: 0, ex: [], sessionId: nil)
        }
        if entries.count == 1 { return entries[0] }
        var vol = 0.0, min = 0, pr = 0
        var tag = ""
        var sessionId: String? = nil
        var byKey: [String: GymDayEntryEx] = [:]
        var order: [String] = []
        for e in entries {
            vol += e.vol; min += e.min; pr += e.pr
            if tag.isEmpty, !e.tag.isEmpty { tag = e.tag }
            if let sid = e.sessionId { sessionId = sid }
            for item in e.ex {
                let k = "\(item.key)::\(item.kind)"
                guard var existing = byKey[k] else {
                    byKey[k] = item; order.append(k); continue
                }
                if item.kind == "cardio" {
                    existing.durSec += item.durSec
                    existing.distKm += item.distKm
                    existing.s = GymSessionLogic.cardioSummary(distanceKm: existing.distKm,
                                                               durationSec: existing.durSec)
                } else {
                    existing.setCount += item.setCount
                    existing.vol += item.vol
                    if item.kind == "assisted-unknown" {
                        existing.s = "\(existing.setCount)세트 · 당시 체중 없음 · 추정값 없음"
                    } else {
                        let prefix = item.kind == "assisted" ? "추정 " : ""
                        existing.s = "\(existing.setCount)세트 · \(prefix)\(loc(existing.vol))kg"
                    }
                }
                byKey[k] = existing
            }
        }
        return GymDayEntry(tag: tag, vol: vol, min: min, pr: pr,
                           ex: order.compactMap { byKey[$0] }, sessionId: sessionId)
    }

    // "5월 6일 · 수요일" (day-detail-sheet.js formatDayLabel).
    static let weekdayKor = ["일", "월", "화", "수", "목", "금", "토"]
    public static func dayLabel(_ iso: String) -> String {
        let parts = iso.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return "" }
        var c = DateComponents(); c.year = parts[0]; c.month = parts[1]; c.day = parts[2]
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Asia/Seoul")!
        guard let d = cal.date(from: c) else { return "" }
        let wd = weekdayKor[cal.component(.weekday, from: d) - 1]
        return "\(parts[1])월 \(parts[2])일 · \(wd)요일"
    }
}
