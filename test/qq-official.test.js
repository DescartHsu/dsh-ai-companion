import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createHarnessRouting} from '../src/qq-harness.js';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { QQBot } from '@tencent-connect/qqbot-nodejs';
import { startOfficialQQ } from '../src/qq-official.js';
import { createQQSettings, loadScheduleRoutes, loadPushHistory, managedQQ } from '../src/qq-settings.js';
import { startServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { ImageGeneration, imagePrompt } from '../src/image-generation.js';
import { VoiceSettings } from '../src/voice.js';
import { guardScheduleDispatch, observeScheduleReplies } from '../src/qq-schedule.js';
import { QQQuotes, missingQuote } from '../src/qq-quotes.js';
import { isReportRerun } from '../src/qq-report-links.js';
import { editTask, parseTaskEdit, quietReason } from '../src/qq-task-edit.js';
import { openQQAccounts } from '../src/qq-accounts.js';
import { Companion } from '../src/engine.js';
import { decode, getDuration, isSilk } from 'silk-wasm';

test('recover the observed weather route without a schedule catalog and retain the push result after restart', async t => {
  const dir = await mkdtemp(join(tmpdir(),'qq-diagnostic-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const config = {dataDir:dir,qq:{mode:'official',enabled:true,appId:'42',allowedUsers:['alice']}};
  const sent = [];
  const start = () => ({status:()=>({}),close(){},sendProactive:(id,text)=>sent.push([id,text])});
  const manager = createQQSettings(config,{},start);
  const id = 'schedule-weather';
  const events = [
    {type:'turn/start',data:{turn:1}},
    {type:'user/message',data:{source:{kind:'schedule'},content:[{type:'text',text:'[SCHEDULE REMINDER]\nschedule_id_json: "schedule-weather"'}]}},
    {type:'assistant/message',data:{turn:1,message:{content:[{type:'text',text:'天气报告。'}]}}},
    {type:'turn/end',seq:3,data:{turn:1,reason:{kind:'completed'}}}
  ];
  const session = {eventAt:seq=>events[seq]};
  let observe;
  observeScheduleReplies({on:(_,fn)=>{observe=fn;}},manager);
  observe(session,events[3]);
  await until(()=>manager.status().lastPush?.status.includes('收件人'));
  assert.deepEqual(sent,[]);
  const inspect = {action:'inspectSchedules',appId:'42'};
  assert.equal((await manager.update(inspect)).tasks[0].id,id);
  const repair = {action:'repairSchedule',appId:'42',id,openId:'alice'};
  await assert.rejects(manager.update({...repair,openId:'unknown'}));
  await assert.rejects(manager.update({...repair,id:'schedule-unseen'}));
  await manager.update(repair);
  const newSession = {eventAt:seq=>events[seq]};
  observe(newSession,events[3]);
  observe(newSession,events[3]);
  await until(()=>manager.status().lastPush?.status === 'QQ 接口已接受推送');
  assert.deepEqual(sent,[['alice','天气报告。']]);
  await manager.close();
  const saved = await loadPushHistory(dir);
  assert.ok(!JSON.stringify(saved).includes('天气报告。'));
  const reopened = createQQSettings(config,{},start,undefined,await loadScheduleRoutes(dir),saved);
  assert.equal(reopened.status().lastPush.status,'QQ 接口已接受推送');
  assert.equal((await reopened.update(inspect)).tasks[0].openId,'alice');
  await reopened.close();
});

test('an unbound legacy QQ task recovers its private recipient before the first push', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'qq-old-task-'));
  const route = {model:{provider:'mock',model:'test'}};
  const config = {dataDir:dir, qq:{mode:'official',enabled:true,appId:'1234',harness:route,allowedUsers:['alice','bob']}};
  const sourceId = 'qq-companion-' + createHash('sha256').update(JSON.stringify(
    [dir,'1234','bob',null,join(dir,'qq-workspace'),'mock','test',null])).digest('hex');
  const event = (type, data) => ({type,data});
  function creation(turn, id, origin, nested) {
    const name = nested ? 'run_code' : 'schedule_create';
    const content = [{type:'text',text:JSON.stringify({status:'active',id})}];
    const marker = '这是 QQ 私聊。结合此前对话理解本条请求。';
    return [
      event('turn/start',{turn}),
      event('system/message',{turn,message:{content:[{type:'text',text:origin === 'desktop' ? 'Desktop' : marker}]}}),
      event('user/message',{source:{kind:'user'},content:[{type:'text',text:marker}]}),
      event('user/message',{source:{kind:'time-context',form:'snapshot'},content:[{type:'text',text:'系统时间'}]}),
      ...(origin === 'mixed' ? [event('user/message',{source:{kind:'user'}})] : []),
      ...(origin === 'memory' ? [event('user/message',{source:{kind:'memory'}})] : []),
      event('tool/call',{turn,name,callId:'call'}),
      nested ? event('tool/ptc-dispatch',{name:'schedule_create',rootCallId:'call',content}) :
        event('tool/result',{turn,message:{source:{callId:'call'},content}}),
      event('turn/end',{turn,reason:{kind:'completed'}})
    ];
  }
  const events = [...creation(1,'schedule-own','qq',true), ...creation(2,'schedule-desktop','desktop',false),
    ...creation(3,'schedule-mixed','mixed',false), ...creation(4,'schedule-memory','memory',false)];
  let reads = 0;
  let closed = 0;
  const routing = createHarnessRouting({get:()=>undefined, agents:{get:()=>undefined}, sessionPersistence:{
    stat:async id=>id === sourceId,
    async open(id,mode) {
      assert.equal(id,sourceId);
      assert.equal(mode,'read');
      reads++;
      return {inheritedEventCount:3,read:async offset => {assert.equal(offset,3);return {events};},close:()=>{closed++;}};
    }
  }},config);
  const sent = [];
  const engine = {harnessRouting:routing};
  const manager = createQQSettings(config,engine,()=>({sendProactive:async (...args)=>sent.push(args),close(){}}));
  t.after(async () => {
    // The send callback can finish before the last push history write.
    await manager.close();
    await rm(dir, {recursive:true, force:true});
  });
  manager.deliverScheduleReply(['schedule-desktop','schedule-own'],'private mixed result');
  manager.deliverScheduleReply(['schedule-mixed'],'private desktop steering');
  manager.deliverScheduleReply(['schedule-memory'],'historical ownership not confirmed');
  manager.deliverScheduleReply(['schedule-own'],'weather');
  await until(()=>sent.length === 1);
  assert.deepEqual(sent,[['bob','weather']]);
  assert.deepEqual(await loadScheduleRoutes(dir),{'1234':{'schedule-own':'bob'}});
  assert.equal(closed,reads);
  const previousReads = reads;
  manager.deliverScheduleReply(['schedule-own'],'next occurrence');
  await until(()=>sent.length === 2);
  assert.equal(reads,previousReads);
});

test('desktop forwarding sends catalogued desktop jobs once and preserves private task ownership', async t => {
  const dir = await mkdtemp(join(tmpdir(),'qq-desktop-'));
  const config = {dataDir:dir,qq:{mode:'official',enabled:true,appId:'42',allowedUsers:['alice','bob']}};
  const sent = [];
  const engine = {scheduleCatalog:async()=>[
    {id:'schedule-weather',involvedSessionIds:['desktop-room']},
    {id:'schedule-private',involvedSessionIds:['qq-companion-other','desktop-room']},
    {id:'schedule-legacy',involvedSessionIds:[]}
  ]};
  const manager = createQQSettings(config,engine,()=>({status:()=>({}),close(){},
    sendProactive:async(id,text)=>sent.push([id,text])}),undefined,{'42':{'schedule-bound':'bob'}});
  t.after(async () => {
    await manager.close();
    await rm(dir,{recursive:true,force:true});
  });
  const desktop = {desktopSession:true};
  manager.deliverDesktopReply('默认关闭');
  manager.deliverScheduleReply(['schedule-weather'],'开启前',desktop);
  await until(()=>manager.status().lastPush?.status.includes('收件人'));
  await manager.update({action:'desktopRecipient',appId:'42',openId:'alice'});
  manager.deliverScheduleReply(['schedule-private'],'其他 QQ 会话',desktop);
  manager.deliverScheduleReply(['schedule-legacy'],'来源缺失',desktop);
  manager.deliverScheduleReply(['schedule-private','schedule-weather'],'混合来源',desktop);
  manager.deliverScheduleReply(['schedule-bound','schedule-weather'],'不同收件人',desktop);
  manager.deliverScheduleReply(['schedule-bound'],'含桌面插话',{...desktop,desktopPrompt:true});
  manager.deliverScheduleReply(['schedule-bound'],'原私聊',desktop);
  manager.deliverScheduleReply(['schedule-weather'],'桌面天气',desktop);
  manager.deliverDesktopReply('普通桌面任务');
  await until(()=>sent.some(([,text])=>text === '普通桌面任务'));
  assert.deepEqual(sent,[['bob','原私聊'],['alice','桌面天气'],['alice','普通桌面任务']]);
  const turn = scheduleSession(manager);
  turn({tasks:['schedule-private'],children:['private']});
  turn({reports:['private'],text:'不可转给桌面收件人'});
  turn({tasks:['schedule-bound','schedule-weather'],children:['mixed']});
  turn({reports:['mixed'],text:'不能混合两位收件人'});
  turn({tasks:['schedule-weather'],children:['weather']});
  turn({reports:['weather'],text:'桌面定时汇总'});
  await until(()=>sent.some(([,text])=>text === '桌面定时汇总'));
  assert.deepEqual(sent.slice(3),[['alice','桌面定时汇总']]);
});

function scheduleSession(qq, id='inspection') {
  let observe;
  observeScheduleReplies({on:(_,fn)=>{observe=fn;}},qq);
  const events = [];
  const session = {id,eventAt:seq=>events[seq]};
  let turn = 18;
  return ({tasks=[], children=[], reports=[], inputs=[], text='进度', reason='completed'}={}) => {
    const emit = (type,data) => {
      const event = {type,data,seq:events.length};
      events.push(event);
      observe(session,event);
    };
    const user = (source,content='') => emit('user/message',{source,content:[{type:'text',text:content}]});
    emit('turn/start',{turn:++turn});
    if (tasks.length) user({kind:'schedule'},'[SCHEDULE REMINDER BATCH]\nreminders_json: '+
      JSON.stringify(tasks.map(schedule_id=>({schedule_id}))));
    for (const senderSessionId of reports) user({kind:'subagent-settled',form:'notice',senderSessionId,stopReason:'completed'});
    for (const source of inputs) user(source,'[SCHEDULE REMINDER]\nschedule_id_json: "schedule-a"');
    for (const childId of children) emit('subagent/catalog',{childId,mode:'spawn',version:3});
    emit('assistant/message',{turn,message:{content:[{type:'text',text}]}});
    emit('turn/end',{turn,reason:{kind:reason}});
    observe(session,events.at(-1));
  };
}

