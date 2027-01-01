import { mkdir, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createQQSettings, loadScheduleRoutes, loadPushHistory, managedQQ, QQInputError } from './qq-settings.js';
import { ImageGeneration } from './image-generation.js';
import { VoiceSettings } from './voice.js';

// Keep the original bot in the existing data directory so its pairing,
// credentials, media settings and DSH session identities survive an upgrade.
export async function openQQAccounts(config, engine, {start, scan} = {}) {
  const root = join(config.dataDir,'qq-accounts');
  const slots = new Map();
  const reservations = new Map();
  let claims = Promise.resolve();
  let additions = Promise.resolve();
  let closing = false;

  function foreignTask(id, tasks) {
    return [...slots].some(([key, slot]) => key !== id && tasks.some(task => slot.manager.ownsTask(task)));
  }
  async function mount(id, dir, qq) {
    const primary = id === 'primary';
    if (!primary) await engine.ensureCharacter(id);
    const worker = primary ? engine : {
      config:engine.config, abort:engine.abort,
      get characterName() { return engine.nameFor(id); },
      get gender() { return engine.genderFor(id); },
      get harnessRouting() { return engine.harnessRouting; },
      get scheduleCatalog() { return engine.scheduleCatalog; },
      get scheduleHistory() { return engine.scheduleHistory; },
      get taskSessions() { return engine.taskSessions; },
      get runSchedule() { return engine.runSchedule; },
      get editSchedule() { return engine.editSchedule; },
      snapshot:()=>engine.snapshot(id),
      chat:(user,text,llm,note)=>engine.chat(user,text,llm,note,id),
      images:await ImageGeneration.open(dir), voice:await VoiceSettings.open(dir)
    };
    const manager = createQQSettings({...config,dataDir:dir,qq}, worker, start, scan,
      await loadScheduleRoutes(dir), await loadPushHistory(dir), {
        secondary:!primary,
        foreignTask:tasks=>foreignTask(id,tasks),
        claimTasks(tasks, save) {
          const result = claims.then(() => {
            if (foreignTask(id,tasks)) throw new QQInputError('任务已绑定其他机器人。');
            return save();
          });
          claims = result.catch(()=>{});
          return result;
        },
        reserveApp(appId, current) {
          if (current && current !== appId) throw new QQInputError('此配置已关联其他 AppID，请点击「添加机器人」。');
          if (reservations.has(appId) || [...slots].some(([key,s]) => key !== id && s.manager.status().appId === appId)) {
            throw new QQInputError('该 AppID 已在其他机器人配置中，请切换到已有机器人。');
          }
          reservations.set(appId,id);
          return () => reservations.delete(appId);
        }
      });
    slots.set(id,{manager,worker});
  }
  async function addAccount() {
    if (closing) throw new QQInputError('插件正在关闭');
    for (const [id,slot] of slots) if (!slot.manager.status().appId) return {accountId:id};
    const id = randomUUID();
    const dir = join(root,id);
    await mkdir(dir,{recursive:true,mode:0o700});
    await mount(id,dir,{mode:'official',enabled:false});
    return {accountId:id};
  }
  function getSlot(id = 'primary') {
    const slot = slots.get(id);
    if (!slot) throw new QQInputError('找不到此机器人，请刷新设置。');
    return slot;
  }
  function recipients(taskIds) {
    const all = [...slots.values()].map(s=>s.manager);
    const owners = all.filter(manager => taskIds.some(id=>manager.ownsTask(id)));
    return owners.length ? owners : all;
  }
  try {
    await mount('primary',config.dataDir,config.qq);
    if (slots.get('primary').manager.status().mode === 'onebot') return slots.get('primary').manager;
    let dirs;
    try { dirs = await readdir(root,{withFileTypes:true}); }
    catch (error) { if (error.code !== 'ENOENT') throw error; dirs = []; }
    for (const entry of dirs) {
      if (!entry.isDirectory() || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(entry.name)) continue;
      const dir = join(root,entry.name);
      const stored = await managedQQ(dir);
      await mount(entry.name,dir,stored ?? {mode:'official',enabled:false});
    }
  } catch (error) {
    await Promise.all([...slots.values()].map(s=>s.manager.close()));
    throw error;
  }
  return {
    status() {
      const accounts = [...slots].map(([accountId,{manager,worker}]) => ({
        ...manager.status(),accountId,role:{name:worker.characterName,gender:worker.gender,state:worker.snapshot()},
        images:worker.images.status(),voice:worker.voice.status(worker.characterName)
      }));
      return {...accounts[0],accounts};
    },
    media(accountId) { return getSlot(accountId).worker; },
    update(input) {
      if (input.action !== 'addAccount') return getSlot(input.accountId).manager.update(input);
      const result = additions.then(addAccount);
      additions = result.catch(()=>{});
      return result;
    },
    deliverDesktopReply(text) { for (const {manager} of slots.values()) manager.deliverDesktopReply(text); },
    noteDesktopStatus(status) { for (const {manager} of slots.values()) manager.noteDesktopStatus(status); },
    deliverScheduleReply(ids,text,options) { for (const m of recipients(ids)) m.deliverScheduleReply(ids,text,options); },
    captureScheduleReply(ids,options) {
      const deliveries = recipients(ids).map(manager => manager.captureScheduleReply(ids,options));
      return text => { for (const deliver of deliveries) deliver(text); };
    },
    noteIncompleteSchedule(ids) { for (const m of recipients(ids)) m.noteIncompleteSchedule(ids); },
    noteScheduleStatus(ids,message) { for (const m of recipients(ids)) m.noteScheduleStatus(ids,message); },
    async close() {
      closing = true;
      await additions;
      await Promise.all([...slots.values()].map(s=>s.manager.close()));
    }
  };
}
