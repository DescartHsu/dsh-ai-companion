// Explicit opt-in: uses installed Electron/ASAR SDK, not the running desktop.
// Run with ELECTRON_RUN_AS_NODE=1 and DSH_SDK_ROOT set, see README.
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
  const {SessionStore} = require(path.join(root,'dsh-session'));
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
    ctx.provide('connection', {requestRejection: () => undefined, admit:()=>({peer:{principal:{kind:'owner'}}})});
    await ctx.plugin(ToolsService).await();
    await ctx.plugin(SessionStore).await();
    const plugin = Loader.prototype.unwrapExports(require('../src/plugin.js'));
    const fiber = ctx.plugin(plugin,{configPath});
    await fiber.await();
    const names = ['companion_state','companion_chat','companion_memories','companion_remember','companion_forget'];
    if (ctx.tools.definitions) assert.equal([...ctx.tools.definitions()].length,names.length);
    else for (const name of names) assert.ok(ctx.tools.get(name), name);
    assert.equal(fs.readFileSync(path.join(dir,'engine.lock'),'utf8'),String(process.pid));
    assert.equal(statusRoute.path, '/api/ai-companion/status');
    let status;
    statusRoute.handler({method: 'GET'}, {
      writeHead(code) {assert.equal(code, 200);},
      end(body) {status = JSON.parse(body);}
    });
    assert.equal(status.name, config.character.name);
    assert.ok(status.state.bpm > 0);
    const {createdScheduleIds,observeScheduleReplies} = require('../src/qq-schedule.js');
    const {createQQSettings} = require('../src/qq-settings.js');
    const pushes = [];
    const testBotDir = path.join(dir,'test-bot');
    fs.mkdirSync(testBotDir);
    const qq = createQQSettings({dataDir:testBotDir,qq:{mode:'official',enabled:true,appId:'1234',allowedUsers:['alice']}},{},
      () => ({sendProactive: async (id,text) => pushes.push([id,text]), status:()=>({}), close() {}}),undefined,
      {'1234':{'schedule-weather':'alice'}});
    await ctx.plugin(child => observeScheduleReplies(child, qq)).await();
    const session = ctx.sessions.create();
    const clock = require(path.join(root,'dsh-time-context'));
    let preStep;
    // Use the installed clock plugin to produce the very same user-role snapshot
    // the desktop appends alongside the reminder at the first model step.
    await clock.apply({
      fiber:{assertActive(){}},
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
    const agent = {session, whenIdle:async () => {}, followup(message) {
      session.append('turn/start',{turn:1});
      session.append('user/message',message,{surfaceOp:'append'});
      session.append('user/message',clockMessage,{surfaceOp:'append'});
      session.append('user/message',memoryMessage,{surfaceOp:'append'});
      session.append('assistant/message',{turn:1,step:1,message:{id:'weather-reply',role:'assistant',
        source:{provider:'test',model:'test'},content:[{type:'text',text:'今天晴。'}]},stream:[]},{surfaceOp:'append'});
      session.append('turn/end',{turn:1,reason:{kind:'completed'}});
    }};
    let task = {record:{id:'schedule-weather',kind:'at',prompt:'查询天气',scheduledAt:new Date(Date.now()+80).toISOString()},
      status:'active',target:{kind:'session',sessionId:session.id},involvedSessionIds:[session.id],
      deliveryHistory:{records:[],earlierRecordsUnavailable:false,earlierRecordsPruned:false}};
    const scheduler = new ScheduleRuntime({agents:{withoutInitiator:fn=>fn()},sessions:{flush:async()=>true},
      get:()=>undefined, waterfall:(_name,_id,fn)=>fn(), logger:console},()=>[task],fn=>fn(),async next=>{task=next;},
      ()=>{}, {retention:{days:7,maxRecords:10}},async()=>agent);
    try {
      scheduler.requestDrive();
      const deadline = Date.now()+4000;
      while ((task.status !== 'ended' || !pushes.length) && Date.now()<deadline) {
        await new Promise(resolve=>setTimeout(resolve,20));
      }
      assert.equal(task.status,'ended');
      assert.deepEqual(pushes,[['alice','今天晴。']],qq.status().lastPush?.status);
      statusRoute.handler({method:'GET'}, {writeHead(){},end(body){status=JSON.parse(body);}});
      assert.equal(status.qq.scheduleAvailable,false);
      assert.match(status.qq.lastPush.status,/QQ 机器人未启用/);
      await qq.update({action:'desktopRecipient',appId:'1234',openId:'alice'});
      const desktop = ctx.sessions.create();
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
    } finally { await scheduler.dispose(); await qq.close(); }
    const offset = session.seq;
    const toolOutput = id => [{type:'text',text:JSON.stringify({id,status:'active'})}];
    session.append('turn/start',{turn:2});
    session.append('tool/call',{turn:2,step:1,name:'schedule_create',callId:'call-weather',arguments:'{}'});
    session.append('tool/result',{turn:2,step:1,message:{id:'result-weather',role:'tool',
      source:{callId:'call-weather'},content:toolOutput('schedule-weather')}},{surfaceOp:'append'});
    session.append('tool/call',{turn:2,step:2,name:'run_code',callId:'call-code',arguments:'{}'});
    session.append('tool/ptc-dispatch',{rootCallId:'call-code',parentCallId:'call-code',subCallId:'sub-call',
      name:'schedule_create',arguments:{},isError:false,content:toolOutput('schedule-ptc')});
    session.append('tool/ptc-dispatch',{rootCallId:'call-code',parentCallId:'call-code',subCallId:'failed-call',
      name:'schedule_create',arguments:{},isError:true,content:toolOutput('schedule-failed')});
    session.append('turn/end',{turn:2,reason:{kind:'completed'}});
    assert.deepEqual(createdScheduleIds(session.snapshotEvents(offset),2),['schedule-weather','schedule-ptc']);
    assert.deepEqual(createdScheduleIds(session.snapshotEvents(offset),3),[]);
    fiber.dispose();
    await fiber.await();
    assert.equal(fs.existsSync(path.join(dir,'engine.lock')),false);
    assert.equal(statusRoute, null);
    return {ok:true, sdk:root, checks:['recover dead legacy PID','Loader default entry activation','real ToolsService registration','settings route and disposal','dispose releases lock','real DSH timer and Session emitted one proactive delivery','desktop owner completion emitted one proactive delivery']};
  } finally { ctx.fiber.dispose(); await ctx.fiber.await(); await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:3}).catch(()=>{}); }
}
main().then(result=>{
  if (process.env.COMPANION_SMOKE_OUTPUT) fs.writeFileSync(process.env.COMPANION_SMOKE_OUTPUT,JSON.stringify(result ?? {skipped:true},null,2));
}).catch(error=>{
  const result={ok:false,error:error.stack};
  if (process.env.COMPANION_SMOKE_OUTPUT) fs.writeFileSync(process.env.COMPANION_SMOKE_OUTPUT,JSON.stringify(result,null,2));
  else console.error(error);
  process.exitCode=1;
});
