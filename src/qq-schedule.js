// The IDs come from successful native tool settlements in the originating turn,
// including schedule_create calls made through DSH's programmatic tools.
export function createdScheduleIds(events, turn) {
  if (turn === undefined) return [];
  const calls = new Map();
  const ids = new Set();
  for (const {type,data} of events) {
    if (type === 'tool/call' && data.turn === turn) calls.set(data.callId,data.name);
    const direct = type === 'tool/result' && data.turn === turn &&
      calls.get(data.message.source?.callId) === 'schedule_create' && !data.message.isError;
    const nested = type === 'tool/ptc-dispatch' && calls.has(data.rootCallId) &&
      data.name === 'schedule_create' && !data.isError;
    if (!direct && !nested) continue;
    const content = direct ? data.message.content : data.content;
    if (content?.length !== 1 || content[0].type !== 'text') continue;
    try {
      const task = JSON.parse(content[0].text);
      if (task?.status === 'active' && typeof task.id === 'string' && /^schedule-[\w-]+$/.test(task.id)) ids.add(task.id);
    } catch { /* Failed or unsupported tool output carries no task ID. */ }
  }
  return [...ids];
}

function reminderIds(content) {
  const text = content?.length === 1 && content[0].type === 'text' && content[0].text;
  if (!text) return [];
  const lines = text.split('\n');
  try {
    if (lines[0] === '[SCHEDULE REMINDER]') {
      const line = lines.find(value => value.startsWith('schedule_id_json: '));
      const id = JSON.parse(line?.slice('schedule_id_json: '.length));
      return typeof id === 'string' && id ? [id] : [];
    }
    if (lines[0] === '[SCHEDULE REMINDER BATCH]') {
      const line = lines.find(value => value.startsWith('reminders_json: '));
      const batch = JSON.parse(line?.slice('reminders_json: '.length));
      if (Array.isArray(batch) && batch.every(item => typeof item?.schedule_id === 'string' && item.schedule_id)) {
        return batch.map(item => item.schedule_id);
      }
    }
  } catch { /* Unknown reminder format: keep the output on desktop. */ }
  return [];
}

export function observeScheduleReplies(ctx, qq) {
  const turns = new WeakMap();
  ctx.on('session/event', (session, event) => {
    const {type, data} = event;
    if (type === 'turn/start') {
      turns.set(session, {turn:data.turn, taskIds:[], text:''});
      return;
    }

    const turn = turns.get(session);
    if (!turn) return;
    if (type === 'user/message') {
      if (data.source?.kind === 'runtime-context') return;
      const ids = data.source?.kind === 'schedule' ? reminderIds(data.content) : [];
      // The final reply can combine multiple inputs. Every task in the turn
      // must be selected for this recipient, including members of a timed batch.
      if (!ids.length) turns.delete(session);
      else turn.taskIds.push(...ids);
    } else if (type === 'assistant/message' && data.turn === turn.turn && turn.taskIds.length) {
      turn.text = data.interrupted || data.message.content.some(block => block.type === 'tool-call')
        ? '' : data.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n').trim();
    } else if (type === 'turn/end' && data.turn === turn.turn) {
      turns.delete(session);
      if (data.reason?.kind === 'completed' && turn.text) {
        const target = qq.scheduleTarget(turn.taskIds);
        if (target) qq.pushScheduleReply(target, turn.text);
      }
    }
  });
}
