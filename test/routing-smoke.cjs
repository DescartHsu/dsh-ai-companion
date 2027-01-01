// Run with DSH_SDK_ROOT pointing to the installed DSH @deepseek-ai packages.
const assert = require('node:assert/strict');
const {mkdtemp, rm} = require('node:fs/promises');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const sdk = name => require(join(process.env.DSH_SDK_ROOT, name));
async function main() {
  const {createHarnessRouting,createTaskSessions} = await import('../src/qq-harness.js');
  const {guardScheduleDispatch} = await import('../src/qq-schedule.js');
  const {editTask,parseTaskEdit} = await import('../src/qq-task-edit.js');
  const dir = await mkdtemp(join(tmpdir(), 'companion-agent-'));
  const ctx = new (sdk('cordis').Context)();
  const kit = sdk('dsh-agent-loop-testkit');
  const requests = [];
  let pause;
  class Adapter extends sdk('dsh-llm').LlmAdapter {
    async listModels(provider) {return ['m1','m2'].map(id => ({provider, id, name:id}));}
    async resolveModel(provider,id) {return {provider,id,name:id};}
    async *stream(request) {
      requests.push(request);
      const last = request.messages.at(-1)?.content;
      const prompt = typeof last === 'string' ? last : last?.find(part => part.type === 'text')?.text;
      if (pause && pause.prompt === prompt) {
        pause.started.resolve();
        await pause.release.promise;
      }
      const text = prompt?.startsWith('overlap-') ? 'reply ' + prompt : request.model + ' reply';
      yield {type:'block-start', index:0, blockType:'text'};
      yield {type:'text-delta', index:0, text};
      yield {type:'block-end', index:0, block:{type:'text', text}};
      yield {type:'finish', reason:{kind:'stop'}};
    }
  }
  try {
    kit.provideWorkingDirectoryFixture(ctx, dir);
    await kit.mountAgentLoopTestDependencies(ctx);
    await ctx.plugin(sdk('dsh-session-persistence-jsonl'), {root:join(dir,'logs'), compression:'none'}).await();
    await kit.mountAgentLoopTestHarness(ctx);
    ctx.llm.registerAdapter(['mock'],new Adapter());
    let sessionId;
    const workspace = {id:'work', path:dir, title:'Test', async attachSession(id) {
      sessionId = id;
      assert.equal(ctx.agents.get(id).session.header.cwd, dir);
    }};
    ctx.provide('workspaceRegistry', {get:id => id === 'work' ? workspace : undefined, list:() => [workspace]});
    ctx.provide('agentDefaultModel',{currentSelection:()=>({provider:'mock',model:'m1'})});
    for (const suffix of ['chat','state','memories','remember','forget']) {
      ctx.tools.register({name:'companion_'+suffix, description:'smoke', parameters:{type:'object', properties:{}},
        output:{schema:{type:'string'},render:()=>[]}, execute:async()=>''});
    }
    const harness = createHarnessRouting(ctx,{dataDir:dir});
    const signal = new AbortController().signal;
    async function send(sender, model, text, botSignal = signal, routing = harness) {
      const route = await routing.select({workspaceId:'work', model: model ? {provider:'mock',model} : null});
      return routing.conversation(route,'123',sender,botSignal).complete([
        {role:'system',content:'companion persona'}, {role:'user',content:text}
      ],signal);
    }
    assert.equal(await send('alice',null,'first-turn'), 'm1 reply');
    assert.equal(await send('alice','m1','second-turn'), 'm1 reply');
    assert.ok(JSON.stringify(requests[1].messages).includes('first-turn'));
    assert.equal(await send('bob','m1','independent'), 'm1 reply');
    assert.ok(!JSON.stringify(requests[2].messages).includes('first-turn'));
    assert.equal(await send('alice','m2','changed'), 'm2 reply');
    assert.ok(JSON.stringify(requests[3].messages).includes('companion persona'));
    const desktop = await ctx.agents.resume({resumeSessionId:sessionId, agentOptions:{provider:'mock', model:'m2'}});
    try {
      // Reproduce the original failure against real JSONL storage, before driving the fixed path.
      await assert.rejects(ctx.agents.resume({resumeSessionId:sessionId}), {name:'SessionAlreadyOwnedError'});
      async function overlap(prompt, controller) {
        pause = {prompt, started:Promise.withResolvers(), release:Promise.withResolvers()};
        const result = send('alice','m2',prompt,controller?.signal);
        await Promise.race([pause.started.promise, result.then(() => {throw Error('turn did not reach adapter');})]);
        return {result};
      }
      function desktopMessage(text) {
        desktop.agent.followup({id:crypto.randomUUID(),role:'user',source:{kind:'user'},content:[{type:'text',text}]});
      }
      const {result} = await overlap('overlap-qq');
      desktopMessage('overlap-desktop');
      pause.release.resolve();
      assert.equal(await result, 'reply overlap-qq');
      await desktop.agent.whenIdle();
      assert.ok(JSON.stringify(requests.at(-2)).includes('companion persona'));
      assert.ok(!JSON.stringify(requests.at(-2).tools ?? []).includes('companion_chat'));
      assert.ok(JSON.stringify(requests.at(-1).tools).includes('companion_chat'));
      assert.equal(ctx.agents.get(sessionId).id, desktop.agent.id);
      assert.equal(await send('alice','m2','overlap-next'), 'reply overlap-next');

      const mixed = await overlap('overlap-steered');
      desktop.agent.steer({id:crypto.randomUUID(),role:'user',source:{kind:'user'},content:[{type:'text',text:'desktop-steering'}]});
      pause.release.resolve();
      await assert.rejects(mixed.result, /其他输入/);

      function raceRouting(agents) {
        return createHarnessRouting({
          agents, sessionPersistence:ctx.sessionPersistence, workspaceRegistry:ctx.workspaceRegistry,
          get:ctx.get.bind(ctx), on:ctx.on.bind(ctx), llm:ctx.llm
        }, {dataDir:dir});
      }
      let lookups = 0;
      const raced = raceRouting({get:id => ++lookups > 2 ? ctx.agents.get(id) : undefined,
        resume:options => ctx.agents.resume(options)});
      assert.equal(await send('alice','m2','overlap-race',signal,raced), 'reply overlap-race');
      const occupied = raceRouting({get:() => undefined, resume:options => ctx.agents.resume(options)});
      await assert.rejects(send('alice','m2','cross-owner',signal,occupied), /写入权已被占用/);

      const stop = new AbortController();
      const aborted = await overlap('overlap-abort', stop);
      stop.abort();
      await assert.rejects(aborted.result, {name:'AbortError'});
      desktopMessage('overlap-after-abort');
      pause.release.resolve();
      await desktop.agent.whenIdle();
      assert.ok(JSON.stringify(requests.at(-1).tools).includes('companion_chat'));
      assert.equal(await send('alice','m2','overlap-after'), 'reply overlap-after');
    } finally { pause?.release.resolve(); await desktop.dispose(); }
    // Real AgentLoop and persistence, an isolated model adapter, no QQ calls.
    const room = await ctx.agents.create({sessionId:'session-'+crypto.randomUUID(),meta:{cwd:dir},
      agentOptions:{provider:'mock',model:'m1'}});
    try {
      const id = room.agent.session.id;
      const sessions = createTaskSessions(ctx);
      const baseline = requests.length;
      const taskId = 'schedule-library';
      const meta = {sessionId:id,taskId,signal,authorize:async()=>{}};
      await sessions({...meta,text:'星期三不要提醒',notice:'修改已生效'});
      assert.equal(requests.length,baseline);
      assert.equal(room.agent.status,'idle');
      const skipped = [];
      guardScheduleDispatch(ctx,{noteScheduleStatus:ids=>skipped.push(ids)});
      const agent = await ctx.waterfall('schedule/resolve-agent',id,async()=>room.agent);
      const task = {id:taskId,status:'active',prompt:'示例'};
      await editTask(task,parseTaskEdit('星期三不要提醒'),async ({patch})=>Object.assign(task,patch),signal,()=>{});
      const trigger = scheduledAt=>agent.followup({id:crypto.randomUUID(),role:'user',source:{kind:'schedule'},
        content:[{type:'text',text:sdk('dsh-schedule').renderReminderFraming({...task,scheduledAt})}]});
      const seq = room.agent.session.seq;
      trigger('2027-01-06T00:00:00.000Z');
      await room.agent.whenIdle();
      assert.deepEqual(skipped,[[taskId]]);
      assert.equal(room.agent.session.seq,seq);
      assert.equal(requests.length,baseline);
      assert.equal(await sessions({...meta,text:'请解释第一项',quote:{fromBot:true,text:'示例原报告'}}),'m1 reply');
      const sent = JSON.stringify(requests.at(-1).messages);
      for(const text of ['请解释第一项','示例原报告','修改已生效']) assert.ok(sent.includes(text));
      assert.ok(!sent.includes('first-turn'));
      assert.equal(requests.length,baseline+1);
      trigger('2027-01-07T00:00:00.000Z');
      await room.agent.whenIdle();
      assert.equal(requests.length,baseline+2);
      assert.ok(JSON.stringify(requests.at(-1).messages).includes('请解释第一项'));
      await send('alice','m1','ordinary-private');
      assert.ok(!JSON.stringify(requests.at(-1).messages).includes('请解释第一项'));
      console.log('Quiet dispatch: zero turns and model requests; task followup and ordinary chat isolated');
    } finally { await room.dispose(); }
    console.log('DSH AgentLoop: routing, JSONL writer conflict, live desktop reuse, turn attribution, cancellation and tool isolation passed');
  } finally { await ctx.fiber.dispose(); await rm(dir,{recursive:true,force:true}); }
}
main().catch(err=>{console.error(err);process.exitCode=1;});
