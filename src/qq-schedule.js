import { quietReason } from './qq-task-edit.js';

export function attachScheduleService(engine, schedule) {
  if (typeof schedule.catalog !== 'function') return;
  const catalog = () => schedule.catalog();
  engine.scheduleCatalog = catalog;
  engine.scheduleHistory = typeof schedule.history === 'function' ? request => schedule.history(request) : undefined;
  engine.runSchedule = typeof schedule.run === 'function' ? (id, signal) => schedule.run({id}, signal) : undefined;
  engine.editSchedule = typeof schedule.edit === 'function'
    ? (request, signal) => schedule.edit(request, undefined, signal) : undefined;
  return () => {
    if (engine.scheduleCatalog !== catalog) return;
    delete engine.scheduleCatalog;
    delete engine.scheduleHistory;
    delete engine.runSchedule;
    delete engine.editSchedule;
  };
}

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

export function scheduleInput(content) {
  const text = content?.length === 1 && content[0].type === 'text' && content[0].text;
  if (typeof text !== 'string' || !text) return null;
  const lines = text.split(/\r?\n/);
  try {
    const notice = lines[0] === '[SCHEDULE CHANGE]';
    if (notice || lines[0] === '[SCHEDULE REMINDER]') {
      const line = lines.find(value => value.startsWith('schedule_id_json: '));
      const id = JSON.parse(line?.slice('schedule_id_json: '.length));
      if (typeof id !== 'string' || !id) return null;
      const occurrence = lines.find(s=>s.startsWith('occurrence_at: '))?.slice('occurrence_at: '.length);
      const prompt = lines.find(s=>s.startsWith('reminder_prompt_json: '))?.slice('reminder_prompt_json: '.length);
      const quiet = !notice && prompt && quietReason(JSON.parse(prompt), occurrence);
      return {ids:[id],notice,quiet};
    }
    if (lines[0] === '[SCHEDULE REMINDER BATCH]') {
      const line = lines.find(value => value.startsWith('reminders_json: '));
      const batch = JSON.parse(line?.slice('reminders_json: '.length));
      if (Array.isArray(batch) && batch.length && batch.every(item => typeof item?.schedule_id === 'string' && item.schedule_id)) {
        const skipped = [], keep = [];
        let quiet;
        for (const item of batch) {
          const reason = quietReason(item.reminder_prompt,item.occurrence_at);
          if (reason) { skipped.push(item.schedule_id); quiet ??= reason; }
          else keep.push(item);
        }
        return {ids:batch.map(item => item.schedule_id), notice:false,quiet,skipped,keep,lines};
      }
    }
  } catch { /* Unknown reminder format: keep the output on desktop. */ }
  return null;
}

// The scheduler owns the clock and advances the recurrence after followup.
// Intercept only its view of the Agent, before any inbox insertion or wake.
// Never cancel a shared Agent, mutate the stored schedule, or arm a second timer.
export function guardScheduleDispatch(ctx, qq) {
  ctx.on('schedule/resolve-agent', async (_sessionId,next) => {
    const agent = await next();
    if (typeof agent?.followup !== 'function') return agent;
    function followup(message) {
      const input = message?.source?.kind === 'schedule' && scheduleInput(message.content);
      if (!input?.quiet) return agent.followup(message);
      const {skipped,keep,lines} = input;
      qq.noteScheduleStatus?.(skipped ?? input.ids, input.quiet + ' · 已跳过本次任务，未启动模型。');
      if (!keep?.length) return;
      const text = lines.map(line=>line.startsWith('reminders_json: ')
        ? 'reminders_json: ' + JSON.stringify(keep) : line).join('\n');
      return agent.followup({...message,content:[{...message.content[0],text}]});
    }
    return new Proxy(agent, {get(target,key) {
      if (key === 'followup') return followup;
      const value = Reflect.get(target,key,target);
      return typeof value === 'function' ? value.bind(target) : value;
    }});
  }, {prepend:true});
}