test('overlapping reminders track only their own children, including new work on later wakes', () => {
  const sent = [];
  const qq = {deliverScheduleReply:(ids,text)=>sent.push([ids,text]),noteIncompleteSchedule:()=>{}};
  const turn = scheduleSession(qq);
  turn({tasks:['a','b'],children:['files','notes'],text:'汇总已启动'});
  turn({tasks:['a','b'],children:['other']});
  turn({reports:['notes'],children:['review']});
  turn({reports:['files'],inputs:[{kind:'memory'}]});
  turn({reports:['foreign'],text:'无关子代理'});
  turn({inputs:[{kind:'user',rpcId:'desktop'}],text:'桌面工作'});
  turn({inputs:[{kind:'agent-message',form:'relay',senderSessionId:'review'}]});
  assert.deepEqual(sent,[]);
  turn({reports:['other'],text:'第二次汇总'});
  turn({reports:['review'],text:'第一次汇总'});
  turn({reports:['review'],text:'重复通知'});
  turn({tasks:['a'],text:'普通定时回复'});
  assert.deepEqual(sent,[[['a','b'],'第二次汇总'],[['a','b'],'第一次汇总'],[['a'],'普通定时回复']]);
});

test('child ids are scoped to the parent and expire without rebinding old wakes', t => {
  t.mock.timers.enable({apis:['Date'],now:1000});
  let observe;
  const sent = [];
  observeScheduleReplies({on:(_,fn)=>{observe=fn;}},{deliverScheduleReply:(ids,text)=>sent.push([ids,text])});
  const parent = {id:'one'};
  const emit = (session,type,data) => observe(session,{type,data});
  emit(parent,'turn/start',{turn:1});
  emit(parent,'user/message',{source:{kind:'schedule'},content:[{type:'text',text:'[SCHEDULE REMINDER]\nschedule_id_json: "a"'}]});
  emit(parent,'subagent/catalog',{childId:'files'});
  emit(parent,'turn/end',{turn:1,reason:{kind:'completed'}});
  function wake(session) {
    emit(session,'turn/start',{turn:2});
    emit(session,'user/message',{source:{kind:'subagent-settled',form:'notice',senderSessionId:'files'}});
    emit(session,'assistant/message',{turn:2,message:{content:[{type:'text',text:'其他会话'}]}});
    emit(session,'turn/end',{turn:2,reason:{kind:'completed'}});
  }
  wake({id:'two'});
  t.mock.timers.tick(6 * 60 * 60 * 1000);
  wake(parent);
  assert.deepEqual(sent,[]);
});

test('mixed, cancelled, spoofed and cross-execution wakes cannot forward reports', () => {
  const qq = {deliverScheduleReply:()=>assert.fail('private schedule'),deliverDesktopReply:()=>assert.fail('desktop'),
    noteIncompleteSchedule:()=>{}};
  for (const extra of [
    {inputs:[{kind:'user',rpcId:'desktop'}]}, {inputs:[{kind:'user'}]}, {inputs:[{kind:'user-approval'}]},
    {inputs:[{kind:'other'}]}, {tasks:['different']}, {reports:['x','unrelated']},
    {reports:['x','y']}, {reason:'cancelled'}, {reason:'error'}, {text:''}
  ]) {
    const turn = scheduleSession(qq);
    turn({tasks:['a'],children:['x']});
    turn({tasks:['b'],children:['y']});
    turn({reports:['x'],...extra});
    turn({reports:['x'],text:'迟到的回报'});
  }
  const turn = scheduleSession(qq);
  turn({tasks:['a'],children:['x']});
  turn({inputs:[{kind:'subagent-settled',form:'other',senderSessionId:'x'}]});
  turn({inputs:[{kind:'user'}]});
  turn({reports:['another']});
  turn({tasks:['b'],children:['z'],inputs:[{kind:'user-approval'}]});
  turn({reports:['z']});
});

test('delayed reports keep their authorized target and never switch recipients or truncate details', async t => {
  const dir = await mkdtemp(join(tmpdir(),'qq-child-task-'));
  const sent = [];
  const config = {dataDir:dir,qq:{mode:'official',enabled:true,appId:'42',allowedUsers:['alice','bob'],
    desktopRecipient:'bob',schedulePush:{openId:'alice',taskIds:['a','b']}}};
  const manager = createQQSettings(config,{scheduleCatalog:async()=>[{id:'a'},{id:'b'}]},
    ()=>({status:()=>({}),sendProactive:async(id,text)=>sent.push([id,text]),close(){}}));
  t.after(async()=>{await manager.close();await rm(dir,{recursive:true,force:true});});
  const turn = scheduleSession(manager);
  const tasks = ['a','b'];
  turn({tasks,children:['files','notes']});
  assert.match(manager.status().lastPush.status,/等待 2 个/);
  turn({reports:['files']});
  assert.match(manager.status().lastPush.status,/等待 1 个/);
  const report = '《示例阅读周报》\n'+'笔记明细'.repeat(450);
  turn({reports:['notes'],text:report});
  await until(()=>manager.status().lastPush.status === 'QQ 接口已接受推送');
  assert.deepEqual(sent,[['alice',report]]);
  turn({tasks,children:['long']});
  const long = '单'.repeat(4799)+'📦笔记尾注';
  turn({reports:['long'],text:long});
  await until(()=>sent.length >= 3);
  assert.deepEqual(sent.slice(1),[['alice','单'.repeat(4799)],['alice','📦笔记尾注']]);
  turn({tasks,children:['reassigned']});
  await manager.update({action:'schedulePush',appId:'42',taskIds:tasks,openId:'bob'});
  turn({reports:['reassigned'],text:'旧报告不能发给新收件人'});
  await until(()=>manager.status().lastPush.status.includes('绑定已变化'));
  turn({tasks,children:['revoked']});
  await manager.update({action:'schedulePush',appId:'42',taskIds:[]});
  turn({reports:['revoked'],text:'不能转给桌面接管账号'});
  await until(()=>manager.status().lastPush.status.includes('绑定已变化'));
  assert.equal(sent.length,3);
});

test('DSH change notices can share the reminder turn only for the same task', () => {
  let observe;
  const sent = [];
  observeScheduleReplies({on:(_type,callback)=>{observe=callback;}}, {
    deliverScheduleReply:(ids,text)=>sent.push([ids,text]),
    noteIncompleteSchedule:()=>assert.fail('expected output')
  });
  const session = {};
  const emit = (type,data)=>observe(session,{type,data});
  const input = (header,id)=>emit('user/message',{source:{kind:'schedule'},
    content:[{type:'text',text:header+'\nschedule_id_json: '+JSON.stringify(id)}]});
  for (const [turn, notice, reminder] of [[1,'other','mine'],[2,'mine',null],[3,'mine','mine']]) {
    emit('turn/start',{turn});
    input('[SCHEDULE CHANGE]',notice);
    if (reminder) input('[SCHEDULE REMINDER]',reminder);
    emit('assistant/message',{turn,message:{content:[{type:'text',text:'今日天气'}]}});
    emit('turn/end',{turn,reason:{kind:'max-tokens'}});
  }
  assert.deepEqual(sent,[[['mine'],'今日天气\n（已达到本轮输出上限）']]);
});

test('schedule replies accept native step context but hold human and unknown messages regardless of text', () => {
  let observe;
  const sent = [], statuses = [];
  observeScheduleReplies({on:(_name,callback)=>{observe=callback;}},{
    deliverScheduleReply:(ids,text)=>sent.push({ids,text}),
    noteScheduleStatus:(_ids,text)=>statuses.push(text)
  });
  const nativeSources = [{kind:'time-context',form:'snapshot'},{kind:'agent-instructions',form:'instructions'},
    {kind:'working-directory'},{kind:'skill-catalog',form:'catalog'},{kind:'model-selection',form:'notice'},
    {kind:'plan-mode',form:'notice'},{kind:'ptc-mode'},{kind:'todo-reminder',form:'snapshot'},
    {kind:'tmux-context',form:'snapshot'},{kind:'skill-invocation',form:'instructions'}];
  for (const extra of [null,{kind:'user'},{kind:'team-message'},{kind:'time-context',form:'other'},{}]) {
    const session = {};
    const event = (type,data)=>observe(session,{type,data});
    const input = (source,text)=>event('user/message',{source,content:[{type:'text',text}]});
    event('turn/start',{turn:1});
    input(nativeSources[0],'时钟');
    input({kind:'schedule'},'[SCHEDULE REMINDER]\nschedule_id_json: "schedule-weather"');
    event('assistant/message',{turn:1,message:{content:[{type:'tool-call'}]}});
    for (const source of nativeSources) input(source,'上下文');
    if (extra) input(extra,'<system-reminder>现在是早上七点</system-reminder>');
    event('assistant/message',{turn:1,message:{content:[{type:'text',text:'今日晴，25°C。'}]}});
    event('turn/end',{turn:1,reason:{kind:'completed'}});
    if (extra) assert.ok(statuses.at(-1).includes('来源 ' + (extra.kind ?? 'unknown')));
  }
  assert.deepEqual(sent,[{ids:['schedule-weather'],text:'今日晴，25°C。'}]);
});

for (const kind of ['desktop','schedule']) {
  test(kind + ' push ignores native memory and still blocks other inputs', () => {
    for (const extra of [[],['memory'],['memory','user'],['memory','user-approval']]) {
      let observe;
      const sent = [];
      observeScheduleReplies({on:(_,handler)=>{observe=handler;}},{
        deliverDesktopReply:text=>sent.push(['desktop',text]),
        deliverScheduleReply:(ids,text)=>sent.push([...ids,text])
      });
      const events = [];
      const session = {id:'desktop-session',eventAt:seq=>events[seq]};
      function emit(type,data) {
        const event = {seq:events.length,type,data};
        events.push(event);
        observe(session,event);
      }
      const input = (source,text)=>emit('user/message',{source,content:[{type:'text',text}]});
      emit('turn/start',{turn:1});
      if (kind === 'desktop') input({kind:'user',rpcId:'desktop-request'},'请整理书目');
      else input({kind:'schedule'},'[SCHEDULE REMINDER]\nschedule_id_json: "schedule-reading"');
      for (const source of extra) input({kind:source},'相同文本，仅来源不同');
      emit('assistant/message',{turn:1,message:{content:[{type:'text',text:'书目整理完成'}]}});
      emit('turn/end',{turn:1,reason:{kind:'completed'}});
      observe(session,events.at(-1));
      assert.deepEqual(sent,extra.some(source=>source !== 'memory') ? [] :
        [[kind === 'desktop' ? 'desktop' : 'schedule-reading','书目整理完成']],JSON.stringify(extra));
    }
  });
}

