// The IDs come from successful native tool settlements in the originating turn,
// including schedule_create calls made through DSH's programmatic tools.
export function createdScheduleIds(events, turn) {
  if (turn === undefined) return [];
  const calls = new Map();
  const ids = new Set();
  for (const {type,data} of events) {
    if (type === 'tool/call' && data.turn === turn) calls.set(data.callId,data.name);
    const direct = type === 'tool/result' && data.turn === turn &&
      calls.get(data.message.source?.callId ?? data.message.toolCallId) === 'schedule_create' && !data.message.isError;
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

// Older releases registered this private-chat instruction only for the duration
// of an inbound QQ turn. A desktop user can also open the same DSH session.
export const qqChatInstruction = '这是 QQ 私聊。结合此前对话理解本条请求。';

// DSH appends these as user-role messages while assembling a model step.
// Classify only native source metadata, never the text of a message.
export function isHarnessContext(source) {
  switch (source?.kind) {
    case 'runtime-context':
    case 'working-directory':
    case 'ptc-mode':
      return true;
    case 'time-context':
      return source.form === 'snapshot' || source.form === undefined;
    case 'todo-reminder':
    case 'tmux-context':
      return source.form === 'snapshot';
    case 'skill-catalog':
      return source.form === 'catalog';
    case 'agent-instructions':
    case 'skill-invocation':
      return source.form === 'instructions';
    case 'model-selection':
    case 'plan-mode':
      return source.form === 'notice';
    default:
      return false;
  }
}

export function historicalQQSchedules(events) {
  const ids = new Set();
  let current;
  for (const event of events) {
    const {type, data} = event;
    if (type === 'turn/start') current = {turn:data.turn, events:[], privatePrompt:false, users:0, mixed:false};
    if (!current) continue;
    if (type === 'system/message' && data.turn === current.turn) {
      if (data.message.content.some(block => block.type === 'text' && block.text.includes(qqChatInstruction))) {
        current.privatePrompt = true;
      }
    } else if (type === 'user/message' && !isHarnessContext(data.source)) {
      current.users++;
      if (data.source?.kind !== 'user') current.mixed = true;
    } else if (type.startsWith('tool/')) {
      current.events.push(event);
    } else if (type === 'turn/end' && data.turn === current.turn) {
      if (current.privatePrompt && current.users === 1 && !current.mixed) {
        for (const id of createdScheduleIds(current.events, current.turn)) ids.add(id);
      }
      current = undefined;
    }
  }
  return ids;
}

function scheduleInput(content) {
  const text = content?.length === 1 && content[0].type === 'text' && content[0].text;
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  try {
    const notice = lines[0] === '[SCHEDULE CHANGE]';
    if (notice || lines[0] === '[SCHEDULE REMINDER]') {
      const line = lines.find(value => value.startsWith('schedule_id_json: '));
      const id = JSON.parse(line?.slice('schedule_id_json: '.length));
      return typeof id === 'string' && id ? {ids:[id], notice} : null;
    }
    if (lines[0] === '[SCHEDULE REMINDER BATCH]') {
      const line = lines.find(value => value.startsWith('reminders_json: '));
      const batch = JSON.parse(line?.slice('reminders_json: '.length));
      if (Array.isArray(batch) && batch.length && batch.every(item => typeof item?.schedule_id === 'string' && item.schedule_id)) {
        return {ids:batch.map(item => item.schedule_id), notice:false};
      }
    }
  } catch { /* Unknown reminder format: keep the output on desktop. */ }
  return null;
}

export function observeScheduleReplies(ctx, qq) {
  const turns = new WeakMap();
  const lastEnd = new WeakMap();
  function observe(session, event) {
    const {type, data} = event;
    if (type === 'turn/start') {
      turns.set(session, {turn:data.turn, taskIds:[], notices:[], otherSources:new Set(), desktopPrompt:false, unknown:false, text:''});
      return;
    }

    const turn = turns.get(session);
    if (!turn) {
      // A restored desktop session may already be running when the plugin mounts.
      // Reconstruct only this turn, including every user input, before routing.
      if (type !== 'turn/end' || !Number.isSafeInteger(event.seq) || lastEnd.get(session) === event.seq || !session.eventAt) return;
      for (let seq = event.seq - 1; seq >= (session.inheritedEventCount ?? 0); seq--) {
        const prior = session.eventAt(seq);
        if (!prior || prior.type === 'turn/end') return;
        if (prior.type !== 'turn/start') continue;
        if (prior.data.turn !== data.turn) return;
        for (let i = seq; i < event.seq; i++) observe(session, session.eventAt(i));
        observe(session, event);
        return;
      }
      return;
    }
    if (type === 'user/message') {
      if (isHarnessContext(data.source) || data.source?.kind === 'memory') return;
      const input = data.source?.kind === 'schedule' && scheduleInput(data.content);
      // The final reply can combine multiple inputs. Every task in the turn
      // must be selected for this recipient, including members of a timed batch.
      if (!input && data.source?.kind === 'schedule') turn.unknown = true;
      else if (['user','retry'].includes(data.source?.kind) && typeof data.source.rpcId === 'string' && data.source.rpcId &&
        (!data.source.principal || data.source.principal.kind === 'owner')) {
        // The DSH desktop Session controller attaches rpcId to a prompt. The
        // companion's QQ adapter uses a separate session and a plain user source.
        turn.desktopPrompt = true;
      } else if (!input) {
        const kind = data.source?.kind;
        turn.otherSources.add(typeof kind === 'string' && /^[a-z0-9_-]{1,48}$/i.test(kind) ? kind : 'unknown');
      }
      else if (input.notice) turn.notices.push(...input.ids);
      else {
        turn.taskIds.push(...input.ids);
        qq.noteScheduleStatus?.(input.ids, 'DSH 已触发任务，正在等待本轮结果。');
      }
    } else if (type === 'assistant/message' && data.turn === turn.turn && (turn.taskIds.length || turn.desktopPrompt)) {
      turn.text = data.interrupted || data.message.content.some(block => block.type === 'tool-call')
        ? '' : data.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n').trim();
    } else if (type === 'turn/end' && data.turn === turn.turn) {
      turns.delete(session);
      lastEnd.set(session,event.seq);
      if (turn.unknown) {
        qq.noteScheduleStatus?.(turn.taskIds, 'DSH 定时消息格式未识别，结果已留在桌面。');
        return;
      }
      const desktopSession = typeof session.id === 'string' && !session.id.startsWith('qq-companion-') &&
        !session.header?.parentSession?.startsWith('qq-companion-') && session.header?.origin !== 'subagent' &&
        !(session.header?.delegationDepth > 0);
      if (!turn.taskIds.length) {
        if (desktopSession && turn.desktopPrompt && data.reason?.kind === 'completed') {
          if (turn.otherSources.size || turn.notices.length) {
            const sources = [...turn.otherSources, ...(turn.notices.length ? ['schedule'] : [])];
            qq.noteDesktopStatus?.('本轮另有输入（来源 ' + sources.join('、') + '），结果已留在桌面。');
          } else if (turn.text) qq.deliverDesktopReply?.(turn.text);
          else qq.noteDesktopStatus?.('任务已结束，没有可推送的最终文字。');
        }
        return;
      }
      if (turn.otherSources.size) {
        qq.noteScheduleStatus?.(turn.taskIds, '本轮另有输入（来源 ' + [...turn.otherSources].join('、') + '），结果已留在桌面。');
        return;
      }
      if (!turn.notices.every(id => turn.taskIds.includes(id))) {
        qq.noteScheduleStatus?.(turn.taskIds, '本轮还包含其他任务的变更通知，结果已留在桌面。');
        return;
      }
      if (['completed', 'max-tokens'].includes(data.reason?.kind) && turn.text) {
        const text = data.reason.kind === 'max-tokens' ? turn.text + '\n（已达到本轮输出上限）' : turn.text;
        qq.deliverScheduleReply(turn.taskIds, text, {desktopSession, desktopPrompt:turn.desktopPrompt});
      } else qq.noteIncompleteSchedule(turn.taskIds);
    }
  }
  ctx.on('session/event', observe);
}
