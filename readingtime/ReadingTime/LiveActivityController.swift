import Foundation
import ActivityKit
import RTViews
import os.log

// 잠금 화면 Live Activity 수명 관리 — 엎기 세션과 동기화.
// 기록 중엔 startedAt(=now−elapsed) 기준으로 시스템이 잠금 화면에서 초를 자동으로 굴리고,
// 일시정지/재개/종료는 앱 프로세스(keep-alive 로 백그라운드 생존)가 update/end 로 반영한다.
// 갱신은 무음(alertConfiguration 미사용) — 실기기 실측상 웨이크 효과 없이 사운드만 냈음.
@MainActor
final class LiveActivityController {
    private var activity: Activity<RTReadingActivityAttributes>?
    private var last: RTLockScreenState?

    /// 세션 상태 변화에 맞춰 시작/갱신/종료. 초 틱마다 불려도 내용(RTLockScreenState)이 같으면 아무것도 하지 않는다.
    /// flip·tap 공통 — 잠금 화면에서 어느 모드든 타이머 현황이 보여야 한다 (실기기 피드백).
    func sync(_ next: RTLockScreenState?) {
        _ = syncTask(next)
    }

    /// 잠금 화면 갱신이 ActivityKit 에 전달될 때까지 기다린다 — 백그라운드 종료 직전(엎기 대기 만료)용.
    func syncAndWait(_ next: RTLockScreenState?) async {
        await syncTask(next)?.value
    }

    private func syncTask(_ next: RTLockScreenState?) -> Task<Void, Never>? {
        guard let next else {
            return endTask()
        }
        guard next != last else { return nil }
        last = next
        // 잠금 화면에서 밀어 지웠거나 8시간이 지나 시스템이 끝낸 활동은 갱신해도 나타나지 않는다 — 다시 등록한다.
        // 상태가 바뀔 때만 여기까지 오므로 지운 배너가 바로 되살아나지는 않는다.
        if let a = activity, a.activityState == .ended || a.activityState == .dismissed {
            RTDbg.p("la: 사라진 활동 — 다시 등록 id=\(a.id)")
            activity = nil
        }

        let key = next.paused ? (next.flipIdle ? "paused·대기 종료" : "paused") : "recording"
        let state = RTReadingActivityAttributes.ContentState(
            paused: next.paused,
            startedAt: next.startedAt,
            pausedElapsed: next.pausedElapsed,
            tapMode: next.tapMode,
            flipIdle: next.flipIdle
        )
        if let activity {
            // alertConfiguration 제거 — 실기기 실측(2026-07-04): 화면 웨이크 효과는 없고
            // 사운드만 냄(사용자 불만). 상태 갱신은 무음으로 충분.
            RTDbg.p("la: 갱신 (\(key))")
            return Task { await activity.update(ActivityContent(state: state, staleDate: nil)) }
        } else if let old = Activity<RTReadingActivityAttributes>.activities.first(where: {
            $0.attributes.bookTitle == next.bookTitle && ($0.activityState == .active || $0.activityState == .stale)
        }) {
            // 앱이 꺼졌다 살아났다 — 이전 프로세스가 띄운 같은 책의 활동을 이어받는다. 지우고 새로 등록하면, 잠금 화면 버튼이
            // 백그라운드에서 앱을 깨운 경우 등록이 거절될 때(visibility) 잠금 화면에서 타이머가 사라진다 (2026-12-25 점검).
            RTDbg.p("la: 이전 프로세스 활동 이어받기 id=\(old.id) (\(key))")
            activity = old
            return Task {
                await old.update(ActivityContent(state: state, staleDate: nil))
                for a in Activity<RTReadingActivityAttributes>.activities where a.id != old.id {
                    await a.end(nil, dismissalPolicy: .immediate)
                }
            }
        } else {
            RTDbg.p("la: 등록 시도 (\(key), enabled=\(ActivityAuthorizationInfo().areActivitiesEnabled))")
            // 이 프로세스엔 활동이 없는데 남아 있는 것 = 앱 종료 전 프로세스의 활동 — 복원 세션이 새로 등록하면
            // 예전 '기록 중' 활동이 잠금 화면에 같이 남아 계속 흘렀다 (2026-11-08 검토). 등록 전에 정리한다.
            for a in Activity<RTReadingActivityAttributes>.activities {
                RTDbg.p("la: 이전 프로세스 활동 정리 id=\(a.id)")
                Task { await a.end(nil, dismissalPolicy: .immediate) }
            }
            do {
                let a = try Activity.request(
                    attributes: RTReadingActivityAttributes(bookTitle: next.bookTitle),
                    content: ActivityContent(state: state, staleDate: nil)
                )
                activity = a
                Self.log.info("live activity 등록 성공 id=\(a.id, privacy: .public) enabled=\(ActivityAuthorizationInfo().areActivitiesEnabled, privacy: .public)")
                RTDbg.p("la: 등록 성공 id=\(a.id)")
            } catch {
                // 실패 래치 방지 — last 를 되돌려 다음 sync(경과 틱 포함)에서 재시도.
                // (기존엔 실패해도 상태가 커밋돼 다음 상태 전환까지 LA 부재가 고착됐음)
                last = nil
                Self.log.error("live activity 등록 실패: \(String(describing: error), privacy: .public)")
                RTDbg.p("la: 등록 실패 — \(String(describing: error))")
            }
            return nil
        }
    }

    private static let log = Logger(subsystem: "com.leftjap.readingtime", category: "liveactivity")

    func end() { _ = endTask() }

    private func endTask() -> Task<Void, Never> {
        last = nil
        let mine = activity
        activity = nil
        return Task {
            if let mine {
                RTDbg.p("la: 종료 id=\(mine.id)")
                await mine.end(nil, dismissalPolicy: .immediate)
            }
            // 크래시/강제종료 후 잔존하는 좀비 Live Activity 일괄 정리
            for a in Activity<RTReadingActivityAttributes>.activities where a.id != mine?.id {
                Self.log.info("좀비 live activity 정리 id=\(a.id, privacy: .public)")
                RTDbg.p("la: 좀비 정리 id=\(a.id)")
                await a.end(nil, dismissalPolicy: .immediate)
            }
        }
    }
}
