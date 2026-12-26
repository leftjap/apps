/**
 * Wave 2 회귀 테스트:
 *  - C11: 빈도 기반 수집 누락 한도 + 신한 자동화군 통합
 *  - C10: 현대백화점카드 할부 가맹점·금액줄 취소 파싱
 *  - C7/NEW-14: 주식회사 오분류 방지, conv↔convenience 별칭, validIds 준수
 *  - C9: 같은 가맹점·카드의 두 번째 환불 허용 + 재구매 재환불 매칭
 *  - _shared 미러 파일 일치 검증 (cardSmsParser, fxRates)
 *  - NEW-9: 소연의 kind='navi' 공유 글 메일 대상 인정
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { cardIngestFamily, silenceLimitDays, detectIngestGaps } from './expense-ingest-health.js';
import { parseCardSms } from './cardSmsParser.js';
import { autoMatchCategoryByKeyword } from './expense-classifier.js';
import { planSmsIngest } from '../../supabase/functions/sms-card-ingest/ingest.js';
import { isMailable, SOYOUN_USER_ID } from '../../scripts/soyoun-mail.mjs';

describe('C11 — 수집 누락 판정 기준 (빈도 기반 한도 + 자동화군)', () => {
  const now = new Date('2026-12-25T00:00:00Z');
  const row = (card, spent, extra = {}) => ({
    id: `r-${spent}-${Math.random()}`,
    card,
    amount_krw: 10000,
    source: 'sms',
    sms_raw: '[Web발신] 카드 승인',
    spent_at: spent,
    created_at: spent,
    meta: { ingest_channel: 'live', ingested_at: spent },
    ...extra,
  });

  it('신한카드 Air 와 K-패스 신한카드 체크를 같은 자동화군(shinhan_soyeon)으로 묶는다', () => {
    expect(cardIngestFamily('신한카드 Air')).toBe('shinhan_soyeon');
    expect(cardIngestFamily('K-패스 신한카드 체크')).toBe('shinhan_soyeon');
    expect(cardIngestFamily('신한8244')).toBe('shinhan_soyeon');
    expect(cardIngestFamily('현대백화점카드')).toBe('현대백화점카드');
  });

  it('90일 11건 사용 카드(현대백화점카드)는 13일 미사용으로 오탐하지 않고 25일 경과 시 검출한다', () => {
    expect(silenceLimitDays(11)).toBeCloseTo(270 / 11, 5);
    expect(silenceLimitDays(40)).toBe(7);
    expect(silenceLimitDays(0)).toBe(28);

    const rows13d = Array.from({ length: 11 }, (_, i) =>
      row('현대백화점카드', new Date(now.getTime() - (13 + i * 5) * 86400000).toISOString()),
    );
    expect(detectIngestGaps(rows13d, now)).toEqual([]);

    const rows25d = Array.from({ length: 11 }, (_, i) =>
      row('현대백화점카드', new Date(now.getTime() - (25 + i * 5) * 86400000).toISOString()),
    );
    expect(detectIngestGaps(rows25d, now)).toHaveLength(1);
  });

  it('K-패스 신한카드 체크의 최신 live 수집이 신한카드 Air 의 10일 무응답 오탐을 막는다', () => {
    const rows = [
      ...Array.from({ length: 12 }, (_, i) =>
        row('신한카드 Air', new Date(now.getTime() - (10 + i * 3) * 86400000).toISOString()),
      ),
      row('K-패스 신한카드 체크', new Date(now.getTime() - 2 * 86400000).toISOString()),
    ];
    expect(detectIngestGaps(rows, now)).toEqual([]);
  });
});

describe('C10 — 현대백화점카드 할부·취소 파싱 + _shared 미러 일치', () => {
  it('현대백화점카드 멀티라인 할부에서 가맹점을 추출한다', () => {
    const sms = '[Web발신]\n[현대백화점카드]\n12/10 14:20(본인)\n신촌점\n베즐리베이커리-\n120,000원 3개월 승인';
    const p = parseCardSms(sms);
    expect(p).toMatchObject({
      kind: 'installment',
      amount_krw: 120000,
      installment_months: 3,
      merchant_raw: '베즐리베이커리',
      card: '현대백화점카드',
    });
  });

  it('현대백화점카드 마지막 금액 줄의 취소를 cancellation 으로 파싱한다', () => {
    const sms = '[Web발신]\n[현대백화점카드]\n12/12 14:20(본인)\n신촌점\n베즐리베이커리-\n15,000원 일시불 취소';
    const p = parseCardSms(sms);
    expect(p).toMatchObject({
      kind: 'cancellation',
      amount_krw: 15000,
      merchant_raw: '베즐리베이커리',
      card: '현대백화점카드',
    });
  });

  it('src/services 와 supabase/functions/_shared 의 파서·환율 파일이 완전히 일치한다', () => {
    const a1 = readFileSync(new URL('./cardSmsParser.js', import.meta.url), 'utf8');
    const b1 = readFileSync(new URL('../../supabase/functions/_shared/cardSmsParser.js', import.meta.url), 'utf8');
    expect(a1).toBe(b1);

    const a2 = readFileSync(new URL('./fxRates.js', import.meta.url), 'utf8');
    const b2 = readFileSync(new URL('../../supabase/functions/_shared/fxRates.js', import.meta.url), 'utf8');
    expect(a2).toBe(b2);
  });
});

describe('C7 / NEW-14 — 키워드 자동 분류 정교화', () => {
  it('주식회사가 들어간 일반 상호를 invest 로 오분류하지 않는다', () => {
    expect(autoMatchCategoryByKeyword('주식회사 알파상사')).toBe('etc');
    expect(autoMatchCategoryByKeyword('알파상사 주식회사')).toBe('etc');
    // 다른 키워드의 주식회사 매칭은 유지
    expect(autoMatchCategoryByKeyword('주식회사우아한형제들')).toBe('delivery');
    // 진짜 주식/투자 키워드는 유지
    expect(autoMatchCategoryByKeyword('삼성증권 주식매수')).toBe('invest');
  });

  it('소연의 convenience 카테고리 id 로 편의점 키워드를 정확히 매핑한다', () => {
    const soyounIds = ['dining', 'cafe', 'convenience', 'online', 'health', 'culture', 'fashion', 'cat', 'etc'];
    expect(autoMatchCategoryByKeyword('GS25 홍대점', soyounIds)).toBe('convenience');
    expect(autoMatchCategoryByKeyword('세븐일레븐', soyounIds)).toBe('convenience');
  });

  it('지오의 카테고리 목록(cafe 없음)에서는 카페 키워드가 dining 으로 떨어진다', () => {
    const gioIds = ['dining', 'delivery', 'subscribe', 'online', 'conv', 'cat', 'health', 'culture', 'fashion', 'transport', 'etc'];
    expect(autoMatchCategoryByKeyword('스타벅스 신촌점', gioIds)).toBe('dining');
    expect(autoMatchCategoryByKeyword('미래에셋증권', gioIds)).toBe('etc');
  });
});

describe('C9 — 같은 가맹점·카드 두 번째 환불 정상 반영', () => {
  const OWNER = '7bae5645-61c6-4476-9ff2-4c30a72812ff';

  it('첫 환불이 첫 결제에 연결돼 있으면 같은 가맹점의 두 번째 결제 환불도 정상 차감된다', async () => {
    const buy1 = '[Web발신]\n삼성1337 승인 홍*동\n10,000원 일시불\n10/01 12:00 쿠팡';
    const ref1 = '[Web발신]\n삼성1337 승인취소 홍*동\n10,000원 일시불\n10/02 12:00 쿠팡';
    const buy2 = '[Web발신]\n삼성1337 승인 홍*동\n25,000원 일시불\n11/01 12:00 쿠팡';
    const ref2 = '[Web발신]\n삼성1337 승인취소 홍*동\n25,000원 일시불\n11/02 12:00 쿠팡';

    const existing = [];
    const r1 = await planSmsIngest({ owner_id: OWNER, text: buy1, received_at: '2026-10-01T03:00:00Z', existing });
    existing.push(r1.row);
    const r2 = await planSmsIngest({ owner_id: OWNER, text: ref1, received_at: '2026-10-02T03:00:00Z', existing });
    expect(r2.status).toBe('ok');
    expect(r2.row.amount_krw).toBe(-10000);
    existing.push(r2.row);

    const r3 = await planSmsIngest({ owner_id: OWNER, text: buy2, received_at: '2026-11-01T03:00:00Z', existing });
    existing.push(r3.row);
    const r4 = await planSmsIngest({ owner_id: OWNER, text: ref2, received_at: '2026-11-02T03:00:00Z', existing });
    expect(r4.status).toBe('ok');
    expect(r4.row.amount_krw).toBe(-25000);
    expect(r4.matched_expense_id).toBe(r3.row.id);
  });

  it('30일 내 동일 금액 재구매 후 재환불 시 이미 환불된 첫 결제를 후보에서 제외해 정확히 매칭한다', async () => {
    const buy1 = '[Web발신]\n삼성1337 승인 홍*동\n10,000원 일시불\n10/01 12:00 쿠팡';
    const ref1 = '[Web발신]\n삼성1337 승인취소 홍*동\n10,000원 일시불\n10/02 12:00 쿠팡';
    const buy2 = '[Web발신]\n삼성1337 승인 홍*동\n10,000원 일시불\n10/05 12:00 쿠팡';
    const ref2 = '[Web발신]\n삼성1337 승인취소 홍*동\n10,000원 일시불\n10/06 12:00 쿠팡';

    const existing = [];
    const b1 = await planSmsIngest({ owner_id: OWNER, text: buy1, received_at: '2026-10-01T03:00:00Z', existing });
    existing.push(b1.row);
    const c1 = await planSmsIngest({ owner_id: OWNER, text: ref1, received_at: '2026-10-02T03:00:00Z', existing });
    existing.push(c1.row);
    const b2 = await planSmsIngest({ owner_id: OWNER, text: buy2, received_at: '2026-10-05T03:00:00Z', existing });
    existing.push(b2.row);
    const c2 = await planSmsIngest({ owner_id: OWNER, text: ref2, received_at: '2026-10-06T03:00:00Z', existing });
    expect(c2.status).toBe('ok');
    expect(c2.matched_expense_id).toBe(b2.row.id);
  });
});

describe('NEW-9 — 소연의 kind=navi 공유 글 메일 대상 인정', () => {
  it('owner_id 가 소연이면 kind=navi 공유 글도 메일 대상이다', () => {
    expect(isMailable({
      id: 'e-soyeon-navi',
      owner_id: SOYOUN_USER_ID,
      kind: 'navi',
      is_shared: true,
      deleted_at: null,
      content: '<p>소연 새 네비 글</p>',
    })).toBe(true);
    expect(isMailable({
      id: 'e-gio-navi',
      owner_id: '7bae5645-61c6-4476-9ff2-4c30a72812ff',
      kind: 'navi',
      is_shared: true,
      deleted_at: null,
      content: '<p>지오 글</p>',
    })).toBe(false);
  });
});

describe('비결제 노이즈 5종 거절 + 미지원 카드 결제 보존', () => {
  const OWNER = '7bae5645-61c6-4476-9ff2-4c30a72812ff';
  const AT = '2026-12-26T09:00:00Z';

  it.each([
    ['인증번호', '<#>인증번호[123456] - 삼성화재 본인확인용'],
    ['인증서 갱신', '[Web발신]\n[KB국민은행] 홍*동님 12월 06일 13:57 KB국민인증서가 갱신되었습니다.'],
    ['월 결제금액 출금완료', '[Web발신]\n[삼성카드]홍*동님 12월 결제금액 123,400원 12/01출금완료'],
    ['통신요금 이용상세내역', '[Web발신]\n[이용상세내역]\n① 통신요금\n▶ 기본료 : 20,000원\n▶ 납부카드명 : 삼성카드'],
    ['해외원화거래 안내', '[Web발신]\n[삼성카드] 해외원화거래 시 수수료가 발생할 수 있으므로 가급적 현지통화로 결제하세요.'],
    ['KT 월 명세서', '[Web발신]\n[KT] 12월 명세서\n고객님 명세서 안내드립니다.\n납부카드 : 삼성카드'],
  ])('%s 문자는 unparsed 행을 만들지 않고 rejected 로 버린다', async (_label, text) => {
    const res = await planSmsIngest({ owner_id: OWNER, text, received_at: AT, existing: [] });
    expect(res.status).toBe('rejected');
  });

  it('거래 일시·금액·사용 문구가 있는 미지원 카드 결제는 검토용 unparsed 로 보존한다', async () => {
    const text = '[Web발신]\n[새카드9999] 홍*동\n12/20 14:15 12,000원 알파상점 사용 (인증번호 불필요)';
    const res = await planSmsIngest({ owner_id: OWNER, text, received_at: AT, existing: [] });
    expect(res.status).toBe('unparsed');
    expect(res.row.amount_krw).toBeNull();
  });

  it('체크 출금·해외이용·해외취소 엣지케이스는 노이즈 규칙에 오탐 거절되지 않는다', async () => {
    const r1 = await planSmsIngest({ owner_id: OWNER, text: '[Web발신]\n[체크카드9999] 결제금액 12,000원 출금', received_at: AT, existing: [] });
    expect(r1.status).toBe('unparsed');
    const r2 = await planSmsIngest({ owner_id: OWNER, text: '[Web발신]\n[삼성카드]1595 해외결제취소 해외원화거래 KRW -10,000', received_at: AT, existing: [] });
    expect(r2.status).toBe('review');
  });
});
