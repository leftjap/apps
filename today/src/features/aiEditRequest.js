const TABLE = 'today_ai_edits';
const POLL_MS = 2000;
const SLOW_MS = 45_000;
const TIMEOUT_MS = 240_000;

export function requestAiEdit(sb, { userId, entryId, menu, source, instruction }, onUpdate) {
  const id = crypto.randomUUID();
  let channel;
  let pollTimer;
  let polling = false;
  let stopped = false;
  let cancelled = false;
  const slowTimer = setTimeout(() => onUpdate({ status: 'slow' }), SLOW_MS);
  const timeoutTimer = setTimeout(() => finish({ status: 'timeout' }), TIMEOUT_MS);

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(slowTimer);
    clearTimeout(timeoutTimer);
    clearInterval(pollTimer);
    if (channel) Promise.resolve(sb.removeChannel(channel)).catch(() => {});
  }

  function finish(row) {
    if (stopped) return;
    stop();
    onUpdate(row);
  }

  function accept(row) {
    if (row.status === 'done' || row.status === 'error') finish(row);
  }

  async function poll() {
    if (polling || stopped) return;
    polling = true;
    try {
      const { data, error } = await sb.from(TABLE).select('status,results,error').eq('id', id).maybeSingle();
      if (error) return;
      if (data) accept(data);
      else finish({ status: 'missing' });
    } catch (_) {
      // 다음 조회에서 다시 확인합니다.
    } finally {
      polling = false;
    }
  }

  async function send() {
    try {
      const { error } = await sb.from(TABLE).insert({
        id, user_id: userId, entry_id: entryId, menu, source, ...(instruction && { instruction }),
      });
      if (error) throw error;
    } catch (_) {
      finish({ status: 'send-error' });
      return;
    }
    if (stopped) return;
    pollTimer = setInterval(poll, POLL_MS);
    try {
      channel = sb.channel(`ai-edit-${id}`);
      channel.on('postgres_changes', {
        event: 'UPDATE', schema: 'public', table: TABLE, filter: `id=eq.${id}`,
      }, ({ new: row }) => accept(row)).subscribe();
    } catch (_) {
      // 실시간 연결을 열지 못해도 조회를 계속합니다.
    }
  }

  const sent = send();
  return {
    async cancel() {
      if (cancelled) return;
      cancelled = true;
      stop();
      try {
        await sent;
        await sb.from(TABLE).delete().eq('id', id);
      } catch (_) {
        // 남은 행은 데몬이 정리합니다.
      }
    },
  };
}
