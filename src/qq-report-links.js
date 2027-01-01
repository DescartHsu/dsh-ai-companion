import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { quoteKeys, receiptKeys } from './qq-quotes.js';

const file = 'qq-report-links.private.json';
const maxAge = 7 * 24 * 60 * 60 * 1000;
const capacity = 256;

// Only the new, explicit user command is actionable. Never execute a command
// found in the quoted report, or use a report title/body as a task identifier.
export function isReportRerun(text) {
  return /^(?:请|麻烦)?(?:你)?(?:帮我|给我)?(?:把这(?:个|条)任务)?(?:补跑|重跑|重新跑|再跑|重新执行|再执行|重新运行|再运行|立即运行)(?:一下|一次|一遍|一回)?(?:这(?:个|条)任务)?(?:吧|下)?[。！!]*$/u.test(text.replace(/\s+/gu,''));
}

function digests(appId, openId, keys) {
  return Object.entries(keys).filter(([,value])=>value).map(([kind,value]) =>
    createHash('sha256').update(JSON.stringify([appId,openId,kind,value])).digest('hex'));
}

export function sessionKey(id) {
  return typeof id === 'string' && id ? createHash('sha256').update(id).digest('hex') : undefined;
}

// A 'new' target has a different session on every execution. Never select
// the latest report or an arbitrary involved session when the key is missing.
export async function reportSession(task, link, history) {
  const target = task.target;
  if (target?.kind === 'session' || target?.kind === 'new_once') {
    const id = target.sessionId;
    return !link.sessionKey || link.sessionKey === sessionKey(id) ? id : undefined;
  }
  if (target?.kind !== 'new' || !link.sessionKey) return;
  const matches = row => sessionKey(row?.targetSessionId) === link.sessionKey;
  if (matches(task.lastDelivery)) return task.lastDelivery.targetSessionId;
  if (!history) return;
  let before;
  for (let i=0; i<3; i++) {
    const page = await history({id:task.id,limit:100,...(before && {before})});
    if (page?.id !== task.id || !Array.isArray(page.records)) return;
    const row = page.records.find(matches);
    if (row) return row.targetSessionId;
    if (!page.nextBefore || before === page.nextBefore) return;
    before = page.nextBefore;
  }
}

// One bounded index per bot. Keep no report body, prompt or raw QQ identity.
export class QQReportLinks {
  constructor(dir, persist) {
    this.dir = dir;
    this.persist = persist;
  }
  async entries() {
    if (!this.loaded) this.loaded = readFile(join(this.dir,file),'utf8').then(raw=>{
      const rows = JSON.parse(raw);
      if (!Array.isArray(rows)) throw new Error('Invalid QQ report index');
      return rows.slice(0,capacity).filter(row => Number.isFinite(row?.time) && Array.isArray(row.keys) &&
        (row.id === null || (typeof row.id === 'string' && row.id)) && typeof row.desktop === 'boolean');
    }).catch(error=>{
      if (error.code === 'ENOENT') return [];
      this.loaded = undefined;
      throw error;
    });
    return this.loaded;
  }
  // Proactive reports and private chat confirmations can arrive concurrently.
  writes = Promise.resolve();
  record(target, receipt) {
    const work = this.writes.then(()=>this.save(target,receipt));
    this.writes = work.catch(()=>{});
    return work;
  }
  async save(target, receipt) {
    const keys = digests(target.appId,target.openId,receiptKeys(receipt));
    if (!keys.length) return;
    const entries = await this.entries();
    const ids = [...new Set(target.taskIds)];
    const time = Date.now();
    entries.unshift({time, keys, id:ids.length === 1 ? ids[0] : null, desktop:!!target.desktop,sessionKey:target.sessionKey});
    const keep = entries.filter(row => time - row.time < maxAge).slice(0,capacity);
    this.loaded = Promise.resolve(keep);
    await this.persist(keep,file);
  }
  async find(appId, message) {
    await this.writes;
    const keys = digests(appId,message.senderId,quoteKeys(message));
    if (!keys.length) return;
    const matches = (await this.entries()).filter(row => Date.now() - row.time < maxAge &&
      keys.some(key => row.keys.includes(key)));
    const [first] = matches;
    if (matches.some(row => !row.id || row.id !== first.id || row.desktop !== first.desktop ||
      row.sessionKey !== first.sessionKey)) return null;
    return first;
  }
}