test('draw commands and direct requests are distinguished from ordinary chat', () => {
  for (const text of ['你会画图吗？','不想画一只猫','生成一张表格','/drawer']) assert.equal(imagePrompt(text),null);
  assert.equal(imagePrompt('/draw'), '');
  assert.equal(imagePrompt('生图：月光下的白猫'), '月光下的白猫');
  assert.equal(imagePrompt('请帮我画一只猫'), '猫');
  assert.equal(imagePrompt('生成一张图片：白猫'), '白猫');
  assert.equal(imagePrompt('生成一张白猫的插画'), '白猫的插画');
});

test('companion selfie requests use the selected character while discussion stays in chat', () => {
  const character = {characterName:'小葵',gender:'female'};
  for (const request of ['自拍','给我自拍一张','发张自拍给我看看','小葵，能不能给我发一张你的自拍照？',
    '我想看看你的照片','/draw 自拍','拍张照给我','自拍，背景是海边']) {
    const prompt = imagePrompt(request,character);
    assert.match(prompt,/小葵/,request);
    assert.match(prompt,/女性/,request);
  }
  assert.match(imagePrompt('自拍，背景是海边',character),/海边/);
  for (const request of ['不要发自拍','你会自拍吗？','自拍怎么拍才好看','你的自拍很好看','发张自拍教程给我',
    '自拍，怎么拍好看？','给我看看别人的自拍','我昨天拍了自拍']) assert.equal(imagePrompt(request,character),null,request);
  assert.equal(imagePrompt('/draw 宇航员在月球自拍',character),'宇航员在月球自拍');
});

test('QQ configuration accepts pairing without an allowlist entry and validates channel credentials', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'qq-config-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const example = JSON.parse(await readFile(new URL('../config.example.json', import.meta.url), 'utf8'));
  const path = join(dir, 'config.json');
  const envKey = 'COMPANION_TEST_QQ_CONFIG_' + process.pid;
  process.env[envKey] = 'isolated-test-token-0123456789';
  t.after(() => { delete process.env[envKey]; });
  const config = {...example, dataDir: dir, tokenEnv: envKey};
  async function check(qq) {
    await writeFile(path, JSON.stringify({...config, qq}));
    return loadConfig(path);
  }
  const official = {...example.qq, enabled: true, appId: '123', appSecretEnv: envKey};
  assert.equal((await check(official)).qq.mode, 'official');
  await assert.rejects(check({...official, appSecretEnv: ''}), /AppSecret/);
  await assert.rejects(check({...official, ownerOpenId: 'unlisted'}), /ownerOpenId/);
  await assert.rejects(check({...official, allowedUsers: ['*']}), /allowedUsers/);
  await assert.rejects(check({...official, mode: 'invalid'}), /Unknown QQ/);
  const legacy = {enabled: true, baseUrl: 'http://localhost:3000', allowedUsers: ['123'], tokenEnv: envKey, secretEnv: envKey};
  assert.deepEqual((await check(legacy)).qq, legacy);
});

async function until(predicate) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for local gateway');
    await delay(10);
  }
}

test('QR login rotates and cancels attempts, then saves only confirmed credentials on the host', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'qq-scan-'));
  t.after(() => rm(dataDir, {recursive: true, force: true}));
  const sessions = [];
  const config = {dataDir, ownerId: 'owner'};
  const manager = createQQSettings(config, {}, () => ({status: () => ({connection:'connected'}), close() {}}),
    (callbacks, options) => sessions.push({callbacks, options}));
  t.after(() => manager.close());
  await manager.update({action: 'scan'});
  const first = sessions[0];
  await first.callbacks.onQrDisplayed('https://example.test/first');
  assert.match(manager.status().scan.image, /^data:image\/png;base64,/);
  first.callbacks.onQrExpired();
  assert.equal(manager.status().scan.phase, 'loading');
  await manager.update({action: 'cancelScan'});
  assert.ok(first.options.signal.aborted);
  first.callbacks.onSuccess([{appId: '1', appSecret: 'stale'}]);
  assert.equal(await managedQQ(dataDir), null);
  await manager.update({action: 'scan'});
  sessions[1].callbacks.onSuccess([{appId:'123', appSecret:'test-credential', userOpenid:'scanner'}]);
  await until(() => manager.status().connection === 'connected');
  assert.equal(manager.status().scan, null);
  assert.ok(!JSON.stringify(manager.status()).includes('test-credential'));
  assert.equal((await managedQQ(dataDir)).appId, '123');
  assert.deepEqual(manager.status().allowedUsers, []);
  assert.equal(manager.status().pairedOpenId, 'scanner');
  await manager.update({action:'authorize', openId:'scanner'});
  assert.deepEqual(manager.status().allowedUsers, ['scanner']);
});

test('QQ quote lookup isolates private chats and expires cached text without guessing', t => {
  t.mock.timers.enable({apis:['Date'],now:1000});
  const quotes = new QQQuotes();
  const message = {senderId:'a',refMsgIdx:'21',msgType:103};
  quotes.remember('a',{message:{id:'voice1',ext_info:{ref_idx:'21'}}},'原语音','语音');
  quotes.remember('b',{id:'id2',ext_info:{ref_idx:'21'}},'另一个人的答复');
  assert.equal(quotes.resolve(message).text,'原语音');
  assert.equal(quotes.resolve({...message,senderId:'b'}).text,'另一个人的答复');
  assert.equal(quotes.resolve({...message,senderId:'c'}).missing,true);
  assert.equal(quotes.resolve({senderId:'a',raw:{message_reference:{message_id:'voice1'}}}).kind,'语音');
  assert.equal(quotes.resolve({senderId:'a',msgIdx:'21',content:'普通消息'}),null);
  t.mock.timers.tick(24 * 60 * 60 * 1000);
  assert.equal(quotes.resolve(message).missing,true);
  assert.equal(quotes.resolve({...message,msgElements:[{attachments:[{asr_refer_text:'平台语音转写'}]}]}).text,'平台语音转写');
});

test('report reruns require explicit text commands, not questions, negations or quoted examples', () => {
  for (const text of ['补跑一下',' 请帮我重跑一次！','重新执行一次','再跑一遍吧']) assert.ok(isReportRerun(text));
  for (const text of ['不要补跑一下','需要补跑一下吗？','重新执行？','他说「补跑一下」','只解释一下']) {
    assert.equal(isReportRerun(text),false);
  }
});

test('quoted report reruns persist per receipt, reject mixed or revoked routes and never retry uncertain runs', async t => {
  const dataDir = await mkdtemp(join(tmpdir(),'qq-rerun-'));
  const qq = {mode:'official',enabled:true,appId:'42',allowedUsers:['alice','bob'],desktopRecipient:'alice',
    schedulePush:{openId:'alice',taskIds:['reading','weather']}};
  const calls = [];
  let count = 0, rerun;
  const start = (_settings,_worker,_bind,handler) => {
    rerun = (ref,senderId='alice',appId='42',extra={}) =>
      handler(appId,{senderId,refMsgIdx:ref,...extra},new AbortController().signal);
    return {status:()=>({}),close(){},async sendProactive() {
      count++;
      return {id:'receipt-'+count,ext_info:{ref_idx:String(count)}};
    }};
  };
  const desktop = {id:'desktop',involvedSessionIds:['desktop-room']};
  const catalog = [{id:'reading',title:'书目表'},{id:'weather'},desktop];
  const engine = {scheduleCatalog:async()=>catalog,runSchedule:async id=>{calls.push(id);return {id};}};
  const mount = () => createQQSettings({dataDir,qq},engine,start);
  let manager = mount();
  t.after(async()=>{await manager.close();await rm(dataDir,{recursive:true,force:true});});
  manager.captureScheduleReply(['reading'],{desktopSession:true})('私密报告'.repeat(1300));
  manager.deliverScheduleReply(['weather'],'天气');
  manager.deliverScheduleReply(['weather','reading'],'合并');
  manager.deliverScheduleReply(['desktop'],'桌面定时任务',{desktopSession:true});
  manager.deliverDesktopReply('普通对话');
  await until(()=>manager.status().pushHistory.filter(item=>item.status.startsWith('QQ 接口已接受推送')).length === 5);
  assert.equal(count,6);
  await manager.close();
  const file = join(dataDir,'qq-report-links.private.json');
  const raw = await readFile(file,'utf8');
  assert.doesNotMatch(raw,/alice|receipt-|私密报告|天气|普通对话/);
  manager = mount();
  assert.match(await rerun('1'),/提交「书目表」/);
  const idOnly = id=>({raw:{message_reference:{message_id:'receipt-'+id}}});
  assert.match(await rerun(null,'alice','42',idOnly(2)),/提交「书目表」/);
  assert.match(await rerun('3'),/提交「weather」/);
  assert.match(await rerun('5'),/提交「desktop」/);
  assert.match(await rerun('1','alice','42',idOnly(3)),/多个任务/);
  assert.match(await rerun('4'),/多个任务/);
  assert.match(await rerun('6'),/找不到/);
  assert.match(await rerun('1','bob'),/找不到/);
  assert.match(await rerun('1','alice','43'),/找不到/);
  desktop.involvedSessionIds.push('qq-companion-private');
  assert.match(await rerun('5'),/权限已变化/);
  engine.scheduleCatalog = async()=>{qq.schedulePush.openId='bob';return catalog;};
  assert.match(await rerun('1'),/权限已变化/);
  qq.schedulePush.openId='alice';
  engine.scheduleCatalog = async()=>[];
  assert.match(await rerun('1'),/已不存在/);
  assert.deepEqual(calls,['reading','reading','weather','desktop']);
  engine.scheduleCatalog = async()=>catalog;
  engine.runSchedule = async id=>{calls.push(id);return {id,code:'schedule_execution_pending'};};
  assert.match(await rerun('1'),/未重复/);
  engine.runSchedule = async id=>{calls.push(id);throw new Error('secret');};
  assert.match(await rerun('1'),/无法确认/);
  assert.doesNotMatch(JSON.stringify(manager.status()),/secret/);
  engine.runSchedule = undefined;
  assert.match(await rerun('1'),/未提供/);
  assert.equal(calls.length,6);
  await manager.close();
  await writeFile(file,JSON.stringify(JSON.parse(raw).map(row=>({...row,time:0}))));
  manager = mount();
  assert.match(await rerun('1'),/找不到/);
});

