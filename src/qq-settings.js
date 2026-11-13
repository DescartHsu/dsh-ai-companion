import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { startOfficialQQ } from './qq-official.js';

// The settings page owns this private override. Keep credentials out of the
// example, client responses and main configuration (which users often share).
export async function managedQQ(dataDir) {
  try { return JSON.parse(await readFile(join(dataDir, 'qq-official.private.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export class QQInputError extends Error {}

export function createQQSettings(config, engine, start = startOfficialQQ) {
  let qq = config.qq ?? {};
  let bot = qq.enabled && qq.mode === 'official' ? start(qq, engine) : null;
  let queue = Promise.resolve();
  let closing = false;
  function status() {
    if (qq.enabled && qq.mode !== 'official') return {mode: 'onebot'};
    return {
      mode: qq.enabled ? 'official' : 'disabled', appId: qq.appId ?? '',
      hasSecret: Boolean(qq.appSecret || process.env[qq.appSecretEnv]),
      allowedUsers: qq.allowedUsers ?? [], ownerOpenId: qq.ownerOpenId ?? '',
      ...bot?.status()
    };
  }
  async function persist(next) {
    const path = join(config.dataDir, 'qq-official.private.json');
    const temp = path + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temp, JSON.stringify(next, null, 2), {flag: 'wx', mode: 0o600});
      await rename(temp, path);
    } finally { await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  }
  async function apply(input) {
    if (closing) throw new QQInputError('插件正在关闭');
    if (status().mode === 'onebot') throw new QQInputError('当前使用 OneBot，请先在配置中停用 OneBot。');
    let next;
    if (input.action === 'connect') {
      const {appId, appSecret = ''} = input;
      if (typeof appId !== 'string' || !/^\d{1,32}$/.test(appId)) throw new QQInputError('请填写数字 AppID。');
      if (typeof appSecret !== 'string' || appSecret.length > 1024) throw new QQInputError('AppSecret 格式无效。');
      if (String(config.ownerId).startsWith('qqbot:')) throw new QQInputError('请先调整配置中的 ownerId。');
      const same = appId === qq.appId;
      next = {enabled: true, mode: 'official', appId, appSecretEnv: qq.appSecretEnv || 'QQBOT_APP_SECRET',
        allowedUsers: same ? qq.allowedUsers ?? [] : [], ownerOpenId: same ? qq.ownerOpenId ?? '' : ''};
      if (appSecret.trim()) next.appSecret = appSecret.trim();
      else if (same && qq.appSecret) next.appSecret = qq.appSecret;
      const canReuseEnv = (same || !qq.appId) && process.env[next.appSecretEnv];
      if (!next.appSecret && !canReuseEnv) throw new QQInputError('请填写此机器人的 AppSecret。');
    } else if (input.action === 'authorize') {
      const id = input.openId;
      if (!bot || !id || id !== bot.status().pairedOpenId) throw new QQInputError('配对信息已变化，请刷新后再授权。');
      next = {...qq, allowedUsers: [...new Set([...qq.allowedUsers, id])]};
      if (input.shareOwner === true) next.ownerOpenId = id;
    } else if (input.action === 'disconnect') {
      next = {...qq, mode: 'official', enabled: false};
    } else { throw new QQInputError('不支持的操作。'); }
    await persist(next);
    if (input.action === 'authorize') Object.assign(qq, next);
    else {
      await bot?.close();
      bot = null;
      qq = next;
      config.qq = next;
      if (next.enabled) bot = start(next, engine);
    }
    return status();
  }
  return {
    status,
    update(input) {
      const task = queue.then(() => apply(input));
      queue = task.catch(() => {});
      return task;
    },
    async close() { closing = true; await queue; await bot?.close(); }
  };
}
