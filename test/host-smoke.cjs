// Opt-in: set DSH_SDK_ROOT to the isolated npm or Electron SDK (see README).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
async function main() {
  const root = process.env.DSH_SDK_ROOT;
  if (!root) { console.log('Host smoke skipped: DSH_SDK_ROOT not set'); return; }
  const {Context} = require(path.join(root,'cordis'));
  const toolsModule = require(path.join(root,'dsh-tools'));
  const ToolsService = toolsModule.ToolsService ?? toolsModule.ToolRuntime;
  const {Loader} = require(path.join(root,'cordis-plugin-loader'));
  const sessions = require(path.join(root,'dsh-session'));
  const SessionStore = sessions.SessionStore ?? require(path.join(root,'dsh-session-store')).SessionStore;
  const connection = require(path.join(root,'dsh-client-connection'));
  const modern = !connection.HostConnectionService?.prototype.requestRejection;
  const {ScheduleRuntime} = require(path.join(root,'dsh-schedule','lib','types','runtime.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'companion-host-'));
  const configPath = path.join(dir,'config.json');
  const config = JSON.parse(fs.readFileSync(path.join(__dirname,'../config.example.json')));
  config.dataDir = dir; config.port = 0;
  config.qq = {mode:'official',enabled:false,appId:'999'};
  process.env.COMPANION_API_TOKEN = 'host-smoke-only-01234567890123456789';
  fs.writeFileSync(configPath,JSON.stringify(config));
  const previous = spawnSync(process.execPath,['-e','process.exit(0)'],{windowsHide:true});
  assert.equal(previous.status,0);
  fs.writeFileSync(path.join(dir,'engine.lock'),String(previous.pid));
  const ctx = new Context();
  try {
    // Minimal system-prompt dependency; no live desktop or model session.
    ctx.provide('systemPrompt',{tools:()=>()=>{}});
    let statusRoute;
    ctx.provide('webServer', {register(route) {
      statusRoute = route;
      return () => {statusRoute = null;};
    }});
    if (modern) await ctx.plugin(connection).await();
    else ctx.provide('connection', {requestRejection: () => undefined, admit:()=>({peer:{principal:{kind:'owner'}}})});
    await ctx.plugin(ToolsService).await();
    if (ctx.tools.setRoot) await ctx.plugin(require(path.join(root,'dsh-tool-registry-native'))).await();
    await ctx.plugin(SessionStore).await();
    function createSession() {
      if (ctx.sessions.create) return ctx.sessions.create();
      const {ArraySessionData} = require(path.join(root,'dsh-session-data'));
      const header = sessions.buildSessionHeader(crypto.randomUUID(), {cwd:dir});
      const data = new ArraySessionData({header,events:[],inheritedEventCount:0});
      const session = ctx.sessions.prepare(data,{mode:'create'});
      ctx.sessions.enter(session);
      ctx.sessions.announce(session);
      return session;
    }
    const plugin = Loader.prototype.unwrapExports(require('../src/plugin.js'));
    const fiber = ctx.plugin(plugin,{configPath});
    await fiber.await();
    const names = ['companion_state','companion_chat','companion_memories','companion_remember','companion_forget'];
    if (ctx.tools.definitions) assert.equal([...ctx.tools.definitions()].length,names.length);
    else for (const name of names) assert.ok(ctx.tools.get(name), name);
    assert.equal(fs.readFileSync(path.join(dir,'engine.lock'),'utf8'),String(process.pid));
    const routePath = '/api/ai-companion/status';
    const fetchRoute = (kind, url = routePath, init) => ctx.connection.createSharedFetchHandler('/api')
      .fetch(new Request('http://localhost'+url, init),{principal:{kind}});
    async function readStatus() {
      if (modern) {
        const result = await fetchRoute('owner');
        assert.equal(result.status,200);
        return result.json();
      }
      assert.equal(statusRoute.path,routePath);
      let value;
      await statusRoute.handler({method:'GET'}, {
        writeHead(code) {assert.equal(code,200);}, end(body) {value=JSON.parse(body);}
      });
      return value;
    }
    let status = await readStatus();
    assert.equal(status.name, config.character.name);
    assert.ok(status.state.bpm > 0);
    if (modern) {
      assert.equal((await fetchRoute('guest')).status,403);
      const update = {method:'POST',headers:{'content-type':'application/json'},body:'{"name":"小岚"}'};
      const url = '/api/ai-companion/name';
      assert.equal((await fetchRoute('guest',url,update)).status,403);
      assert.equal((await readStatus()).name,config.character.name);
      assert.equal((await fetchRoute('owner',url,update)).status,200);
      assert.equal((await readStatus()).name,'小岚');
      const image = await fetchRoute('owner','/api/ai-companion/character.webp');
      assert.equal(image.headers.get('content-type'),'image/webp');
      assert.ok((await image.arrayBuffer()).byteLength > 0);
    }
    const {createdScheduleIds,observeScheduleReplies,attachScheduleService} = require('../src/qq-schedule.js');
    const {createQQSettings} = require('../src/qq-settings.js');
    const pushes = [];
    const testBotDir = path.join(dir,'test-bot');
    fs.mkdirSync(testBotDir);
    const worker = {};
    let rerun, rerunCheck = 'manual run service unavailable', editCheck = 'schedule edit unavailable';
    const qq = createQQSettings({dataDir:testBotDir,qq:{mode:'official',enabled:true,appId:'1234',allowedUsers:['alice']}},worker,
      (_qq,_engine,_bind,handler) => {
        rerun = handler;
        return {sendProactive: async (id,text) => ({id:'receipt-'+pushes.push([id,text])}), status:()=>({}), close() {}};
      },undefined,
      {'1234':{'schedule-weather':'alice'}});
    await ctx.plugin(child => observeScheduleReplies(child, qq)).await();
    const session = createSession();
    const clock = require(path.join(root,'dsh-time-context'));
    let preStep;
    // Use the installed clock plugin to produce the very same user-role snapshot
    // the desktop appends alongside the reminder at the first model step.
    await clock.apply({
      fiber:ctx.fiber,
      sessionProjections:{register:async () => ({stateOf:()=>({browserTurn:1,browserTimeZones:[]})})},
      on:(name,callback)=>{assert.equal(name,'agent/pre-step');preStep=callback;}
    },{timeZone:'Asia/Shanghai',refreshIntervalMs:0});
    const decision = await preStep({agent:{session},turn:1,step:1,signal:new AbortController().signal},
      async()=>({kind:'accept',messages:[]}));
    const clockMessage = decision.messages.at(-1);
    assert.equal(clockMessage.source.kind,'time-context');
    const memoryMessage = {id:'memory-context',role:'user',source:{kind:'memory'},
      content:[{type:'text',text:'测试用记忆上下文'}]};
    // The installed scheduler owns the clock, reminder framing and occurrence receipt.
    // The model response and the external QQ transport stay local to the smoke test.
    let reminder, currentTurn = 0;
    const agent = {session, whenIdle:async () => {}, followup(message) {
      const turn = ++currentTurn;
      reminder = message;
      session.append('turn/start',{turn});
      session.append('user/message',message,{surfaceOp:'append'});
      session.append('user/message',clockMessage,{surfaceOp:'append'});
      session.append('user/message',memoryMessage,{surfaceOp:'append'});
      session.append('assistant/message',{turn,step:1,message:{id:'weather-reply-'+turn,role:'assistant',
        source:{provider:'test',model:'test'},content:[{type:'text',text:'今天晴。'}]},stream:[]},{surfaceOp:'append'});
      session.append('turn/end',{turn,reason:{kind:'completed'}});
    }};
    let task = {record:{id:'schedule-weather',kind:'at',prompt:'查询天气',scheduledAt:new Date(Date.now()+80).toISOString()},
      status:'active',target:{kind:'session',sessionId:session.id},involvedSessionIds:[session.id],
      deliveryHistory:{records:[],earlierRecordsUnavailable:false,earlierRecordsPruned:false}};
    const scheduler = new ScheduleRuntime({fiber:ctx.fiber,agents:{withoutInitiator:fn=>fn()},sessions:{flush:async()=>true},
      get:()=>undefined, waterfall:(...args)=>ctx.waterfall(...args), logger:console},()=>[task],fn=>fn(),async next=>{task=next;},
      ()=>{}, {retention:{days:7,maxRecords:10}},async()=>agent);
    try {
      scheduler.requestDrive();
      const deadline = Date.now()+4000;
      while ((task.status !== 'ended' || !pushes.length) && Date.now()<deadline) {
        await new Promise(resolve=>setTimeout(resolve,20));
      }
      assert.equal(task.status,'ended');
      assert.deepEqual(pushes,[['alice','今天晴。']],qq.status().lastPush?.status);
      status = await readStatus();
      assert.equal(status.qq.scheduleAvailable,false);
      assert.match(status.qq.lastPush.status,/QQ 机器人未启用/);
      await qq.update({action:'desktopRecipient',appId:'1234',openId:'alice'});
      const desktop = createSession();
      desktop.append('turn/start',{turn:1});
      desktop.append('user/message',{id:'desktop-input',role:'user',source:{kind:'user',rpcId:'req-1'},
        content:[{type:'text',text:'请整理结果。'}]},{surfaceOp:'append'});
      desktop.append('user/message',clockMessage,{surfaceOp:'append'});
      desktop.append('user/message',memoryMessage,{surfaceOp:'append'});
      desktop.append('assistant/message',{turn:1,step:1,message:{id:'desktop-result',role:'assistant',
        source:{provider:'test',model:'test'},content:[{type:'text',text:'整理完成。'}]},stream:[]},{surfaceOp:'append'});
      desktop.append('turn/end',{turn:1,reason:{kind:'completed'}});
      const desktopDeadline = Date.now()+3000;
      while (pushes.length < 2 && Date.now()<desktopDeadline) await new Promise(resolve=>setTimeout(resolve,20));
      assert.deepEqual(pushes,[['alice','今天晴。'],['alice','整理完成。']]);
      // Real DSH catalog entries and completion messages, with only the
      // assistant responses and external transport simulated.
      const subagent = path.join(root,'dsh-subagent','lib','types');
      const {establishCatalogChild} = require(path.join(subagent,'catalog.js'));
      const {createSettlementMessage,createAgentMessage} = require(path.join(subagent,'continuation-messages.js'));
      const parent = createSession();
      const done = id => createSettlementMessage(id,id,{stopReason:'completed',output:[{type:'text',text:'明细'}]});
      function reportTurn(turn, inputs, text) {
        parent.append('turn/start',{turn});
        for (const input of inputs) parent.append('user/message',input,{surfaceOp:'append'});
        if (turn === 19) for (const id of ['files','notes']) {
          establishCatalogChild(parent,{id,createdAt:Date.now()},{mode:'spawn',label:id},id);
        }
        parent.append('assistant/message',{turn,step:1,message:{id:'result-'+turn,role:'assistant',
          source:{provider:'test',model:'test'},content:[{type:'text',text}]},stream:[]},{surfaceOp:'append'});
        parent.append('turn/end',{turn,reason:{kind:'completed'}});
      }
      reportTurn(19,[reminder],'汇总已启动');
      reportTurn(20,[done('files'),createAgentMessage({id:'notes'},'notes',[{type:'text',text:'核对中'}])],'正在整理笔记');
      reportTurn(21,[done('notes'),memoryMessage],'示例阅读周报：书目和笔记整理完成');
      reportTurn(22,[done('notes')],'无关的后续回复');
      const deadlineForReport = Date.now()+3000;
      while (pushes.length < 3 && Date.now()<deadlineForReport) await new Promise(resolve=>setTimeout(resolve,20));
      assert.deepEqual(pushes.slice(2),[['alice','示例阅读周报：书目和笔记整理完成']],qq.status().lastPush?.status);
      const {ScheduleService} = require(path.join(root,'dsh-schedule'));
      if (ScheduleService?.prototype.run && ScheduleService.prototype.catalog) {
        // Use the host's real catalog, admission, reminder and delivery path
        // against the isolated task table. Simulate elapsed delivery cooldown.
        const service = Object.create(ScheduleService.prototype);
        service.getDomain = async()=>({table:()=>new Map([[task.record.id,task]])});
        service.runtime = scheduler;
        const detach = attachScheduleService(worker,service);
        const repeat = () => rerun('1234',{senderId:'alice',refMsgIdx:'receipt-1'},new AbortController().signal);
        task = {...task,lastDelivery:undefined};
        assert.match(await repeat(),/已向 DSH 提交/);
        assert.match(await repeat(),/未重复/);
        const deadlineForRerun = Date.now()+3000;
        while (pushes.length < 4 && Date.now()<deadlineForRerun) await new Promise(resolve=>setTimeout(resolve,20));
        assert.deepEqual(pushes.slice(3),[['alice','今天晴。']]);
        if (service.edit) {
          // Use the native edit FIFO, revision check, schema and framing.
          // Keep its storage and desktop notification queue isolated.
          const {createWeeklyScheduleRecord,createEveryScheduleRecord,renderReminderFraming,renderRecurringReminderBatchFraming} =
            require(path.join(root,'dsh-schedule'));
          const {parseTaskEdit} = require('../src/qq-task-edit.js');
          const prompt = '提醒归还图书。星期日跳过。';
          const record = createWeeklyScheduleRecord(task.record.id,prompt,
            {time_zone:'Asia/Shanghai',time:'09:10:00',weekdays:[1,2,3,4,5,6]},Date.now(),'还书');
          task = {...task,record,status:'active'};
          const table = new Map([[record.id,task]]);
          table.put = async (id,value) => { table.set(id,value); task = value; };
          service.getDomain = async()=>({table:()=>table});
          service.chain = Promise.resolve();
          service.owner = ctx.fiber;
          service.ownerSignal = ctx.fiber.signal;
          service.emitChanged = service.queueNotification = () => {};
          service.validateTarget = async target => assert.equal(target.sessionId,session.id);
          const change = text => rerun('1234',{senderId:'alice',refMsgIdx:'receipt-1'},
            new AbortController().signal,parseTaskEdit(text));
          assert.match(await change('法定节假日也不要提醒我'),/已更新/);
          assert.ok(task.record.prompt.startsWith(prompt));
          assert.equal(task.record.scheduledAt,record.scheduledAt);
          assert.match(await change('改到 11:45'),/已更新/);
          assert.deepEqual(task.record.weekdays,record.weekdays);
          assert.equal(task.record.time,'11:45:00.000');
          assert.match(await change('暂停提醒'),/已暂停/);
          assert.equal(task.status,'paused');
          assert.match(await change('恢复提醒'),/已恢复/);
          assert.equal(task.status,'active');
          const deliver = text => agent.followup({role:'user',id:crypto.randomUUID(),source:{kind:'schedule'},
            content:[{type:'text',text}]});
          const holiday = '2027-01-01T03:45:00.000Z';
          deliver(renderReminderFraming({...task.record,scheduledAt:holiday}));
          assert.match(qq.status().lastPush.status,/节假日.*跳过/);
          deliver(renderRecurringReminderBatchFraming([{record:task.record,occurrenceAt:holiday}]));
          assert.match(qq.status().lastPush.status,/节假日.*跳过/);
          deliver(renderReminderFraming({...task.record,scheduledAt:'2027-01-04T03:45:00.000Z'}));
          const end = Date.now()+3000;
          while (pushes.length < 5 && Date.now()<end) await new Promise(resolve=>setTimeout(resolve,20));
          assert.deepEqual(pushes.slice(4),[['alice','今天晴。']]);
          await table.put(record.id,{...task,record:createEveryScheduleRecord(record.id,task.record.prompt,3600,Date.now(),'还书')});
          assert.match(await change('改成每30分钟提醒一次'),/已更新/);
          assert.equal(task.record.everySeconds,1800);
          assert.match(task.record.prompt,/节假日/);
          const startTurn = currentTurn;
          const due = Date.now()-2000;
          const weekday = ['日','一','二','三','四','五','六'][new Date(due+8*3600000).getUTCDay()];
          await change('周'+weekday+'不提醒');
          const interval = 1200000;
          task = {...task,lastDelivery:undefined,record:{...task.record,everySeconds:1200,scheduledAt:new Date(due).toISOString()}};
          scheduler.requestDrive();
          const until = Date.now()+3000;
          while (Date.parse(task.record.scheduledAt) === due && Date.now()<until) await new Promise(r=>setTimeout(r,10));
          assert.equal(Date.parse(task.record.scheduledAt),due+interval);
          assert.equal(currentTurn,startTurn,'a muted occurrence must never call agent.followup');
          assert.equal(pushes.length,5);
          const filtered = await ctx.waterfall('schedule/resolve-agent',session.id,async()=>agent);
          const live = {id:'schedule-other',prompt:'keep'};
          filtered.followup({role:'user',id:crypto.randomUUID(),source:{kind:'schedule'},content:[{type:'text',
            text:renderRecurringReminderBatchFraming([{record:task.record,occurrenceAt:holiday},{record:live,occurrenceAt:holiday}])}]});
          assert.equal(currentTurn,startTurn+1);
          assert.match(reminder.content[0].text,/schedule-other/);
          assert.doesNotMatch(reminder.content[0].text,/schedule-weather/);
          editCheck = 'native quoted task edit, holiday suppression, weekday delivery, retiming, pause and resume';
        }
        detach();
        assert.equal(worker.runSchedule,undefined);
        assert.equal(worker.editSchedule,undefined);
        rerunCheck = 'quoted report reran through native ScheduleService and delivered once';
      }
    } finally { await scheduler.dispose(); await qq.close(); }
    const offset = session.seq;
    const turn = ++currentTurn;
    const toolOutput = id => [{type:'text',text:JSON.stringify({id,status:'active'})}];
    session.append('turn/start',{turn});
    session.append('tool/call',{turn,step:1,name:'schedule_create',callId:'call-weather',arguments:'{}'});
    session.append('tool/result',{turn,step:1,message:{id:'result-weather',role:'tool',
      source:{callId:'call-weather'},content:toolOutput('schedule-weather')}},{surfaceOp:'append'});
    session.append('tool/call',{turn,step:2,name:'run_code',callId:'call-code',arguments:'{}'});
    session.append('tool/ptc-dispatch',{rootCallId:'call-code',parentCallId:'call-code',subCallId:'sub-call',
      name:'schedule_create',arguments:{},isError:false,content:toolOutput('schedule-ptc')});
    session.append('tool/ptc-dispatch',{rootCallId:'call-code',parentCallId:'call-code',subCallId:'failed-call',
      name:'schedule_create',arguments:{},isError:true,content:toolOutput('schedule-failed')});
    session.append('turn/end',{turn,reason:{kind:'completed'}});
    assert.deepEqual(createdScheduleIds(session.snapshotEvents(offset),turn),['schedule-weather','schedule-ptc']);
    assert.deepEqual(createdScheduleIds(session.snapshotEvents(offset),turn+1),[]);
    fiber.dispose();
    await fiber.await();
    assert.equal(fs.existsSync(path.join(dir,'engine.lock')),false);
    if (modern) assert.equal((await fetchRoute('owner')).status,404);
    else assert.equal(statusRoute, null);
    return {ok:true, sdk:require(path.join(root,'dsh-schedule','package.json')).version, checks:[
      'recover dead legacy PID','Loader default entry activation','real ToolsService registration',
      modern ? 'owner Fetch read/write, guest denial, portrait and disposal' : 'legacy settings route and disposal',
      'dispose releases lock','real DSH timer and Session emitted one proactive delivery',rerunCheck,editCheck,
      'desktop owner completion emitted one proactive delivery','native child catalog and wake messages delivered only the final report'
    ]};
  } finally { ctx.fiber.dispose(); await ctx.fiber.await(); await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:3}).catch(()=>{}); }
}
main().then(result=>{
  if (process.env.COMPANION_SMOKE_OUTPUT) fs.writeFileSync(process.env.COMPANION_SMOKE_OUTPUT,JSON.stringify(result ?? {skipped:true},null,2));
  else if (result) console.log(result);
}).catch(error=>{
  const result={ok:false,error:error.stack};
  if (process.env.COMPANION_SMOKE_OUTPUT) fs.writeFileSync(process.env.COMPANION_SMOKE_OUTPUT,JSON.stringify(result,null,2));
  else console.error(error);
  process.exitCode=1;
});
