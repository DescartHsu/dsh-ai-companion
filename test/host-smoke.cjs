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
  const {renderReminderFraming} = require(path.join(root,'dsh-schedule','lib','types','domain.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'companion-host-'));
  const configPath = path.join(dir,'config.json');
  const config = JSON.parse(fs.readFileSync(path.join(__dirname,'../config.example.json')));
  config.dataDir = dir; config.port = 0;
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
    ctx.provide('connection', {requestRejection: () => undefined});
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
    const pushes = [];
    const target = {taskIds:['schedule-weather']};
    const {createdScheduleIds,observeScheduleReplies} = require('../src/qq-schedule.js');
    await ctx.plugin(child => observeScheduleReplies(child, {
      scheduleTarget:()=>target, pushScheduleReply:(_target,text)=>pushes.push(text)
    })).await();
    const session = ctx.sessions.create();
    session.append('turn/start',{turn:1});
    session.append('user/message',{id:'weather-reminder',role:'user',source:{kind:'schedule'},content:[
      {type:'text',text:renderReminderFraming({id:'schedule-weather',prompt:'查询天气',scheduledAt:new Date().toISOString()})}
    ]},{surfaceOp:'append'});
    session.append('assistant/message',{turn:1,step:1,message:{id:'weather-reply',role:'assistant',
      source:{provider:'test',model:'test'},content:[{type:'text',text:'今天晴。'}]},stream:[]},{surfaceOp:'append'});
    session.append('turn/end',{turn:1,reason:{kind:'completed'}});
    assert.deepEqual(pushes,['今天晴。']);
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
    return {ok:true, sdk:root, checks:['recover dead legacy PID','Loader default entry activation','real ToolsService registration','settings route and disposal','dispose releases lock','real DSH session events and schedule framing']};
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
