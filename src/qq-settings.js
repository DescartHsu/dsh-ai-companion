import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { startOfficialQQ } from './qq-official.js';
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

export function createQQSettings(config, engine,
  start = (settings, worker, bind) => startOfficialQQ(settings,worker,undefined,bind),
  scan = startQrConnect, routes = {}) {
  let qq = config.qq ?? {};
  let queue = Promise.resolve();
  let closing = false;
  let bindingWrites = Promise.resolve();
  let bot = qq.enabled && qq.mode === 'official' ? start(qq, engine, bindSchedule) : null;
  let attempt;
  let scanState = null;
  let scannedUser = null;
  let lastPush = null;
  let pushQueue = Promise.resolve();
  let pendingPushes = 0;
  function endScan(state = null) {
    const old = attempt;
    attempt = undefined;
    scanState = state;
    if (old) { clearTimeout(old.timer); old.controller.abort(); }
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
          scanState = {phase: 'connecting'};
          const task = queue.then(async () => {
            if (attempt !== current || closing) return;
            const [credential] = credentials;
            if (!credential?.appSecret) throw new Error('Missing credentials');
            await apply({action: 'connect', appId: String(credential.appId), appSecret: credential.appSecret}, current);
            if (typeof credential.userOpenid === 'string' && /^[\w-]{1,128}$/.test(credential.userOpenid)) {
              scannedUser = credential.userOpenid;
            }
            endScan();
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
      mode: qq.enabled ? 'official' : 'disabled', appId: qq.appId ?? '',
      hasSecret: Boolean(qq.appSecret || process.env[qq.appSecretEnv]),
      allowedUsers: qq.allowedUsers ?? [], ownerOpenId: qq.ownerOpenId ?? '',
      harness: qq.harness ?? null, harnessAvailable: Boolean(engine.harnessRouting),
      scheduleAvailable: Boolean(engine.scheduleCatalog), schedulePush: qq.schedulePush ?? null, lastPush,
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
    const work = bindingWrites.then(async () => {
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
    });
    bindingWrites = work.catch(() => {});
    return work;
  }
  async function apply(input, fromScan) {
    if (closing) throw new QQInputError('插件正在关闭');
    if (status().mode === 'onebot') throw new QQInputError('当前使用 OneBot，请先在配置中停用 OneBot。');
    if (input.action === 'catalog') {
      if (!engine.harnessRouting) throw new QQInputError('DSH 会话服务尚未就绪。');
      return engine.harnessRouting.catalog();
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
      await persist({...qq, schedulePush});
      qq.schedulePush = schedulePush;
      lastPush = null;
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
    if (input.action === 'cancelScan') { endScan(); return status(); }
    let next;
    if (input.action === 'connect') {
      const {appId, appSecret = ''} = input;
      if (typeof appId !== 'string' || !/^\d{1,32}$/.test(appId)) throw new QQInputError('请填写数字 AppID。');
      if (typeof appSecret !== 'string' || appSecret.length > 1024) throw new QQInputError('AppSecret 格式无效。');
      if (String(config.ownerId).startsWith('qqbot:')) throw new QQInputError('请先调整配置中的 ownerId。');
      const same = appId === qq.appId;
      next = {enabled: true, mode: 'official', appId, appSecretEnv: qq.appSecretEnv || 'QQBOT_APP_SECRET',
        harness: same || !qq.appId ? qq.harness ?? null : null,
        schedulePush: same ? qq.schedulePush ?? null : null,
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
    await persist(next);
    if (input.action === 'authorize') {
      Object.assign(qq, next);
      scannedUser = null;
    }
    else {
      if (!fromScan) endScan();
      scannedUser = null;
      await bot?.close();
      bot = null;
      qq = next;
      config.qq = next;
      lastPush = null;
      if (next.enabled) bot = start(next, engine, bindSchedule);
    }
    return status();
  }
  function scheduleTarget(taskIds) {
    if (closing || !bot || !taskIds.length) return null;
    const targets = taskIds.map(id => routes[qq.appId]?.[id] ??
      (qq.schedulePush?.taskIds.includes(id) ? qq.schedulePush.openId : null));
    const openId = targets[0];
    if (!openId || !qq.allowedUsers?.includes(openId) || targets.some(id => id !== openId)) return null;
    return {appId:qq.appId, openId, taskIds};
  }
  function targetStillValid(target) {
    return qq.appId === target.appId && scheduleTarget(target.taskIds)?.openId === target.openId;
  }
  return {
    status,
    scheduleTarget,
    pushScheduleReply(target, text) {
      if (!targetStillValid(target)) return;
      const activeBot = bot;
      if (pendingPushes >= 16) {
        lastPush = {time:Date.now(), status:'推送队列已满，本次结果可在桌面查看。'};
        return;
      }
      pendingPushes++;
      pushQueue = pushQueue.then(async () => {
        if (!targetStillValid(target) || bot !== activeBot) return;
        const push = {time:Date.now(), status:'正在推送至 QQ'};
        lastPush = push;
        const points = Array.from(text);
        const content = points.length > 1400 ? points.slice(0,1400).join('') + '\n…完整结果请在 DSH 查看。' : text;
        try {
          await activeBot.sendProactive(target.openId, content);
          push.status = 'QQ 接口已接受推送';
        } catch (error) {
          const codes = [];
          if (Number.isInteger(error?.httpStatus)) codes.push('HTTP ' + error.httpStatus);
          if (Number.isInteger(error?.bizCode)) codes.push('QQ 错误码 ' + error.bizCode);
          push.status = '主动推送失败' + (codes.length ? '（' + codes.join('，') + '）' : '') +
            '。请检查手机 QQ 是否允许该机器人主动发送。';
        }
      }).finally(() => { pendingPushes--; });
    },
    update(input) {
      const task = queue.then(() => apply(input));
      queue = task.catch(() => {});
      return task;
    },
    async close() { closing = true; endScan(); await queue; await bot?.close(); await bindingWrites; await pushQueue; }
  };
}
