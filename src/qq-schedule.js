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
      const target = qq.scheduleTarget();
      if (target) turns.set(session, {turn:data.turn, target, scheduled:false, text:''});
      else turns.delete(session);
      return;
    }

    const turn = turns.get(session);
    if (!turn) return;
    if (type === 'user/message') {
      if (data.source?.kind === 'runtime-context') return;
      const ids = data.source?.kind === 'schedule' ? reminderIds(data.content) : [];
      // The final reply can combine multiple inputs. Every task in the turn
      // must be selected for this recipient, including members of a timed batch.
      if (!ids.length || !ids.every(id => turn.target.taskIds.includes(id))) turns.delete(session);
      else turn.scheduled = true;
    } else if (type === 'assistant/message' && data.turn === turn.turn && turn.scheduled) {
      turn.text = data.interrupted || data.message.content.some(block => block.type === 'tool-call')
        ? '' : data.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n').trim();
    } else if (type === 'turn/end' && data.turn === turn.turn) {
      turns.delete(session);
      if (data.reason?.kind === 'completed' && turn.text) qq.pushScheduleReply(turn.target, turn.text);
    }
  });
}
