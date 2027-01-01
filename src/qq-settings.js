import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { startOfficialQQ } from './qq-official.js';
import { QQReportLinks, reportSession, sessionKey } from './qq-report-links.js';
import { editTask, quietReason } from './qq-task-edit.js';
import { QQSessionError } from './qq-harness.js';
import { startQrConnect } from '@tencent-connect/qqbot-connector';
import QRCode from 'qrcode';

// The settings page owns this private override. Keep credentials out of the
// example, client responses and main configuration (which users often share).
export async function managedQQ(dataDir) {
  try { return JSON.parse(await readFile(join(dataDir, 'qq-official.private.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export async function loadScheduleRoutes(dataDir) {
  try { return JSON.parse(await readFile(join(dataDir,'qq-schedules.private.json'),'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
}

export class QQInputError extends Error {}

// Keep a report in one proactive message when possible. For longer reports
// keep every character, prefer line boundaries, and never split a surrogate pair.
function reportParts(text) {
  const parts = [];
  while (text.length > 4800) {
    let cut = text.lastIndexOf('\n',4799) + 1;
    if (cut < 2400) cut = 4800;
    if (/[\uD800-\uDBFF]/.test(text[cut - 1])) cut--;
    parts.push(text.slice(0,cut));
    text = text.slice(cut);
  }
  parts.push(text);
  return parts;
}

export async function loadPushHistory(dataDir) {
  try {
    const entries = JSON.parse(await readFile(join(dataDir,'qq-push-history.private.json'),'utf8'));
    return Array.isArray(entries) ? entries.filter(entry => typeof entry?.appId === 'string' &&
      Number.isFinite(entry.time) && typeof entry.status === 'string' && Array.isArray(entry.taskIds) &&
      entry.taskIds.every(id => typeof id === 'string')).slice(0,40) : [];
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return [];
    throw error;
  }
}

export function createQQSettings(config, engine,
  start = (settings, worker, bind, act) => startOfficialQQ(settings,worker,undefined,bind,act),
  scan = startQrConnect, routes = {}, history = [], accounts) {
  let qq = config.qq ?? {};
  let queue = Promise.resolve();
  let closing = false;
  let bindingWrites = Promise.resolve();
  const reportLinks = new QQReportLinks(config.dataDir, persist);
  let bot = qq.enabled && qq.mode === 'official' ? start(qq, engine, bindSchedule, actOnReport) : null;
  let attempt;
  let scanState = null;
  let scannedUser = null;
  let historyWrites = Promise.resolve();
  let historyError = false;
  let pushQueue = Promise.resolve();
  let pendingPushes = 0;
  function endScan(state = null) {
    const old = attempt;
    attempt = undefined;
    scanState = state;
    if (old) { clearTimeout(old.timer); old.controller.abort(); }
  }
  async function finishScan(current, credential) {
    if (attempt !== current || closing) throw new QQInputError('扫码已失效，请重新接入。');
    scanState = {phase:'connecting'};
    try {
      await apply({action:'connect',appId:String(credential.appId),appSecret:credential.appSecret},current);
      if (typeof credential.userOpenid === 'string' && /^[\w-]{1,128}$/.test(credential.userOpenid)) {
        scannedUser = credential.userOpenid;
      }
      endScan();
    } catch (error) {
      endScan({phase:'failed',error:error instanceof QQInputError ? error.message : '扫码接入失败，请重新接入。'});
      throw error;
    }
  }
  function beginScan() {
    endScan({phase: 'loading'});
    const current = {controller: new AbortController()};
    attempt = current;
    const failed = () => { if (attempt === current) endScan({phase: 'failed'}); };
    current.timer = setTimeout(failed, 5 * 60_000);
    current.timer.unref();
    try {
      scan({
        async onQrDisplayed(url) {
          if (attempt !== current) return;
          const frame = {};
          current.frame = frame;
          try {
            const image = await QRCode.toDataURL(url, {width: 220, margin: 4});
            if (attempt === current && current.frame === frame) scanState = {phase: 'waiting', image};
          } catch { failed(); }
        },
        onQrExpired() {
          if (attempt === current) { current.frame = null; scanState = {phase: 'loading'}; }
        },
        onSuccess(credentials) {
          if (attempt !== current) return;
          current.frame = undefined;
          scanState = {phase: 'connecting'};
          const task = queue.then(async () => {
            if (attempt !== current || closing) return;
            const choices = credentials.filter(c=>c?.appSecret && /^\d{1,32}$/.test(String(c.appId)));
            if (!choices.length) throw new Error('Missing credentials');
            if (choices.length === 1) return finishScan(current,choices[0]);
            const same = choices.find(c=>String(c.appId) === qq.appId);
            if (same) return finishScan(current,same);
            current.choices = choices;
            scanState = {phase:'select',appIds:choices.map(c=>String(c.appId))};
          });
          queue = task.catch(failed);
        },
        onFailure: failed
      }, {signal: current.controller.signal, displayQrCodeToConsole: false, source: 'deepseek-harness'});
    } catch { failed(); }
  }
  function status() {
    if (qq.enabled && qq.mode !== 'official') return {mode: 'onebot'};
    const gateway = bot?.status();
    return {
      mode: qq.enabled ? 'official' : 'disabled', appId: qq.appId ?? '', label: qq.label || '',
      hasSecret: Boolean(qq.appSecret || process.env[qq.appSecretEnv]),
      allowedUsers: qq.allowedUsers ?? [], ownerOpenId: qq.ownerOpenId ?? '',
      desktopRecipient: qq.desktopRecipient || '',
      harness: qq.harness ?? null, harnessAvailable: Boolean(engine.harnessRouting),
      scheduleAvailable: Boolean(engine.scheduleCatalog), schedulePush: qq.schedulePush ?? null,
      canRerunReport: Boolean(bot && engine.scheduleCatalog && engine.runSchedule),
      canEditReport: Boolean(bot && engine.scheduleCatalog && engine.editSchedule),
      canAskTask: Boolean(bot && engine.scheduleCatalog && engine.taskSessions),
      lastPush: history.find(entry => entry.appId === qq.appId) ?? null,
      pushHistory: history.filter(entry => entry.appId === qq.appId), historyError,
      ...gateway, pairedOpenId: gateway?.pairedOpenId || scannedUser, scan: scanState
    };
  }
  async function persist(next, filename = 'qq-official.private.json') {
    const path = join(config.dataDir,filename);
    const temp = path + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temp, JSON.stringify(next, null, 2), {flag: 'wx', mode: 0o600});
      await rename(temp, path);
    } finally { await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  }
  function bindSchedule(appId, openId, taskIds) {
    const save = async () => {
      if (closing || !qq.enabled || qq.appId !== appId || !qq.allowedUsers?.includes(openId)) {
        throw new QQInputError('QQ 账号已变化，无法绑定定时任务。');
      }
      const owned = {...routes[appId]};
      for (const id of taskIds) {
        if (owned[id] && owned[id] !== openId) throw new QQInputError('该任务已绑定其他 QQ 私聊。');
        owned[id] = openId;
      }
      const next = {...routes,[appId]:owned};
      await persist(next,'qq-schedules.private.json');
      routes = next;
      noteScheduleStatus(taskIds, '已绑定收件人，任务完成后将推送至 QQ。', appId);
    };
    const work = bindingWrites.then(() => accounts ? accounts.claimTasks(taskIds, save) : save());
    bindingWrites = work.catch(() => {});
    return work.then(()=>receipt => reportLinks.record({appId,openId,taskIds}, receipt));
  }
  function noteScheduleStatus(taskIds, status, appId = qq.appId, kind = 'schedule') {
    if (!appId || qq.mode !== 'official') return;
    history = [{time:Date.now(), appId, taskIds:[...new Set(taskIds)], status, kind}, ...history].slice(0,40);
    const snapshot = history;
    historyWrites = historyWrites.then(async () => {
      try { await persist(snapshot, 'qq-push-history.private.json'); historyError = false; }
      catch { historyError = true; }
    });
  }
  async function inspectSchedules() {
    const observed = history.filter(entry => entry.appId === qq.appId);
    const known = new Set([...Object.keys(routes[qq.appId] ?? {}),...(qq.schedulePush?.taskIds ?? []),
      ...observed.flatMap(entry => entry.taskIds)]);
    let tasks = [];
    let catalogError = false;
    try { if (engine.scheduleCatalog) tasks = await engine.scheduleCatalog(); }
    catch { catalogError = true; }
    const byId = new Map(tasks.map(task => [task.id,task]));
    for (const id of known) if (!byId.has(id)) byId.set(id,{id});
    return {catalogError,tasks:[...byId.values()].map(task => ({
      id:task.id, title:task.title || task.id, next:task.status === 'active' ? task.scheduledAt : undefined,
      deliveredAt:task.lastDelivery?.deliveredAt, openId:boundRecipient(task.id) ?? null
    }))};
  }
  async function apply(input, fromScan) {
    if (closing) throw new QQInputError('插件正在关闭');
    if (status().mode === 'onebot') throw new QQInputError('当前使用 OneBot，请先在配置中停用 OneBot。');
    if (input.action === 'rename') {
      if (typeof input.label !== 'string' || input.label.trim().length > 48 || /[\p{Cc}]/u.test(input.label)) {
        throw new QQInputError('机器人备注最多 48 个字符。');
      }
      const label = input.label.trim();
      await persist({...qq,label});
      qq.label = label;
      return status();
    }
    if (input.action === 'catalog') {
      if (!engine.harnessRouting) throw new QQInputError('DSH 会话服务尚未就绪。');
      return engine.harnessRouting.catalog();
    }
    if (input.action === 'desktopRecipient') {
      if (!qq.enabled || input.appId !== qq.appId) throw new QQInputError('机器人已变化，请刷新重试。');
      if (input.openId !== '' && !qq.allowedUsers?.includes(input.openId)) throw new QQInputError('请选择已授权的 QQ 收件账号。');
      await persist({...qq,desktopRecipient:input.openId});
      qq.desktopRecipient = input.openId;
      return status();
    }
    if (input.action === 'inspectSchedules' || input.action === 'repairSchedule') {
      if (!qq.appId || input.appId !== qq.appId) throw new QQInputError('机器人已变化，请刷新重试。');
      const inspection = await inspectSchedules();
      if (input.action === 'inspectSchedules') return inspection;
      if (!inspection.tasks.some(task => task.id === input.id) || !/^schedule-[\w-]+$/.test(input.id)) {
        throw new QQInputError('找不到该任务，请重新检查已有任务。');
      }
      const previous = boundRecipient(input.id);
      if (previous && previous !== input.openId) throw new QQInputError('该任务已绑定其他收件人。');
      await bindSchedule(qq.appId, input.openId, [input.id]);
      return status();
    }
    if (input.action === 'scheduleCatalog' || input.action === 'schedulePush') {
      if (!engine.scheduleCatalog) throw new QQInputError('当前 DSH 定时任务服务不可用。');
      if (input.action === 'scheduleCatalog') {
        return (await engine.scheduleCatalog()).map(({id,title,status}) => ({id,title,status}));
      }
      if (!qq.enabled || input.appId !== qq.appId) throw new QQInputError('机器人已变化，请刷新重试。');
      const {openId, taskIds} = input;
      if (!Array.isArray(taskIds) || taskIds.length > 100 || taskIds.some(id => typeof id !== 'string')) {
        throw new QQInputError('请选择有效的 DSH 定时任务，最多 100 项。');
      }
      let schedulePush = null;
      if (taskIds.length) {
        if (!qq.allowedUsers?.includes(openId)) throw new QQInputError('请选择已授权的 QQ 收件账号。');
        const known = new Set((await engine.scheduleCatalog()).map(task => task.id));
        if (taskIds.some(id => !known.has(id))) throw new QQInputError('有任务已删除，请刷新任务列表。');
        schedulePush = {openId, taskIds:[...new Set(taskIds)]};
      }
      const save = async () => {
        await persist({...qq, schedulePush});
        qq.schedulePush = schedulePush;
      };
      if (accounts) await accounts.claimTasks(taskIds,save);
      else await save();
      return status();
    }
    if (input.action === 'routing') {
      if (input.appId !== (qq.appId ?? '')) throw new QQInputError('机器人已变化，请刷新重试。');
      let harness = null;
      if (input.mode === 'dsh') {
        if (!engine.harnessRouting) throw new QQInputError('DSH 会话服务尚未就绪。');
        try { harness = await engine.harnessRouting.select(input); }
        catch { throw new QQInputError('无法保存，请确认模型可用、目录存在并刷新列表。'); }
      } else if (input.mode !== 'companion') throw new QQInputError('未知的会话模式。');
      await persist({...qq, mode: 'official', harness});
      qq.harness = harness;
      return status();
    }
    if (input.action === 'scan') { beginScan(); return status(); }
    if (input.action === 'selectScanned') {
      const choice = attempt?.choices?.find(c=>String(c.appId) === input.appId);
      if (!choice) throw new QQInputError('扫码选择已失效，请重新扫码。');
      await finishScan(attempt,choice);
      return status();
    }
    if (input.action === 'cancelScan') { endScan(); return status(); }
    let next;
    if (input.action === 'connect') {
      const {appId, appSecret = ''} = input;
      if (typeof appId !== 'string' || !/^\d{1,32}$/.test(appId)) throw new QQInputError('请填写数字 AppID。');
      if (typeof appSecret !== 'string' || appSecret.length > 1024) throw new QQInputError('AppSecret 格式无效。');
      if (String(config.ownerId).startsWith('qqbot:')) throw new QQInputError('请先调整配置中的 ownerId。');
      const same = appId === qq.appId;
      next = {enabled: true, mode: 'official', appId, label:qq.label || '',
        appSecretEnv: qq.appSecretEnv || (accounts?.secondary ? 'QQBOT_APP_SECRET_' + appId : 'QQBOT_APP_SECRET'),
        harness: same || !qq.appId ? qq.harness ?? null : null,
        schedulePush: same ? qq.schedulePush ?? null : null,
        desktopRecipient: same ? qq.desktopRecipient || '' : '',
        allowedUsers: same ? qq.allowedUsers ?? [] : [], ownerOpenId: same ? qq.ownerOpenId ?? '' : ''};
      if (appSecret.trim()) next.appSecret = appSecret.trim();
      else if (same && qq.appSecret) next.appSecret = qq.appSecret;
      const canReuseEnv = (same || !qq.appId) && process.env[next.appSecretEnv];
      if (!next.appSecret && !canReuseEnv) throw new QQInputError('请填写此机器人的 AppSecret。');
    } else if (input.action === 'authorize') {
      const id = input.openId;
      if (!bot || !id || id !== status().pairedOpenId) throw new QQInputError('配对信息已变化，请刷新后再授权。');
      next = {...qq, allowedUsers: [...new Set([...qq.allowedUsers, id])]};
      if (input.shareOwner === true) next.ownerOpenId = id;
    } else if (input.action === 'disconnect') {
      next = {...qq, mode: 'official', enabled: false};
    } else { throw new QQInputError('不支持的操作。'); }
    const release = input.action === 'connect' && accounts ? accounts.reserveApp(next.appId, qq.appId) : null;
    try {
      await persist(next);
      if (input.action === 'authorize') {
        Object.assign(qq, next);
        scannedUser = null;
      } else {
        if (!fromScan) endScan();
        scannedUser = null;
        await bot?.close();
        bot = null;
        qq = next;
        config.qq = next;
        if (next.enabled) bot = start(next, engine, bindSchedule, actOnReport);
      }
      return status();
    } finally { release?.(); }
  }
  function boundRecipient(id) {
    return routes[qq.appId]?.[id] ?? (qq.schedulePush?.taskIds.includes(id) ? qq.schedulePush.openId : null);
  }
  function scheduleTarget(taskIds) {
    if (closing || !bot || !taskIds.length) return null;
    const targets = taskIds.map(boundRecipient);
    const openId = targets[0];
    if (!openId || !qq.allowedUsers?.includes(openId) || targets.some(id => id !== openId)) return null;
    return {appId:qq.appId, openId, taskIds};
  }
  function targetStillValid(target) {
    if (accounts?.foreignTask(target.taskIds)) return false;
    if (target.desktop) return qq.appId === target.appId && qq.desktopRecipient === target.openId &&
      qq.allowedUsers?.includes(target.openId) && target.taskIds.every(id => !boundRecipient(id) || boundRecipient(id) === target.openId);
    return qq.appId === target.appId && scheduleTarget(target.taskIds)?.openId === target.openId;
  }
  function isDesktopTask(task) {
    return Array.isArray(task.involvedSessionIds) && task.involvedSessionIds.length > 0 &&
      task.involvedSessionIds.every(id => typeof id === 'string' && id && !id.startsWith('qq-companion-'));
  }
  async function actOnReport(appId, message, signal, change, onLinked) {
    const question = change?.kind === 'question';
    const activeBot = bot;
    const link = await reportLinks.find(appId, message);
    if (link === undefined && question) return null; // A normal QQ quote.
    if (link === undefined) return '找不到原任务。请引用该机器人的单项定时报告或新版任务确认消息后重试。';
    if (!link) return '这条引用对应多个任务或会话，请引用单项任务消息。';
    const taskIds = [link.id];
    const target = {appId, openId:message.senderId, taskIds, desktop:link.desktop,sessionKey:link.sessionKey};
    const authorized = () => {
      if (closing || signal.aborted || !activeBot || bot !== activeBot || !qq.enabled || !targetStillValid(target)) return false;
      // Desktop fallback only applies while this is still an unbound desktop task.
      return !link.desktop || (!boundRecipient(link.id) && !Object.values(routes).some(r => r[link.id]));
    };
    const denied = '任务绑定或接收权限已变化，未执行操作。';
    if (!authorized()) return denied;
    const reply = status => {
      noteScheduleStatus(taskIds, status, appId);
      return status;
    };
    const service = question ? 'taskSessions' : change ? 'editSchedule' : 'runSchedule';
    const execute = engine[service];
    if (question && (!engine.scheduleCatalog || !execute)) return 'DSH 任务会话服务不可用，未转入普通私聊。';
    if (!engine.scheduleCatalog || !execute) return reply('当前 DSH 未提供定时任务' + (change ? '编辑' : '运行') + '服务，未执行操作。');
    let task;
    try { task = (await engine.scheduleCatalog()).find(item => item.id === link.id); }
    catch { return reply('读取 DSH 定时任务列表失败，未执行操作。'); }
    const missing = '原定时任务已不存在，未执行操作。';
    if (!task) return reply(missing);
    if (!authorized() || execute !== engine[service] || (link.desktop && !isDesktopTask(task))) return denied;
    const linkConfirmation = () => onLinked?.(receipt => reportLinks.record(target,receipt));
    const relay = async notice => {
      const sessions = engine.taskSessions;
      const sessionId = await reportSession(task,link,engine.scheduleHistory);
      if (!sessions || !sessionId) throw new QQSessionError('无法确定原任务会话，请引用新版推送的单项任务报告。');
      target.sessionKey = sessionKey(sessionId);
      const authorize = async () => {
        const current = (await engine.scheduleCatalog()).find(row=>row.id === link.id);
        if (!current || (link.desktop && !isDesktopTask(current)) ||
            await reportSession(current,target,engine.scheduleHistory) !== sessionId ||
            (sessionId.startsWith('qq-companion-') &&
              !await engine.harnessRouting?.ownsSession?.(qq.harness,appId,message.senderId,sessionId)) ||
            sessions !== engine.taskSessions || !authorized()) throw new QQSessionError(denied);
      };
      await authorize();
      return sessions({sessionId,taskId:link.id,text:question ? change.text : message.content,
        quote:question ? change.quote : undefined,notice,signal,authorize});
    };
    if (question) {
      try {
        const text = await relay();
        if (!authorized()) return denied;
        if (!text?.trim()) throw new QQSessionError('原任务会话没有返回文字。');
        linkConfirmation();
        return text;
      } catch (error) {
        return error instanceof QQSessionError ? error.message : '原任务会话未能回复，请在 DSH 检查该会话。未转入普通私聊。';
      }
    }
    const confirm = async status => {
      linkConfirmation();
      if (task.target) {
        try { await relay(status); }
        catch { return reply(status + ' 未确认同步到原任务会话。'); }
      }
      return reply(status);
    };
    if (change) {
      try {
        let applied = false;
        const status = await editTask(task, change, execute, signal, () => { applied = true; });
        return applied ? confirm(status) : reply(status);
      } catch {
        return reply('无法确认修改结果，请在 DSH 核对原任务。没有自动重试。');
      }
    }
    const name = task.title?.trim().slice(0,100) || link.id;
    const quiet = quietReason(task.prompt,new Date().toISOString());
    if (quiet) return reply('「' + name + '」当前处于' + quiet + '免提醒时段，未执行补跑。');
    // A lost acknowledgement does not mean DSH failed to start the task.
    try {
      const result = await execute(link.id, signal);
      if (result?.code === 'schedule_not_found') return reply(missing);
      if (result?.code === 'schedule_execution_pending') return reply('「' + name + '」正在执行、排队或尚未到可再次运行的时间，未重复补跑。');
      if (result?.id === link.id && !result.code) {
        return confirm('已向 DSH 提交「' + name + '」补跑，完成后会推送结果。');
      }
    } catch { /* Never resubmit or fall back to the model. */ }
    return reply('无法确认补跑状态，请先查看 DSH 的任务记录，避免重复执行。');
  }
  async function recoverTarget(taskIds, activeBot, defaultRecipient) {
    await bindingWrites;
    if (closing || bot !== activeBot) return null;
    const existing = scheduleTarget(taskIds);
    if (existing) return existing;
    const {harness, appId, allowedUsers} = qq;
    const routing = engine.harnessRouting;
    const missing = taskIds.filter(id => !routes[appId]?.[id] && !qq.schedulePush?.taskIds.includes(id));
    if (!missing.length) return null;
    let catalog = [];
    try { if (engine.scheduleCatalog) catalog = await engine.scheduleCatalog(); }
    catch { /* Confirm ownership using the original QQ turn when the catalog is unavailable. */ }
    const tasks = missing.map(id => catalog.find(task => task.id === id) ?? {id});
    const desktopTasks = defaultRecipient && tasks.every(isDesktopTask);
    if (!desktopTasks && harness && routing?.recoverScheduleRoutes) {
      const recovered = await routing.recoverScheduleRoutes(harness, appId, allowedUsers, tasks);
      if (closing || bot !== activeBot || qq.harness !== harness) return null;
      if (recovered.size) {
        const sender = recovered.get(missing[0]);
        if (!sender || missing.some(id => recovered.get(id) !== sender)) return null;
        await bindSchedule(appId, sender, missing);
        return scheduleTarget(taskIds);
      }
    }
    // Use the desktop default only for catalogued tasks with no QQ origin.
    // A missing private binding must never redirect another QQ user's result.
    if (desktopTasks && missing.every(id => !Object.values(routes).some(appRoutes => appRoutes[id]))) {
      return {appId,openId:defaultRecipient,taskIds,desktop:true};
    }
    return null;
  }
  function captureScheduleReply(taskIds, {desktopSession,sessionId}) {
    // Bind at the reminder, not at the final wake. An unbound desktop job
    // must still pass recoverTarget's catalog checks at delivery time.
    const bound = scheduleTarget(taskIds);
    const desktop = !bound && bot && desktopSession && taskIds.every(id => !boundRecipient(id)) &&
      qq.allowedUsers?.includes(qq.desktopRecipient);
    const pin = {appId:qq.appId, openId:bound?.openId ?? (desktop ? qq.desktopRecipient : null), desktop:!!desktop};
    return text => {
      if (!pin.openId || closing || qq.appId !== pin.appId || !qq.allowedUsers?.includes(pin.openId)) {
        noteScheduleStatus(taskIds, '原定时任务没有可用的授权收件人，汇总已留在桌面。', pin.appId);
        return;
      }
      enqueueReply(taskIds,text,desktopSession,false,pin,sessionId);
    };
  }
  function enqueueReply(taskIds, text, desktopSession, desktopPrompt, pin, sessionId) {
    const ordinary = taskIds.length === 0;
    const defaultRecipient = desktopSession && qq.allowedUsers?.includes(qq.desktopRecipient) ? qq.desktopRecipient : '';
    if (closing || (ordinary && (!bot || !defaultRecipient))) return;
    const appId = qq.appId;
    const record = status => noteScheduleStatus(taskIds,status,appId,ordinary ? 'desktop' : 'schedule');
    if (!bot) { record('任务已完成，QQ 机器人未启用。'); return; }
    const activeBot = bot;
    if (pendingPushes >= 16) {
      record('推送队列已满，本次结果可在桌面查看。');
      return;
    }
    pendingPushes++;
    pushQueue = pushQueue.then(async () => {
      if (closing || bot !== activeBot) return;
      const target = ordinary ? {appId, openId:defaultRecipient, taskIds, desktop:true}
        : pin && !pin.desktop ? scheduleTarget(taskIds) : await recoverTarget(taskIds, activeBot, defaultRecipient);
      if (closing || bot !== activeBot) return;
      if (pin && (target?.appId !== pin.appId || target?.openId !== pin.openId || !!target?.desktop !== pin.desktop)) {
        record('原定时任务收件人或绑定已变化，汇总已留在桌面。');
        return;
      }
      if (!target || !targetStillValid(target)) {
        record(ordinary ? '桌面推送设置已更改，已跳过本次发送。' : '未找到唯一的已授权收件人。可在「检查已有任务」中核对绑定。');
        return;
      }
      if (desktopPrompt && (target.openId !== defaultRecipient || target.openId !== qq.desktopRecipient)) {
        record('本轮含桌面输入，收件人与桌面接管设置不一致。');
        return;
      }
      record('正在推送至 QQ');
      const parts = pin ? reportParts(text) : [text];
      if (!pin && text.length > 1400) {
        const points = Array.from(text);
        if (points.length > 1400) parts[0] = points.slice(0,1400).join('') + '\n…完整结果请在 DSH 查看。';
      }
      let sent = 0;
      let linkError = false;
      try {
        for (const content of parts) {
          if (closing || bot !== activeBot || !targetStillValid(target)) {
            record('推送条件已变化，已停止发送剩余内容。');
            return;
          }
          const receipt = await activeBot.sendProactive(target.openId, content);
          sent++;
          if (!ordinary) {
            try { await reportLinks.record({...target,sessionKey:sessionKey(sessionId)}, receipt); }
            catch { linkError = true; }
          }
        }
        record('QQ 接口已接受推送' + (sent > 1 ? '（共 ' + sent + ' 段）' : '') +
          (linkError ? '，但未能保存任务引用。' : ''));
      } catch (error) {
        const codes = [];
        if (Number.isInteger(error?.httpStatus)) codes.push('HTTP ' + error.httpStatus);
        if (Number.isInteger(error?.bizCode)) codes.push('QQ 错误码 ' + error.bizCode);
        record('主动推送失败' + (sent ? '，已发 ' + sent + '/' + parts.length + ' 段' : '') + (codes.length ? '（' + codes.join('，') + '）' : '') +
          '。请检查手机 QQ 是否允许该机器人主动发送。');
      }
    }).catch(() => {
      if (!closing && bot === activeBot) record('读取 QQ 推送配置失败，请在 DSH 检查会话记录。');
    }).finally(() => { pendingPushes--; });
  }
  return {
    status,
    ownsTask: id => Boolean(boundRecipient(id)),
    scheduleTarget,
    captureScheduleReply,
    noteScheduleStatus,
    noteDesktopStatus(status) {
      if (bot && qq.desktopRecipient && qq.allowedUsers?.includes(qq.desktopRecipient)) {
        noteScheduleStatus([], status, qq.appId, 'desktop');
      }
    },
    noteIncompleteSchedule(taskIds) {
      noteScheduleStatus(taskIds, '定时任务已触发，但 DSH 没有返回可发送的最终文字。请查看任务会话。');
    },
    deliverDesktopReply(text) {
      enqueueReply([],text,true,true);
    },
    deliverScheduleReply(taskIds, text, {desktopSession=false, desktopPrompt=false, sessionId} = {}) {
      if (taskIds.length) enqueueReply(taskIds,text,desktopSession,desktopPrompt,undefined,sessionId);
    },
    update(input) {
      const task = queue.then(() => apply(input));
      queue = task.catch(() => {});
      return task;
    },
    async close() { closing = true; endScan(); await queue; await bot?.close(); await bindingWrites; await pushQueue; await historyWrites; }
  };
}
