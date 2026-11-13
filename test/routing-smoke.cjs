// Run with DSH_SDK_ROOT pointing to the 0.2.1-rc.5 packages (see verification.md).
const assert = require('node:assert/strict');
const {mkdtemp, rm} = require('node:fs/promises');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const sdk = name => require(join(process.env.DSH_SDK_ROOT, name));
async function main() {
  const {createHarnessRouting} = await import('../src/qq-harness.js');
  const dir = await mkdtemp(join(tmpdir(), 'companion-agent-'));
  const ctx = new (sdk('cordis').Context)();
  const kit = sdk('dsh-agent-loop-testkit');
  const requests = [];
  class Adapter extends sdk('dsh-llm').LlmAdapter {
    async listModels(provider) {return ['m1','m2'].map(id => ({provider, id, name:id}));}
    async resolveModel(provider,id) {return {provider,id,name:id};}
    async *stream(request) {
      requests.push(request);
      const text = request.model + ' reply';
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
    const workspace = {id:'work', path:dir, title:'Test', async attachSession(id) {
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
    async function send(sender, model, text) {
      const route = await harness.select({workspaceId:'work', model: model ? {provider:'mock',model} : null});
      return harness.conversation(route,'123',sender,signal).complete([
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
    console.log('DSH AgentLoop: selected model and cwd, JSONL resume and QQ identity isolation passed');
  } finally { await ctx.fiber.dispose(); await rm(dir,{recursive:true,force:true}); }
}
main().catch(err=>{console.error(err);process.exitCode=1;});