export function observeScheduleReplies(ctx, qq) {
  const turns = new WeakMap();
  const lastEnd = new WeakMap();
  // Each occurrence owns only the direct children established in its parent
  // Session. A schedule id alone cannot distinguish overlapping executions.
  const pending = new WeakMap();
  function forget(index, run) {
    for (const id of run.waiting) index.delete(id);
  }
  function finishDelegation(session, turn, reason) {
    const index = pending.get(session) ?? new Map();
    const runs = new Set();
    let unrelated = false;
    for (const id of turn.reports.keys()) {
      const run = index.get(id);
      if (run) runs.add(run);
      else if (!turn.children.has(id)) unrelated = true;
    }
    for (const id of turn.children) {
      if (index.has(id)) {
        runs.add(index.get(id));
        unrelated = true;
      }
    }
    if (!turn.taskIds.length && !runs.size) {
      if (turn.reports.size) turn.otherSources.add('subagent');
      return false;
    }
    // Consume the association even on a mixed or failed wake. A later
    // activation of the same child must not receive the previous permission.
    for (const run of runs) forget(index, run);
    if (turn.quiet) return false;
    const [original] = runs;
    const ids = original?.ids ?? turn.taskIds;
    if (unrelated || runs.size > 1 || (original && turn.taskIds.length) ||
        turn.desktopPrompt || turn.otherSources.size || turn.unknown ||
        turn.notices.some(id => !ids.includes(id)) ||
        session.header?.origin === 'subagent' || session.header?.delegationDepth > 0) {
      const message = '子代理回报含其他输入或任务归属不明确，结果已留在桌面。';
      for (const run of runs) qq.noteScheduleStatus?.(run.ids, message);
      if (turn.taskIds.length) qq.noteScheduleStatus?.(turn.taskIds, message);
      return true;
    }
    if (!['completed','max-tokens'].includes(reason)) {
      qq.noteIncompleteSchedule(ids);
      return true;
    }
    const run = original ?? {
      ids, waiting: new Set(), started: Date.now(),
      deliver: turn.deliver ?? (text => qq.deliverScheduleReply(ids, text, {desktopSession:turn.desktopSession, desktopPrompt:false}))
    };
    for (const id of turn.children) run.waiting.add(id);
    for (const [id, settled] of turn.reports) if (settled) run.waiting.delete(id);
    if (run.waiting.size) {
      if (index.size + run.waiting.size > 256) {
        qq.noteScheduleStatus?.(ids, '等待中的子代理过多，本次结果已留在桌面。');
        return true;
      }
      for (const id of run.waiting) index.set(id,run);
      pending.set(session,index);
      qq.noteScheduleStatus?.(ids, '正在等待 ' + run.waiting.size + ' 个后台子代理完成，由主会话汇总后推送。');
    } else if (turn.text) {
      run.deliver(turn.text + (reason === 'max-tokens' ? '\n（已达到本轮输出上限）' : ''));
    } else qq.noteIncompleteSchedule(ids);
    return true;
  }
  function observe(session, event) {
    const {type, data} = event;
    if (Number.isSafeInteger(event.seq) && event.seq <= lastEnd.get(session)) return;
    if (type === 'turn/start') {
      const index = pending.get(session);
      if (index) for (const run of new Set(index.values())) {
        if (Date.now() - run.started < 6 * 60 * 60 * 1000) continue;
        forget(index,run);
        qq.noteScheduleStatus?.(run.ids,'等待子代理超过 6 小时，推送关联已过期。');
      }
      const desktopSession = typeof session.id === 'string' && !session.id.startsWith('qq-companion-') &&
        !session.header?.parentSession?.startsWith('qq-companion-') && session.header?.origin !== 'subagent' &&
        !(session.header?.delegationDepth > 0);
      turns.set(session, {turn:data.turn, taskIds:[], notices:[], otherSources:new Set(), desktopPrompt:false,
        desktopSession, children:new Set(), reports:new Map(), unknown:false, text:''});
      return;
    }

    const turn = turns.get(session);
    if (!turn) {
      // A restored desktop session may already be running when the plugin mounts.
      // Reconstruct only this turn, including every user input, before routing.
      if (type !== 'turn/end' || !Number.isSafeInteger(event.seq) || !session.eventAt) return;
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
    if (type === 'subagent/catalog') {
      if (!turn.taskIds.length && !turn.reports.size) return;
      if (typeof data.childId === 'string' && data.childId && data.childId !== session.id) turn.children.add(data.childId);
      else turn.unknown = true;
    } else if (type === 'user/message') {
      if (isHarnessContext(data.source) || data.source?.kind === 'memory') return;
      const {kind, form, senderSessionId} = data.source ?? {};
      if (typeof senderSessionId === 'string' && senderSessionId &&
          ((kind === 'subagent-settled' && form === 'notice') || (kind === 'agent-message' && form === 'relay'))) {
        // A relay can carry progress. Only DSH's settlement closes a child.
        turn.reports.set(senderSessionId, kind === 'subagent-settled' || turn.reports.get(senderSessionId) === true);
        turn.text = '';
        return;
      }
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
        turn.otherSources.add(typeof kind === 'string' && /^[a-z0-9_-]{1,48}$/i.test(kind) ? kind : 'unknown');
      }
      else if (input.notice) turn.notices.push(...input.ids);
      else {
        turn.taskIds.push(...input.ids);
        turn.quiet ||= input.quiet;
        turn.deliver = qq.captureScheduleReply?.([...turn.taskIds], {desktopSession:turn.desktopSession, sessionId:session.id});
        qq.noteScheduleStatus?.(input.ids, 'DSH 已触发任务，正在等待本轮结果。');
      }
    } else if (type === 'assistant/message' && data.turn === turn.turn && (turn.taskIds.length || turn.desktopPrompt || turn.reports.size)) {
      turn.text = data.interrupted || data.message.content.some(block => block.type === 'tool-call')
        ? '' : data.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n').trim();
    } else if (type === 'turn/end' && data.turn === turn.turn) {
      turns.delete(session);
      lastEnd.set(session,event.seq);
      const {desktopSession} = turn;
      if ((turn.children.size || turn.reports.size) && finishDelegation(session,turn,data.reason?.kind)) return;
      if (turn.quiet) {
        // A combined answer cannot be separated reliably. Never forward its
        // muted part or retain a callback for a later child settlement.
        const label = turn.taskIds.length > 1 ? '合并结果含免提醒任务，已留在桌面。' : '已按规则跳过本次 QQ 提醒。';
        qq.noteScheduleStatus?.(turn.taskIds, turn.quiet + ' · ' + label);
        return;
      }
      if (turn.unknown) {
        qq.noteScheduleStatus?.(turn.taskIds, 'DSH 定时消息格式未识别，结果已留在桌面。');
        return;
      }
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
        qq.deliverScheduleReply(turn.taskIds, text, {desktopSession, desktopPrompt:turn.desktopPrompt, sessionId:session.id});
      } else qq.noteIncompleteSchedule(turn.taskIds);
    }
  }
  ctx.on('session/event', observe);
}