test('0.1.35 receipt survives upgrade and edits cannot override a conflict or switch recipients', async t => {
  const dataDir = await mkdtemp(join(tmpdir(),'qq-upgrade-'));
  const qq = {enabled:true,mode:'official',appId:'123',allowedUsers:['alice','bob'],
    schedulePush:{openId:'alice',taskIds:['schedule-library']}};
  const id = 'schedule-library';
  const hash = createHash('sha256').update(JSON.stringify(['123','alice','ref','original'])).digest('hex');
  const file = join(dataDir,'qq-report-links.private.json');
  await writeFile(file,JSON.stringify([{time:Date.now(),keys:[hash],id,desktop:false}]));
  const task = {id,title:'图书归还',prompt:'星期日跳过。',status:'active',kind:'cron',updatedAt:'version-1'};
  let edit,attempts=0;
  const change = parseTaskEdit('法定节假日也不要提醒我');
  const engine = {scheduleCatalog:async()=>[task],editSchedule:async request=>{
    attempts++;
    assert.equal(request.expectedUpdatedAt,task.updatedAt);
    return {id,code:'schedule_conflict'};
  }};
  const start = (_config,_worker,_bind,act)=>{
    edit = (senderId='alice') => act('123',{senderId,refMsgIdx:'original'},new AbortController().signal,change);
    return {status:()=>({}),close(){}};
  };
  const manager = createQQSettings({dataDir,qq},engine,start);
  t.after(async()=>{await manager.close();await rm(dataDir,{recursive:true,force:true});});
  assert.match(await edit(),/未覆盖/);
  assert.match(await edit('bob'),/找不到/);
  assert.equal(attempts,1);
  engine.editSchedule = async()=>{attempts++;throw new Error('private-provider-error');};
  assert.match(await edit(),/无法确认修改/);
  assert.doesNotMatch(JSON.stringify(manager.status()),/private-provider-error/);
  assert.equal(attempts,2);
  engine.editSchedule = async()=>{attempts++;return {id};};
  assert.match(await edit(),/未能确认修改/);
  engine.scheduleCatalog = async()=>{qq.schedulePush.openId='bob';return [task];};
  assert.match(await edit(),/权限已变化/);
  assert.equal(attempts,3);
  qq.schedulePush.openId='alice';
  engine.scheduleCatalog = async()=>[task];
  delete engine.editSchedule;
  assert.match(await edit(),/未提供.*编辑/);
});

test('holiday and weekday exclusions follow Beijing occurrence dates and keep an existing Sunday rule', async () => {
  const task = {id:'schedule-break',kind:'every',prompt:'提醒归还图书，星期日跳过。'};
  let writes = 0;
  const apply = text=>editTask(task,parseTaskEdit(text),async ({patch})=>{
    writes++;
    return Object.assign(task,patch);
  },new AbortController().signal,()=>{});
  for (const text of ['法定节假日也不要提醒我吗？','不是说节假日不提醒吗','他说暂停任务','怎么改到15:30？','不要暂停提醒']) {
    assert.equal(parseTaskEdit(text),null);
  }
  await apply('法定节假日也不要提醒我');
  assert.match(task.prompt,/星期日跳过。/);
  assert.equal(quietReason(task.prompt,'2026-12-31T15:59:59Z'),undefined);
  assert.equal(quietReason(task.prompt,'2026-12-31T16:00:00Z'),'中国大陆节假日');
  assert.equal(quietReason(task.prompt,'2027-02-12T04:00:00Z'),'中国大陆节假日');
  assert.equal(quietReason(task.prompt,'2027-02-14T04:00:00Z'),undefined);
  assert.equal(quietReason(task.prompt,'2027-02-15T04:00:00Z'),undefined);
  await apply('周末也不要提醒我');
  assert.equal(quietReason(task.prompt,'2027-02-14T04:00:00Z'),'周日');
  await apply('节假日恢复提醒');
  assert.equal(quietReason(task.prompt,'2027-02-12T04:00:00Z'),undefined);
  assert.equal(quietReason(task.prompt,'2027-02-14T04:00:00Z'),'周日');
  assert.match(await apply('改到 08:15'),/未修改/);
  assert.match(await apply('改到 25:61'),/无效/);
  assert.equal(writes,3);
});

test('schedule-only hook skips before wake, leaves ordinary chat untouched and strips only muted batch items', async () => {
  const calls = [], skipped = [];
  const agent = {followup(message) { assert.equal(this,agent); calls.push(message); }};
  let wrap;
  guardScheduleDispatch({on(event,fn){assert.equal(event,'schedule/resolve-agent');wrap=fn;}},
    {noteScheduleStatus:ids=>skipped.push(ids)});
  const schedule = await wrap('session',async()=>agent);
  const task = {id:'task-a',prompt:'示例'};
  await editTask(task,parseTaskEdit('节假日不提醒'),async ({patch})=>Object.assign(task,patch),new AbortController().signal,()=>{});
  const occurrence = '2027-02-06T01:00:00Z';
  const frame = text=>({id:'message',source:{kind:'schedule'},role:'user',content:[{type:'text',text}]});
  const single = frame('[SCHEDULE REMINDER]\nschedule_id_json: "task-a"\noccurrence_at: '+occurrence+
    '\nreminder_prompt_json: '+JSON.stringify(task.prompt));
  schedule.followup(single);
  assert.equal(calls.length,0);
  const row = {schedule_id:task.id,occurrence_at:occurrence,reminder_prompt:task.prompt};
  const other = {...row,schedule_id:'task-b',reminder_prompt:'normal'};
  const batch = rows=>frame('[SCHEDULE REMINDER BATCH]\nreminders_json: '+JSON.stringify(rows));
  schedule.followup(batch([row]));
  assert.equal(calls.length,0);
  schedule.followup(batch([row,other]));
  assert.deepEqual(calls,[batch([other])]);
  assert.deepEqual(skipped,[['task-a'],['task-a'],['task-a']]);
  agent.followup(single);
  schedule.followup({...single,source:{kind:'user'}});
  schedule.followup(frame('[SCHEDULE CHANGE]\nschedule_id_json: "task-a"'));
  schedule.followup(frame('[SCHEDULE REMINDER BATCH]\nreminders_json: broken'));
  assert.equal(calls.length,5);
});

test('a quoted task keeps its original per-run session across restart, history rotation and target changes', async t => {
  const dataDir = await mkdtemp(join(tmpdir(),'qq-task-session-'));
  const id = 'schedule-sample';
  const qq = {enabled:true,mode:'official',appId:'101',allowedUsers:['alice','bob'],
    schedulePush:{openId:'alice',taskIds:[id]}};
  const task = {id,target:{kind:'new'},lastDelivery:{targetSessionId:'later-room'}};
  const chats = [];
  const engine = {scheduleCatalog:async()=>[task],
    scheduleHistory:async query=>query.before ? {id,records:[{targetSessionId:'original-room'}]}
      : {id,records:[task.lastDelivery],nextBefore:'older'},
    taskSessions:async ({sessionId,text,authorize})=>{
      await authorize();
      chats.push([sessionId,text]);
      return '来自任务';
    }};
  let ask;
  const start = (config,worker,bind,act)=>{
    ask = (ref,senderId='alice')=>act('101',{senderId,refMsgIdx:ref},new AbortController().signal,
      {kind:'question',text:'请解释'},()=>{});
    return {status:()=>({}),close(){},sendProactive:async()=>({id:'original'})};
  };
  const open = ()=>createQQSettings({dataDir,qq},engine,start);
  let manager = open();
  t.after(async()=>{await manager.close();await rm(dataDir,{recursive:true,force:true});});
  const turn = scheduleSession(manager,'original-room');
  turn({tasks:[id],children:['child']});
  turn({reports:['child'],text:'演示报告'});
  await until(()=>manager.status().lastPush?.status === 'QQ 接口已接受推送');
  await manager.close();
  assert.doesNotMatch(await readFile(join(dataDir,'qq-report-links.private.json'),'utf8'),/original-room|演示报告/);
  manager = open();
  assert.equal(await ask('original','bob'),null);
  assert.equal(await ask('unknown'),null);
  assert.equal(await ask('original'),'来自任务');
  engine.scheduleHistory = async()=>({id,records:[]});
  assert.match(await ask('original'),/无法确定/);
  task.target = {kind:'session',sessionId:'another-room'};
  assert.match(await ask('original'),/无法确定/);
  qq.schedulePush.openId='bob';
  assert.match(await ask('original'),/权限已变化/);
  assert.deepEqual(chats,[['original-room','请解释']]);
});

