import Foundation

// 실데이터 정본 (§6-④) — 등록 책 + 세션 기록. 개인 앱: JSON 영속(앱 타깃이 UserDefaults 배선).
// RTAppModel.userData 가 nil 이면 데모 모드 (rtshot/rtapp 픽셀 오라클 경로 불변).

public struct RTBook: Codable, Equatable, Sendable {
    public let isbn: String
    public var title: String
    public var author: String
    public var publisher: String
    public var coverUrl: String
    public var addedAt: Date
    public var finished: Bool
    public var rating: Int?
    public var finishedAt: Date?
    /// 밀리 편입 책 판별 (사용자 결정 2026-09-01 — 완독 시 서재 편입). 밀리 원천 book_id,
    /// 메타가 없던 책은 제목. 알라딘 매칭으로 isbn 이 실 ISBN 이 된 뒤에도 유지된다
    /// (상세의 '밀리의 서재' CTA·자동 기록 문법 분기 기준). 옵셔널 → 기존 JSON 하위호환.
    public var millieBookId: String?

    public init(isbn: String, title: String, author: String, publisher: String,
                coverUrl: String, addedAt: Date,
                finished: Bool = false, rating: Int? = nil, finishedAt: Date? = nil,
                millieBookId: String? = nil) {
        self.isbn = isbn
        self.title = title
        self.author = author
        self.publisher = publisher
        self.coverUrl = coverUrl
        self.addedAt = addedAt
        self.finished = finished
        self.rating = rating
        self.finishedAt = finishedAt
        self.millieBookId = millieBookId
    }
}

public struct RTSessionRecord: Codable, Equatable, Sendable {
    public var isbn: String?      // 기록 시점의 읽는 중 책 (없으면 nil)
    public var mode: String       // RTMode.rawValue ("flip"|"tap") | "manual"
    public var seconds: Int
    public var endedAt: Date
    public var pauseCount: Int

    // ── 읽은 위치 (작업지시서 §13) ──
    // 세션은 readingtime_userdata.data 의 JSON 스냅샷이라 SQL 스키마 변경 없이 필드 추가로 끝난다.
    // 전부 옵셔널 → 위치 없는 기존 기록도 그대로 디코드된다(하위호환). nil = 지도에 안 뜸.
    public var latitude: Double?
    public var longitude: Double?
    public var placeId: String?
    public var placeName: String?
    public var country: String?

    public init(isbn: String?, mode: String, seconds: Int, endedAt: Date, pauseCount: Int,
                latitude: Double? = nil, longitude: Double? = nil,
                placeId: String? = nil, placeName: String? = nil, country: String? = nil) {
        self.isbn = isbn
        self.mode = mode
        self.seconds = seconds
        self.endedAt = endedAt
        self.pauseCount = pauseCount
        self.latitude = latitude
        self.longitude = longitude
        self.placeId = placeId
        self.placeName = placeName
        self.country = country
    }
}

/// 위치 픽스 — 앱 셸(CoreLocation)이 locationProvider 로 공급하는 스냅샷 (§13·§16).
/// placeId 는 지도 클러스터 키(동 단위), placeName/country 는 표시용. Codable = 진행 중 세션(RTSession.place)에 실린다.
public struct RTPlaceFix: Codable, Equatable, Sendable {
    public let latitude: Double
    public let longitude: Double
    public let placeId: String
    public let placeName: String?
    public let country: String?

    public init(latitude: Double, longitude: Double, placeId: String,
                placeName: String? = nil, country: String? = nil) {
        self.latitude = latitude
        self.longitude = longitude
        self.placeId = placeId
        self.placeName = placeName
        self.country = country
    }
}

public struct RTUserData: Codable, Equatable, Sendable {
    public var books: [RTBook]
    public var sessions: [RTSessionRecord]
    /// 홈에서 지운 밀리 책 제목(정렬) · 완독 처리한 밀리 책(제목 → 시각). 2026-11-08 까지는 기기 UserDefaults 에만 있어
    /// 기기를 바꾸고 서버에서 복원하면 지운·완독한 밀리 카드가 되살아났다. nil = 없음 — 예전 스냅샷과 같은 모양이다.
    public var hiddenEbooks: [String]?
    public var finishedEbooks: [String: Date]?

    public init(books: [RTBook] = [], sessions: [RTSessionRecord] = []) {
        self.books = books
        self.sessions = sessions
    }

    /// 로컬 사본(rt.userData) 해석. 없거나 못 읽으면 빈 데이터로 시작하되 서버 복원 전까지 업로드를 막는다.
    /// 못 읽은 원본은 unreadable 로 돌려준다 — 앱이 따로 보관해야 다음 저장이 그 원본을 덮어써도 되살릴 수 있다.
    public static func loadLocal(_ raw: Data?) -> (data: RTUserData, needsRestore: Bool, unreadable: Data?) {
        guard let raw else { return (RTUserData(), true, nil) }
        let dec = JSONDecoder()
        dec.dateDecodingStrategy = .iso8601
        guard let saved = try? dec.decode(RTUserData.self, from: raw) else { return (RTUserData(), true, raw) }
        return (saved, false, nil)
    }
}

public extension Array where Element == RTBook {
    /// '읽는 중' 목록 정렬 — 완독 격자와 같은 고르기(최근·이름·별점)를 따른다. 최근 = 마지막으로 읽은 순(없으면 추가한 때),
    /// 별점은 다시 읽는 책에만 있어 같은 별점끼리는 최근순.
    func readingSortedForLibrary(_ sort: RTLibrarySort, lastRead: [String: Date]) -> [RTBook] {
        func key(_ b: RTBook) -> Date { Swift.max(b.addedAt, lastRead[b.isbn] ?? .distantPast) }
        let recent = enumerated().sorted {
            key($0.element) != key($1.element) ? key($0.element) > key($1.element) : $0.offset < $1.offset
        }.map(\.element)
        return sort == .recent ? recent : recent.sortedForLibrary(sort)
    }

    /// 서재 완독 정렬 — 프로토타입 규칙 정합: 최근(finishedAt, 없으면 addedAt)·
    /// 이름(ko 비교)·별점(내림차순, 동률은 원순서 안정)
    func sortedForLibrary(_ sort: RTLibrarySort) -> [RTBook] {
        switch sort {
        case .recent:
            return sorted { ($0.finishedAt ?? $0.addedAt) > ($1.finishedAt ?? $1.addedAt) }
        case .name:
            return sorted { $0.title.compare($1.title, locale: Locale(identifier: "ko")) == .orderedAscending }
        case .rating:
            return enumerated()
                .sorted { ($0.element.rating ?? 0) != ($1.element.rating ?? 0)
                    ? ($0.element.rating ?? 0) > ($1.element.rating ?? 0)
                    : $0.offset < $1.offset }
                .map(\.element)
        }
    }
}
