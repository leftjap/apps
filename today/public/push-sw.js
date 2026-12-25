/* Web Push 핸들러 — generateSW 로 생성된 서비스워커에 workbox importScripts 로 주입.
 * 캐싱 로직은 건드리지 않고 push / notificationclick 만 추가 (외과적).
 * 경로는 SW scope 기준 상대 — 로컬(/) · GH_PAGES(/apps/today/) 양쪽 동작. */
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = data.title || '새 알림';
  const options = {
    body: data.body || '',
    tag: data.tag || undefined,
    data: data.data || {},
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    // 사운드·진동 억제 (사용자 결정 2026-07-16). 표준 NotificationOptions.silent — iOS 존중 여부는 실기기 미검증.
    silent: true,
  };
  event.waitUntil(
    (async () => {
      // userVisibleOnly 준수 — 반드시 알림 표시 (미표시 시 iOS 구독 취소됨).
      await self.registration.showNotification(title, options);
      // 앱 아이콘 배지 = 서버가 payload.badge 로 준 미읽음 수(정본). 없으면 표시된 알림 수로 폴백.
      // WebKit 문서상 SW push 핸들러에서 setAppBadge 갱신 작동(iOS 16.4+, webkit.org/blog/14112) — 홈화면 설치 PWA + 권한 전제.
      try {
        if (self.navigator && self.navigator.setAppBadge) {
          const badge =
            typeof data.badge === 'number'
              ? data.badge
              : (await self.registration.getNotifications()).length;
          if (badge > 0) await self.navigator.setAppBadge(badge);
          else if (self.navigator.clearAppBadge) await self.navigator.clearAppBadge();
        }
      } catch (e) {
        /* no-op */
      }
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const scope = self.registration.scope;
      const data = event.notification.data || {};
      const isExpense = data.section === 'expense';
      const entryId = !isExpense && data.entryId ? String(data.entryId) : null;
      const commentId = entryId && data.commentId ? String(data.commentId) : null;
      let target = null;
      if (isExpense) {
        target = new URL('#/expense', scope).href;
      } else if (entryId) {
        const url = new URL(scope);
        url.searchParams.set('openEntry', entryId);
        if (commentId) url.searchParams.set('openComment', commentId);
        target = url.href;
      }
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of all) {
        if (c.url?.startsWith(scope) && 'focus' in c) {
          if (isExpense && target && 'navigate' in c) {
            await c.navigate(target);
          } else if (entryId && typeof c.postMessage === 'function') {
            c.postMessage({ type: 'today-open-entry', entryId, commentId });
          }
          try {
            if (self.navigator && self.navigator.clearAppBadge) await self.navigator.clearAppBadge();
          } catch (e) {
            /* no-op */
          }
          return c.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(target || scope);
    })(),
  );
});