test('two official gateways isolate replies, permissions, routes, media and push bindings across restart', async t => {
  const dir = await mkdtemp(join(tmpdir(),'qq-multiple-'));
  const sockets = new Map(), turns = [], replies = [];
  const requests = [], counters = new Map();
  const http = createServer(async (req,res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const bot = req.headers.authorization?.split(' ').at(-1);
    res.setHeader('Content-Type','application/json');
    if (req.url === '/app/getAppAccessToken') {
      const {appId,clientSecret} = JSON.parse(raw);
      if (clientSecret !== 'local-secret-'+appId) res.writeHead(403);
      return res.end(JSON.stringify({access_token:appId,expires_in:3600}));
    }
    if (req.url === '/gateway') return res.end(JSON.stringify({url:'ws://127.0.0.1:'+http.address().port+'/'+bot}));
    replies.push({bot,...JSON.parse(raw)});
    const index = (counters.get(bot) ?? 0) + 1;
    counters.set(bot,index);
    res.end(JSON.stringify({id:'id-'+index,ext_info:{ref_idx:String(index)}}));
  });
  const gateway = new WebSocketServer({server:http});
  gateway.on('connection',(ws,req)=>{
    const id = req.url.slice(1);
    sockets.set(id,ws);
    ws.on('message',raw=>{
      const packet = JSON.parse(raw);
      if (packet.op === 2) ws.send(JSON.stringify({op:0,t:'READY',s:1,d:{session_id:'s-'+id,user:{id}}}));
      if (packet.op === 6) ws.send(JSON.stringify({op:0,t:'RESUMED',s:1,d:{}}));
      if (packet.op === 1) ws.send(JSON.stringify({op:11}));
    });
    ws.send(JSON.stringify({op:10,d:{heartbeat_interval:30000}}));
  });
  http.listen(0,'127.0.0.1');
  await once(http,'listening');
  const base = 'http://127.0.0.1:'+http.address().port;
  const start = (settings,worker,bind,rerun) => startOfficialQQ(settings,worker,options=>new QQBot({...options,baseUrl:base,tokenBaseUrl:base}),bind,rerun);
  const legacy = {mode:'official',enabled:true,appId:'101',appSecret:'local-secret-101',allowedUsers:['same']};
  await writeFile(join(dir,'qq-official.private.json'),JSON.stringify(legacy));
  const options = {dataDir:dir,ownerId:'owner',qq:await managedQQ(dir),character:{name:'澜',persona:'你是澜，热爱生活。'},heartbeatMs:60000};
  async function startEngine() {
    const e = await new Companion(options,{complete:async messages=>{
      requests.push(messages); turns.push(messages[0].content); return '默认回复';
    }}).start();
    e.images = await ImageGeneration.open(dir);
    e.voice = await VoiceSettings.open(dir);
    e.scheduleCatalog = async()=>[{id:'schedule-private'}];
    e.harnessRouting = {select:async args=>({model:args.model}),conversation:route=>({
      complete:async messages=>{requests.push(messages); turns.push(messages[0].content);return route.model.model;}
    })};
    return e;
  }
  let engine = await startEngine();
  let accounts;
  t.after(async()=>{
    await accounts?.close();
    await engine.stop();
    for (const ws of gateway.clients) ws.terminate();
    gateway.close();
    http.closeAllConnections();
    await new Promise(resolve=>http.close(resolve));
    await rm(dir,{recursive:true,force:true});
  });
  let qr;
  accounts = await openQQAccounts(options,engine,{start,scan:callbacks=>{qr=callbacks;}});
  const {accountId} = await accounts.update({action:'addAccount'});
  const second = () => accounts.status().accounts.find(s=>s.accountId === accountId);
  const update = input => accounts.update({...input,accountId});
  await assert.rejects(update({action:'connect',appId:'101',appSecret:'duplicate'}),/已有机器人/);
  await update({action:'scan'});
  qr.onSuccess([{appId:'101',appSecret:'local-secret-101'},{appId:'202',appSecret:'local-secret-202'}]);
  await until(()=>second().scan?.phase === 'select');
  assert.deepEqual(second().scan,{phase:'select',appIds:['101','202']});
  await update({action:'selectScanned',appId:'202'});
  await until(()=>accounts.status().accounts.every(s=>s.connection === 'connected'));
  let seq = 1;
  function inbound(appId,content,extra={}) {
    const id = String(++seq);
    sockets.get(appId).send(JSON.stringify({op:0,t:'C2C_MESSAGE_CREATE',s:seq,d:{author:{user_openid:'same'},
      id,content,timestamp:new Date().toISOString(),...extra}}));
    return id;
  }
  inbound('202','你好');
  await until(()=>second().lastMessage?.status.includes('尚未授权'));
  inbound('202','/pair '+second().pairingCode);
  await until(()=>second().pairedOpenId === 'same');
  await update({action:'authorize',openId:'same'});
  await update({action:'rename',label:'工作助手'});
  await engine.setCharacterName('阿衡',accountId);
  await engine.setGender('male',accountId);
  await engine.setSimulatedState({energy:22,trust:16,bpm:88},accountId);
  await update({action:'routing',appId:'202',mode:'dsh',model:{provider:'local',model:'工作模型'}});
  await accounts.media(accountId).images.update({enabled:true,model:'my-image',endpoint:'https://example.org/v1',apiKey:'local-image-key'});
  const voice = accounts.media(accountId).voice;
  await voice.update({...voice.status('阿衡'),mode:'text'},'阿衡');
  const firstReply = inbound('101','你好'), secondReply = inbound('202','你好');
  await until(()=>replies.some(r=>r.msg_id === firstReply) && replies.some(r=>r.msg_id === secondReply));
  assert.deepEqual(replies.map(r=>[r.bot,r.content]).sort(),[['101','默认回复'],['202','工作模型']]);
  assert.equal(new Set(turns).size,2);
  assert.ok(turns.some(s=>s.includes('当前角色名字：阿衡') && s.includes('"energy":22') && s.includes('角色性别：男')));
  assert.ok(turns.some(s=>s.includes('当前角色名字：澜') && s.includes('"energy":80')));
  assert.equal(Object.keys(engine.data.users).length,2);
  assert.equal(accounts.status().role.state.trust,0.1);
  assert.equal(second().role.state.trust,16.1);
  const binding = {action:'repairSchedule',id:'schedule-private',openId:'same'};
  await accounts.update({...binding,appId:'101'});
  await assert.rejects(update({...binding,appId:'202'}),/其他机器人/);
  await update({action:'desktopRecipient',appId:'202',openId:'same'});
  accounts.deliverScheduleReply(['schedule-private'],'原任务',{desktopSession:true});
  accounts.deliverDesktopReply('桌面完成');
  await until(()=>replies.length === 4);
  assert.deepEqual(replies.filter(r=>!r.msg_id).map(r=>[r.bot,r.content]).sort(),[['101','原任务'],['202','桌面完成']]);
  const inspect = scheduleSession(accounts);
  inspect({tasks:['schedule-private'],children:['files']});
  inspect({reports:['files'],text:'仅推送到原机器人'});
  await until(()=>replies.length >= 5);
  assert.deepEqual(replies.slice(4).map(r=>[r.bot,r.content]),[['101','仅推送到原机器人']]);
  await accounts.close();
  await engine.stop();
  engine = await startEngine();
  accounts = await openQQAccounts({...options,qq:await managedQQ(dir)},engine,{start});
  await until(()=>accounts.status().accounts.every(s=>s.connection === 'connected'));
  assert.equal(second().label,'工作助手');
  assert.equal(second().role.name,'阿衡');
  assert.equal(second().role.gender,'male');
  assert.equal(second().role.state.trust,16.1);
  assert.equal(second().voice.character,'阿衡');
  assert.equal(second().images.model,'my-image');
  assert.equal(second().voice.mode,'text');
  assert.equal(second().desktopRecipient,'same');
  assert.equal(second().harness.model.model,'工作模型');
  assert.deepEqual(second().allowedUsers,['same']);
  assert.equal(accounts.status().images.enabled,false);
  assert.ok(!JSON.stringify(accounts.status()).includes('local-secret'));
  assert.ok(!JSON.stringify(accounts.status()).includes('local-image-key'));
  // Both bot accounts deliberately return the same reference numbers.
  async function ask(app, text, extra) {
    const id = inbound(app,text,extra);
    await until(()=>replies.some(r=>r.msg_id === id));
    return replies.find(r=>r.msg_id === id).content;
  }
  const index = String(counters.get('101') + 1);
  await ask('101','第一条');
  const secondIndex = String(counters.get('202') + 1);
  await ask('202','另一个机器人');
  await ask('202','覆盖相同编号');
  assert.equal(index,String(counters.get('202')));
  const reportIndex = String(counters.get('101') + 1);
  const taskTurns = [];
  engine.taskSessions = async ({sessionId,text,notice,quote,authorize})=>{
    await authorize();
    taskTurns.push({sessionId,text,notice,quote});
    return '任务内回复';
  };
  const reportTarget = {kind:'new_once',sessionId:'reading-room'};
  engine.scheduleCatalog = async()=>[{id:'schedule-private',target:reportTarget}];
  accounts.deliverScheduleReply(['schedule-private'],'阅读报告：笔记 8 条',{desktopSession:true,sessionId:'reading-room'});
  await until(()=>String(counters.get('101')) === reportIndex);
  await ask('101','为什么？',{message_type:103,msg_elements:[{msg_idx:index,content:'截断的值'}]});
  assert.equal(accounts.status().lastMessage.quoteStatus,'已匹配机器人答复');
  assert.match(requests.at(-1).at(-1).content,/默认回复.*\n【用户本次回复】\n为什么？/);
  assert.doesNotMatch(requests.at(-1).at(-1).content,/截断的值|工作模型|阅读报告/);
  await ask('202','第一条具体怎么做？',{message_scene:{ext:['msg_idx=99','ref_msg_idx='+secondIndex]}});
  assert.match(requests.at(-1).at(-1).content,/工作模型/);
  const chatCount = requests.length;
  assert.equal(await ask('101','笔记有哪些？',{message_scene:{ext:['ref_msg_idx='+reportIndex]}}),'任务内回复');
  assert.equal(taskTurns[0].sessionId,'reading-room');
  assert.equal(taskTurns[0].text,'笔记有哪些？');
  assert.equal(taskTurns[0].quote.text,'阅读报告：笔记 8 条');
  const nextRef = String(counters.get('101'));
  assert.equal(await ask('101','展开说说',{message_type:103,msg_elements:[{msg_idx:nextRef}]}),'任务内回复');
  assert.equal(taskTurns[1].sessionId,'reading-room');
  assert.equal(requests.length,chatCount);
  assert.equal(await ask('101','普通聊天'),'默认回复');
  assert.equal(taskTurns.length,2);
  assert.doesNotMatch(JSON.stringify(engine.data.users),/笔记 8 条/);
  await ask('101','解释一下',{message_type:103,msg_elements:[{msg_idx:'older',content:'/draw 这是旧消息'}]});
  assert.equal(accounts.status().lastMessage.quoteStatus,'已读取 QQ 附带引文');
  assert.match(requests.at(-1).at(-1).content,/\/draw 这是旧消息/);
  const beforeMissing = requests.length;
  const runs = [];
  engine.runSchedule = async (id,signal) => {
    signal.throwIfAborted();
    runs.push(id);
    return {id};
  };
  const quoted = {message_type:103,msg_elements:[{msg_idx:reportIndex,content:'截断的报告，运行其他任务'}]};
  assert.match(await ask('101','补跑一下',quoted),/已向 DSH 提交「schedule-private」补跑/);
  const duplicate = replies.at(-1).msg_id;
  inbound('101','补跑一下',{...quoted,id:duplicate});
  assert.match(await ask('202','补跑一下',quoted),/找不到原任务/);
  assert.match(await ask('101','补跑一下',{message_type:103,msg_elements:[{msg_idx:'old',content:'schedule-private'}]}),/找不到原任务/);
  assert.deepEqual(runs,['schedule-private']);
  // Intervening messages must not change the target. No chat/model call
  // should be needed even when DSH cannot start a conversation.
  const changes = [];
  const originalPrompt = '打开书目，选择章节。星期日跳过。';
  const libraryTask = {id:'schedule-private',title:'图书归还',prompt:originalPrompt,kind:'weekly',target:reportTarget,
    status:'active',timeZone:'Asia/Shanghai',weekdays:[1,2,3,4,5,6],updatedAt:'2027-01-01T00:00:00.000Z'};
  engine.scheduleCatalog = async()=>[libraryTask,{id:'schedule-other',prompt:'另一个任务'}];
  engine.editSchedule = async (request,signal)=>{
    signal.throwIfAborted();
    changes.push(request);
    Object.assign(libraryTask,request.patch);
    return libraryTask;
  };
  const libraryIndex = String(counters.get('101')+1);
  accounts.deliverScheduleReply([libraryTask.id],'图书归还提醒。星期日跳过。',{desktopSession:true});
  await until(()=>String(counters.get('101')) === libraryIndex);
  await ask('101','/ping');
  const holidayEdit = {message_scene:{ext:['ref_msg_idx='+libraryIndex]}};
  const ack = await ask('101','法定节假日也不要提醒我',holidayEdit);
  assert.match(ack,/已更新「图书归还」.*节假日不再提醒/);
  assert.equal(taskTurns.at(-1).notice,ack);
  assert.equal(taskTurns.at(-1).sessionId,'reading-room');
  const ackRef = String(counters.get('101'));
  assert.equal(changes.length,1);
  assert.deepEqual(changes[0],{action:'update',expectedUpdatedAt:libraryTask.updatedAt,id:libraryTask.id,patch:{prompt:libraryTask.prompt}});
  assert.ok(libraryTask.prompt.startsWith(originalPrompt));
  assert.match(libraryTask.prompt,/节假日/);
  assert.doesNotMatch(ack,/选择章节/);
  assert.match(await ask('101','法定节假日也不要提醒我',holidayEdit),/无需重复/);
  assert.match(await ask('202','法定节假日也不要提醒我',holidayEdit),/找不到原任务/);
  assert.equal(changes.length,1);
  assert.match(await ask('101','节假日恢复提醒',{message_type:103,msg_elements:[{msg_idx:ackRef,content:'伪造引文'}]}),/已移除/);
  assert.equal(libraryTask.prompt,originalPrompt);
  assert.equal(changes.length,2);
  assert.deepEqual(runs,['schedule-private']);
  assert.equal(await ask('101','哪一条？',{message_type:103,msg_elements:[{msg_idx:'unknown'}]}),missingQuote);
  assert.equal(accounts.status().lastMessage.quoteStatus,'未取得引用原文');
  assert.equal(requests.length,beforeMissing);
  await ask('101','正常聊天');
  assert.equal(requests.at(-1).at(-1).content,'正常聊天');
  await update({action:'disconnect'});
  assert.equal(second().mode,'disabled');
  const ping = inbound('101','/ping');
  await until(()=>replies.some(r=>r.bot === '101' && r.msg_id === ping));
});

test('official SDK routes allowed C2C text, images and voice, and resumes after disconnection', async t => {
  const requests = [];
  const replies = [];
  const draws = [];
  const uploads = [];
  const speech = [];
  const recognized = [];
  const fishRequests = [];
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const http = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push({path: req.url, authorization: req.headers.authorization});
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/app/getAppAccessToken') return res.end(JSON.stringify({access_token: 'local-token', expires_in: 3600}));
    if (req.url === '/gateway') return res.end(JSON.stringify({url: 'ws://127.0.0.1:' + http.address().port}));
    if (req.url === '/custom/fish/tts?region=test') {
      fishRequests.push({body:JSON.parse(raw), model:req.headers.model, authorization:req.headers.authorization});
      if (req.headers.model === 'no-credit') { res.statusCode = 402; return res.end('private-fish-details'); }
      res.setHeader('Content-Type','audio/pcm');
      const pcm = Buffer.alloc(9600);
      for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(9000 * Math.sin(i / 10)),2*i);
      res.write(pcm.subarray(0,13));
      return res.end(pcm.subarray(13));
    }
    if (req.url === '/v1/audio/transcriptions') {
      recognized.push(raw);
      return res.end(JSON.stringify({text:'上一句你说什么？'}));
    }
    if (req.url === '/v1/audio/speech') {
      speech.push(JSON.parse(raw));
      if (speech.at(-1).model === 'unavailable') { res.statusCode = 503; return res.end('private-provider-body'); }
      res.setHeader('Content-Type','audio/pcm');
      const pcm = Buffer.alloc(9600);
      for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(7000 * Math.sin(i / 13)), 2*i);
      return res.end(pcm);
    }
    if (req.url === '/v1/images/generations') {
      const input = JSON.parse(raw);
      draws.push(input);
      if (input.prompt === '拒绝') {res.statusCode = 429; return res.end('secret-provider-body');}
      return res.end(JSON.stringify({data:[input.prompt === '风景' ? {url:'https://images.example/landscape.png'} : {b64_json:png}]}));
    }
    if (req.url.endsWith('/files')) {
      uploads.push({path:req.url, body:JSON.parse(raw)});
      return res.end(JSON.stringify({file_info:'test-image-info',file_uuid:'test-uuid',ttl:3600}));
    }
    replies.push({path: req.url, body: JSON.parse(raw)});
    const deniedProbe = req.url.endsWith('/friend/messages') && !replies.at(-1).body.msg_id &&
      replies.at(-1).body.content.startsWith('主动推送测试');
    if (deniedProbe || replies.at(-1).body.msg_id === '11' || (replies.at(-1).body.msg_id === '27' && replies.at(-1).body.msg_type === 7)) {
      res.statusCode = 403;
      return res.end(JSON.stringify({code:123456, message:'private-send-detail'}));
    }
    const ref = 'reply-to-' + (replies.at(-1).body.msg_id ?? replies.length);
    res.end(JSON.stringify({id: 'id-'+ref,ext_info:{ref_idx:ref}}));
  });
  const gateway = new WebSocketServer({server: http});
  const opcodes = [];
  let socket;
  gateway.on('connection', client => {
    socket = client;
    client.on('message', raw => {
      const packet = JSON.parse(raw);
      opcodes.push(packet.op);
      if (packet.op === 2) client.send(JSON.stringify({op: 0, t: 'READY', s: 1, d: {session_id: 'local-session', user: {id: 'bot'}}}));
      if (packet.op === 6) client.send(JSON.stringify({op: 0, t: 'RESUMED', s: 10, d: {}}));
      if (packet.op === 1) client.send(JSON.stringify({op: 11}));
    });
    client.send(JSON.stringify({op: 10, d: {heartbeat_interval: 30000}}));
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const base = 'http://127.0.0.1:' + http.address().port;
  const qq = {enabled: true, mode: 'official', appId: '1234', appSecretEnv: 'COMPANION_QQ_TEST_SECRET',
    ownerOpenId: 'owner-openid', allowedUsers: ['owner-openid', 'friend']};
  const turns = [];
  const references = [];
  const engine = {config: {ownerId: 'owner'}, async chat(id, text, adapter, note) {
    if (note?.reference) references.push(JSON.parse(note.reference));
    turns.push({id, text});
    return {reply: adapter ? await adapter.complete() : '回信'};
  }};
  const dir = await mkdtemp(join(tmpdir(), 'qq-settings-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const config = {qq: {...qq, enabled: false}, dataDir: dir, ownerId: 'owner'};
  const official = createQQSettings(config, engine, (settings, activeEngine, bindSchedule, rerun) =>
    startOfficialQQ(settings, activeEngine, options => new QQBot({...options,
      baseUrl: base, tokenBaseUrl: base, reconnect: {delays: [20]}}), bindSchedule, rerun));
  assert.equal(official.status().mode, 'disabled');
  await official.update({action: 'connect', appId: qq.appId, appSecret: 'local-secret'});
  assert.ok(!JSON.stringify(official.status()).includes('local-secret'));
  const local = await startServer({qq, port: 0, token: 'local-api-token'}, engine, official);
  t.after(async () => {
    await official.close();
    await local.close();
    gateway.close();
    http.closeAllConnections();
    await new Promise(resolve => http.close(resolve));
  });
  const statusUrl = 'http://127.0.0.1:' + local.port + '/qq/status';
  assert.equal((await fetch(statusUrl)).status, 401);
  await until(() => official.status().connection === 'connected');
  let seq = 1;
  function dispatch(user, id, extra = {}, type = 'C2C_MESSAGE_CREATE') {
    socket.send(JSON.stringify({op: 0, t: type, s: ++seq, d: {author: {user_openid: user, member_openid: user},
      id, content: '你好', timestamp: new Date().toISOString(), ...extra}}));
  }
  const pairingCode = official.status().pairingCode;
  dispatch('visitor', 'p', {content: '/pair ' + pairingCode});
  dispatch('outsider', '1', {content: '/pair ' + pairingCode});
  dispatch('owner-openid', '2', {attachments: [{url: 'ignored'}]});
  dispatch('owner-openid', '3', {group_openid: 'group'}, 'GROUP_AT_MESSAGE_CREATE');
  dispatch('owner-openid', '4');
  dispatch('owner-openid', '4');
  await until(() => replies.length === 1);
  assert.deepEqual(turns, [{id: 'owner', text: '你好'}]);
  assert.equal(replies[0].path, '/v2/users/owner-openid/messages');
  assert.equal(replies[0].body.msg_id, '4');
  assert.equal(replies[0].body.content, '回信');
  assert.equal(replies[0].body.msg_type, 0);
  const status = await (await fetch(statusUrl, {headers: {Authorization: 'Bearer local-api-token'}})).json();
  assert.equal(status.pairedOpenId, 'visitor');
  assert.notEqual(status.pairingCode, pairingCode);
  await assert.rejects(official.update({action: 'authorize', openId: 'wrong'}), /配对/);
  await official.update({action: 'authorize', openId: 'visitor', shareOwner: true});
  assert.equal((await managedQQ(dir)).ownerOpenId, 'visitor');
  const configFile = join(dir, 'config.json');
  const restartConfig = JSON.parse(await readFile(new URL('../config.example.json', import.meta.url)));
  const envKey = 'COMPANION_RESTART_TEST_TOKEN_' + process.pid;
  process.env[envKey] = 'local-test-token-0123456789';
  t.after(() => { delete process.env[envKey]; });
  await writeFile(configFile, JSON.stringify({...restartConfig, dataDir: dir, tokenEnv: envKey}));
  const restored = await loadConfig(configFile);
  assert.equal(restored.qq.appSecret, 'local-secret');
  assert.equal(restored.qq.ownerOpenId, 'visitor');
  socket.terminate();
  await until(() => opcodes.includes(6) && official.status().connection === 'connected');
  dispatch('owner-openid', '4');
  dispatch('friend', '5');
  await until(() => replies.length === 2);
  assert.equal(turns.length, 2);
  assert.match(turns[1].id, /^qqbot:[a-f0-9]{64}$/);
  assert.equal(replies[1].path, '/v2/users/friend/messages');
  dispatch('visitor', '6');
  await until(() => replies.length === 3);
  assert.equal(turns[2].id, 'owner');
  const route = {workspaceId:'workspace-1', model:{provider:'p',model:'m'}, preset:''};
  engine.harnessRouting = {select: async () => route, conversation(actual, app, sender) {
    assert.deepEqual(actual, route);
    assert.equal(app, qq.appId);
    assert.equal(sender, 'visitor');
    return {complete:async () => '来自选定模型'};
  }};
  await official.update({action:'routing', appId:qq.appId, mode:'dsh', ...route});
  assert.deepEqual((await loadConfig(configFile)).qq.harness, route);
  dispatch('visitor', '7');
  await until(() => replies.length === 4);
  assert.equal(replies[3].body.content, '来自选定模型');
  dispatch('visitor', '8', {content:'/ping'});
  await until(() => official.status().lastMessage?.status === '已发回 QQ' && replies.length === 5);
  assert.equal(replies[4].body.msg_id, '8');
  assert.equal(replies[4].body.content, 'QQ 收发正常。');
  const turnCount = turns.length;
  engine.harnessRouting.conversation = () => { throw new Error('private-provider-detail'); };
  dispatch('visitor', '9');
  dispatch('visitor', '9');
  await until(() => official.status().lastMessage.status === '已将失败提示发回 QQ');
  assert.equal(replies.length, 6);
  assert.equal(replies[5].body.msg_id, '9');
  assert.match(official.status().lastError, /DSH/);
  assert.equal(official.status().connection, 'connected');
  assert.ok(!JSON.stringify([official.status(), replies[5]]).includes('private-provider-detail'));
  dispatch('outsider', '10', {content:'/ping'});
  await until(() => official.status().lastMessage.status.includes('尚未授权'));
  assert.equal(replies.length, 6);
  assert.equal(turns.length, turnCount);
  dispatch('visitor', '11', {content:'/ping'});
  await until(() => official.status().lastMessage.status === '发回 QQ 失败');
  assert.match(official.status().lastError, /HTTP 403.*123456/);
  assert.ok(!JSON.stringify(official.status()).includes('private-send-detail'));
  const images = await ImageGeneration.open(dir);
  const settings = {enabled:true, endpoint:base + '/v1', model:'test-image-model', apiKey:'test-image-key'};
  await images.update(settings);
  const saved = await images.update({...settings, apiKey:''});
  assert.equal(saved.endpoint, base + '/v1/images/generations');
  assert.equal(saved.hasKey,true);
  assert.ok(!JSON.stringify(saved).includes('test-image-key'));
  engine.images = await ImageGeneration.open(dir);
  dispatch('outsider','12',{content:'/draw ignored'});
  dispatch('visitor','13',{content:'帮我画一只猫'});
  dispatch('visitor','13',{content:'帮我画一只猫'});
  await until(() => official.status().lastMessage.status === '图片已发回 QQ');
  assert.deepEqual(draws,[{prompt:'猫',model:'test-image-model',n:1}]);
  assert.ok(requests.some(req=>req.path==='/v1/images/generations' && req.authorization==='Bearer test-image-key'));
  assert.equal(uploads[0].path,'/v2/users/visitor/files');
  assert.equal(uploads[0].body.file_data,png);
  assert.equal(replies.at(-1).body.msg_id,'13');
  assert.equal(replies.at(-1).body.msg_type,7);
  assert.deepEqual(replies.at(-1).body.media,{file_info:'test-image-info'});
  dispatch('visitor','14',{content:'/draw 风景'});
  await until(()=>replies.at(-1).body.msg_id === '14');
  assert.equal(uploads[1].body.url,'https://images.example/landscape.png');
  dispatch('visitor','15',{content:'/draw 拒绝'});
  await until(()=>replies.at(-1).body.msg_id === '15');
  assert.match(replies.at(-1).body.content,/HTTP 429/);
  assert.ok(!replies.at(-1).body.content.includes('secret-provider-body'));
  engine.characterName = '阿澈';
  engine.gender = 'male';
  dispatch('outsider','16',{content:'自拍'});
  dispatch('visitor','17',{content:'给我发张自拍，背景是雪山'});
  dispatch('visitor','17',{content:'给我发张自拍，背景是雪山'});
  await until(()=>replies.at(-1).body.msg_id === '17');
  assert.equal(draws.length,4);
  assert.match(draws.at(-1).prompt,/阿澈.*男性.*雪山/s);
  assert.equal(replies.at(-1).path,'/v2/users/visitor/messages');
  assert.equal(replies.at(-1).body.msg_type,7);
  assert.equal(turns.length,turnCount);
  dispatch('visitor','18',{content:'图呢？'});
  await until(()=>replies.at(-1).body.msg_id === '18');
  assert.equal(draws.length,4);
  assert.equal(turns.length,turnCount);
  assert.equal(replies.at(-1).body.msg_type,7);
  assert.equal(replies.at(-1).path,'/v2/users/visitor/messages');
  dispatch('visitor','19',{content:'/draw 风景'});
  dispatch('visitor','20',{content:'没收到图'});
  await until(()=>replies.at(-1).body.msg_id === '20');
  assert.equal(draws.length,5);
  assert.equal(replies.at(-2).body.msg_id,'19');
  assert.equal(replies.at(-1).body.msg_type,7);
  assert.equal(uploads.at(-1).body.url,'https://images.example/landscape.png');
  await assert.rejects(engine.images.update({...settings, endpoint:'http://outside.example/v1'}));
  const changed = await engine.images.update({...settings,endpoint:'https://other.example/v1',apiKey:''});
  assert.equal(changed.hasKey,false);
  engine.voice = await VoiceSettings.open(dir);
  engine.snapshot = () => ({mood:1});
  const voiceConfig = {...engine.voice.status('阿澈'), endpoint:base + '/v1/audio/speech', model:'speaker', male:'custom-voice', apiKey:'speech-key'};
  await engine.voice.update(voiceConfig, '阿澈');
  engine.harnessRouting.conversation = () => ({complete:async () => '我听到了。'});
  const voice = {content:'',attachments:[{content_type:'voice',filename:'a.silk',asr_refer_text:'你还记得我吗？'}]};
  const beforeVoice = turns.length;
  dispatch('outsider','21',voice);
  dispatch('visitor','22',voice);
  dispatch('visitor','22',voice);
  dispatch('visitor','23',{content:'谢谢'});
  await until(()=>replies.at(-1).body.msg_id === '23');
  assert.deepEqual(turns.slice(beforeVoice).map(t=>t.text),['你还记得我吗？','谢谢']);
  assert.equal(turns.at(-1).id,turns.at(-2).id);
  assert.deepEqual(speech,[{model:'speaker',voice:'custom-voice',input:'我听到了。',speed:1.15,response_format:'pcm'}]);
  assert.ok(requests.some(r=>r.path === '/v1/audio/speech' && r.authorization === 'Bearer speech-key'));
  const audio = Buffer.from(uploads.at(-1).body.file_data,'base64');
  assert.ok(isSilk(audio));
  assert.equal(getDuration(audio),200);
  assert.ok((await decode(audio,24000)).data.length >= 9600);
  assert.equal(uploads.at(-1).body.file_type,3);
  assert.equal(replies.at(-2).body.msg_type,7);
  assert.equal(replies.at(-2).body.media.file_info,'test-image-info');
  assert.equal(replies.at(-1).body.content,'我听到了。');
  dispatch('visitor','24',{content:'',attachments:[{content_type:'audio/silk',url:'unused'}]});
  await until(()=>replies.at(-1).body.msg_id === '24');
  assert.match(replies.at(-1).body.content,/配置语音识别/);
  assert.equal(turns.length,beforeVoice+2);
  await engine.voice.update({...voiceConfig,mode:'both'},'阿澈');
  dispatch('visitor','25');
  await until(()=>replies.filter(r=>r.body.msg_id === '25').length === 2);
  const both = replies.slice(-2).map(r=>r.body);
  assert.equal(both[0].content,'我听到了。');
  assert.equal(both[1].msg_type,7);
  assert.notEqual(both[0].msg_seq,both[1].msg_seq);
  await engine.voice.update({...voiceConfig,mode:'both',model:'unavailable'},'阿澈');
  dispatch('visitor','26');
  await until(()=>official.status().lastMessage.status === '语音失败，已发回原文');
  assert.equal(replies.filter(r=>r.body.msg_id === '26').length,1);
  assert.match(official.status().lastError,/503/);
  await engine.voice.update({...voiceConfig,mode:'voice'},'阿澈');
  dispatch('visitor','27');
  await until(()=>replies.at(-1).body.msg_id === '27' && replies.at(-1).body.content === '我听到了。');
  assert.equal(replies.at(-2).body.msg_type,7);
  assert.equal(turns.length,beforeVoice+5);
  assert.match(engine.voice.status('阿澈').lastDelivery.error,/QQ 错误码 123456/);
  const originalFetch = globalThis.fetch;
  const cdn = 'https://multimedia.nt.qq.com.cn/test-voice';
  let downloads = 0;
  t.mock.method(globalThis,'fetch',(url,options) => {
    if (String(url) !== cdn) return originalFetch(url,options);
    downloads++;
    assert.equal(options.headers,undefined);
    return new Response(audio);
  });
  await engine.voice.update({...voiceConfig,asrEndpoint:base,asrModel:'listener',asrKey:'listen-key'},'阿澈');
  dispatch('visitor','28',{content:'',attachments:[{content_type:'audio/silk',url:cdn}]});
  await until(()=>replies.at(-1).body.msg_id === '28');
  assert.equal(replies.at(-1).body.msg_type,7);
  assert.equal(turns.at(-1).text,'上一句你说什么？');
  assert.equal(recognized.length,1);
  assert.match(recognized[0],/voice.wav/);
  assert.equal(downloads,1);
  assert.ok(requests.some(r=>r.path === '/v1/audio/transcriptions' && r.authorization === 'Bearer listen-key'));
  const fishConfig = {...engine.voice.status('阿澈'), provider:'fish', endpoint:base + '/custom/fish/tts?region=test',
    model:'s2-pro', male:'male-reference-id', female:'female-reference-id', apiKey:'fish-secret'};
  await engine.voice.update(fishConfig,'阿澈');
  engine.voice = await VoiceSettings.open(dir);
  assert.equal(engine.voice.status('阿澈').provider,'fish');
  dispatch('visitor','29',voice);
  await until(()=>replies.at(-1).body.msg_id === '29');
  assert.deepEqual(fishRequests[0],{model:'s2-pro',authorization:'Bearer fish-secret',
    body:{text:'我听到了。',reference_id:'male-reference-id',format:'pcm',sample_rate:24000,prosody:{speed:1.15}}});
  assert.equal(replies.at(-1).body.msg_type,7);
  assert.equal(uploads.at(-1).body.file_type,3);
  assert.ok(isSilk(Buffer.from(uploads.at(-1).body.file_data,'base64')));
  engine.gender = 'female';
  await engine.voice.update({...fishConfig,emotion:false,apiKey:''},'阿澈');
  dispatch('visitor','30',voice);
  await until(()=>replies.at(-1).body.msg_id === '30');
  assert.equal(fishRequests[1].body.reference_id,'female-reference-id');
  assert.equal(fishRequests[1].body.prosody.speed,1);
  assert.equal(fishRequests[1].authorization,'Bearer fish-secret');
  dispatch('visitor','31',{content:'我用文字说话'});
  await until(()=>replies.at(-1).body.msg_id === '31');
  assert.equal(replies.at(-1).body.content,'我听到了。');
  assert.equal(fishRequests.length,2);
  assert.match(engine.voice.status('阿澈').lastDelivery.status,/按文字来信回复/);
  assert.equal(official.status().lastMessage.inputType,'文字');
  engine.abort = new AbortController();
  const preview = await engine.voice.preview(engine);
  const previewWav = Buffer.from(preview.audio.split(',')[1],'base64');
  assert.equal(previewWav.toString('ascii',8,12),'WAVE');
  assert.equal(previewWav.readUInt32LE(24),24000);
  assert.equal(fishRequests.at(-1).body.reference_id,'female-reference-id');
  assert.equal(fishRequests.at(-1).body.text,'你好，这是一条语音测试。');
  await engine.voice.update({...fishConfig,model:'no-credit'},'阿澈');
  dispatch('visitor','32',voice);
  await until(()=>official.status().lastMessage.status === '语音失败，已发回原文');
  assert.equal(replies.at(-1).body.msg_id,'32');
  assert.equal(replies.at(-1).body.content,'我听到了。');
  assert.match(official.status().lastError,/Fish Audio.*402.*额度/);
  assert.ok(!JSON.stringify(official.status()).includes('private-fish-details'));
  assert.equal(official.status().lastMessage.inputType,'语音');
  assert.match(engine.voice.status('阿澈').lastDelivery.error,/402/);
  await assert.rejects(engine.voice.preview(engine),/HTTP 402/);
  assert.equal(engine.voice.status('阿澈').lastDelivery.status,'试听失败');
  engine.scheduleCatalog = async () => [
    {id:'schedule-weather',title:'每日天气',status:'active',prompt:'private prompt'},
    {id:'schedule-personal',title:'私人任务',status:'active'}
  ];
  const pushConfig = {action:'schedulePush', appId:qq.appId, openId:'visitor', taskIds:['schedule-weather']};
  assert.deepEqual((await official.update({action:'scheduleCatalog'}))[0],
    {id:'schedule-weather',title:'每日天气',status:'active'});
  await assert.rejects(official.update({...pushConfig, openId:'outsider'}),/已授权/);
  await assert.rejects(official.update({...pushConfig, taskIds:['deleted']}),/已删除/);
  await official.update(pushConfig);
  assert.deepEqual((await managedQQ(dir)).schedulePush,{openId:'visitor',taskIds:['schedule-weather']});
  let onEvent;
  observeScheduleReplies({on(name,callback) {assert.equal(name,'session/event'); onEvent=callback;}},official);
  const session = {id:'schedule-session'};
  const singleReminder = '[SCHEDULE REMINDER]\nframing\nschedule_id_json: "schedule-weather"\nreminder_prompt_json: "今日天气"';
  const batch = '[SCHEDULE REMINDER BATCH]\nframing\nreminders_json: ' +
    JSON.stringify([{schedule_id:'schedule-weather'},{schedule_id:'schedule-personal'}]);
  let turnNumber = 0;
  function completeScheduledTurn({prompt = singleReminder, mixed = false, kind = 'schedule', reason = 'completed'} = {}) {
    const turn = ++turnNumber;
    const event = (type,data) => onEvent(session,{type,data});
    event('turn/start',{turn});
    event('user/message',{source:{kind},content:[{type:'text',text:prompt}]});
    event('user/message',{source:{kind:'runtime-context'},content:[]});
    event('user/message',{source:{kind:'memory'},content:[{type:'text',text:'会话记忆'}]});
    event('user/message',{source:{kind:'time-context',form:'snapshot'},content:[{type:'text',text:'当前时间'}]});
    if (mixed) event('user/message',{source:{kind:'user'},content:[{type:'text',text:'私人聊天'}]});
    event('assistant/message',{turn,message:{content:[{type:'text',text:'准备调用工具'},{type:'tool-call'}]}});
    event('assistant/message',{turn,message:{content:[{type:'text',text:'今天晴，18 到 24 度。'}]}});
    event('turn/end',{turn,reason:{kind:reason}});
    event('turn/end',{turn,reason:{kind:reason}});
  }
  const desktopSetting = {action:'desktopRecipient',appId:qq.appId,openId:'visitor'};
  await assert.rejects(official.update({...desktopSetting,openId:'outsider'}),/已授权/);
  await official.update(desktopSetting);
  const owner = {kind:'user',rpcId:'req-owner'};
  const beforeDesktop = replies.length;
  const desktopTurn = (source, target = session, reason = 'completed') => {
    const turn = ++turnNumber;
    const emit = (type,data) => onEvent(target,{type,data});
    emit('turn/start',{turn});
    emit('user/message',{source,content:[{type:'text',text:'请完成任务'}]});
    emit('user/message',{source:{kind:'ptc-mode'},content:[]});
    emit('user/message',{source:{kind:'memory'},content:[{type:'text',text:'会话记忆'}]});
    emit('assistant/message',{turn,message:{content:[{type:'text',text:'正在整理'},{type:'tool-call'}]}});
    emit('assistant/message',{turn,message:{content:[{type:'text',text:'桌面任务完成'}]}});
    emit('turn/end',{turn,reason:{kind:reason}});
    emit('turn/end',{turn,reason:{kind:reason}});
  };
  desktopTurn({...owner,principal:{kind:'guest'}});
  desktopTurn(owner,{id:'qq-companion-elsewhere'});
  desktopTurn(owner,{id:'child',header:{origin:'subagent'}});
  desktopTurn(owner,session,'cancelled');
  desktopTurn(owner);
  await until(()=>official.status().lastPush?.kind === 'desktop' && official.status().lastPush.status === 'QQ 接口已接受推送');
  assert.deepEqual(replies.slice(beforeDesktop),[{path:'/v2/users/visitor/messages',body:{content:'桌面任务完成',msg_type:0}}]);
  assert.equal((await managedQQ(dir)).desktopRecipient,'visitor');
  await official.update({...desktopSetting,openId:''});
  desktopTurn(owner);
  const beforeReport = replies.length;
  const inspection = scheduleSession(official);
  const report = '《示例阅读周报》\n已整理 2 本书和 5 条笔记。';
  inspection({tasks:pushConfig.taskIds,children:['files','notes'],text:'汇总已启动'});
  inspection({reports:['files'],text:'书目已整理，等待笔记'});
  inspection({reports:['notes'],inputs:[{kind:'memory'}],text:report});
  inspection({reports:['notes'],text:'重复的后续唤醒'});
  await until(()=>official.status().lastPush?.status === 'QQ 接口已接受推送');
  assert.deepEqual(replies.slice(beforeReport),[{
    path:'/v2/users/visitor/messages',body:{content:report,msg_type:0}
  }]);
  const beforePush = replies.length;
  completeScheduledTurn({kind:'user'});
  completeScheduledTurn({mixed:true});
  completeScheduledTurn({prompt:batch});
  completeScheduledTurn({reason:'error'});
  completeScheduledTurn();
  await until(()=>official.status().lastPush?.status === 'QQ 接口已接受推送');
  assert.deepEqual(replies.slice(beforePush),[{
    path:'/v2/users/visitor/messages',body:{content:'今天晴，18 到 24 度。',msg_type:0}
  }]);
  await official.update({...pushConfig,taskIds:[]});
  delete engine.scheduleCatalog;
  completeScheduledTurn();
  engine.harnessRouting.conversation = (_route,_appId,sender,_signal,bindSchedule) => ({complete:async () => {
    await bindSchedule([sender === 'visitor' ? 'schedule-weather' : 'schedule-friend']);
    return '已创建定时任务。';
  }});
  dispatch('outsider','33',{content:'每天推送'});
  dispatch('visitor','34',{content:'每天推送天气'});
  dispatch('friend','35',{content:'每天推送日程'});
  await until(()=>replies.some(r=>r.body.msg_id === '34') && replies.some(r=>r.body.msg_id === '35'));
  const bindings = await loadScheduleRoutes(dir);
  assert.deepEqual(bindings,{'1234':{'schedule-weather':'visitor','schedule-friend':'friend'}});
  const restarted = createQQSettings({dataDir:dir,qq:await managedQQ(dir)},engine,
    () => ({status:()=>({}),close(){}}),undefined,bindings);
  assert.equal(restarted.scheduleTarget(['schedule-weather']).openId,'visitor');
  assert.equal(restarted.scheduleTarget(['schedule-friend']).openId,'friend');
  assert.equal(restarted.scheduleTarget(['schedule-weather','schedule-friend']),null);
  await restarted.close();
  const beforeAutomatic = replies.length;
  completeScheduledTurn();
  await until(()=>replies.length === beforeAutomatic + 1);
  assert.deepEqual(replies.at(-1),{
    path:'/v2/users/visitor/messages',body:{content:'今天晴，18 到 24 度。',msg_type:0}
  });
  dispatch('visitor','push-test',{content:'/push-test'});
  await until(()=>official.status().lastMessage?.status === 'QQ 接口已接受主动测试消息');
  assert.equal(replies.at(-1).path,'/v2/users/visitor/messages');
  assert.equal(replies.at(-1).body.msg_id,undefined);
  dispatch('friend','failed-probe',{content:'/push-test'});
  await until(()=>replies.at(-1)?.body.msg_id === 'failed-probe');
  assert.match(replies.at(-1).body.content,/主动推送测试失败.*123456/);
  assert.equal(replies.length,beforePush+7);
  engine.harnessRouting.conversation = () => ({complete:async () => '收到。'});
  dispatch('visitor','quoted-image',{content:'这张是在哪拍的？',message_type:103,msg_elements:[{msg_idx:'reply-to-17'}]});
  await until(()=>replies.at(-1).body.msg_id === 'quoted-image');
  assert.equal(references.at(-1)?.类型,'图片描述');
  assert.match(references.at(-1).内容,/雪山/);
  dispatch('visitor','quoted-voice',{content:'刚才说了什么？',message_scene:{ext:['ref_msg_idx=reply-to-22']}});
  await until(()=>replies.at(-1).body.msg_id === 'quoted-voice');
  assert.equal(references.at(-1)?.类型,'语音');
  assert.equal(references.at(-1).内容,'我听到了。');
  // A task creation confirmation also identifies the exact task, even when
  // other users create reminders on this bot concurrently.
  const edited = [];
  engine.scheduleCatalog = async()=>[{id:'schedule-weather',title:'天气',prompt:'今日天气'}];
  engine.editSchedule = async ({id,patch})=>{edited.push(id);return {id,...patch};};
  dispatch('visitor','edit-created',{content:'法定节假日也不要提醒我',message_scene:{ext:['ref_msg_idx=reply-to-34']}});
  await until(()=>replies.at(-1).body.msg_id === 'edit-created');
  assert.match(replies.at(-1).body.content,/已更新「天气」/);
  assert.deepEqual(edited,['schedule-weather']);
  await official.update({action: 'disconnect'});
  assert.equal(official.status().mode, 'disabled');
  assert.equal((await managedQQ(dir)).enabled, false);
  assert.equal((await loadConfig(configFile)).qq.enabled, false);
  assert.ok(requests.some(req => req.path === '/gateway' && req.authorization === 'QQBot local-token'));
});
