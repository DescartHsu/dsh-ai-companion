import { startRuntime } from './runtime.js';
import { desktopConfigPath } from './config.js';
import { registerSettings } from './settings.js';
import { createHarnessRouting, createTaskSessions } from './qq-harness.js';
import { attachScheduleService, guardScheduleDispatch, observeScheduleReplies } from './qq-schedule.js';

export const name = 'dsh-ai-companion';
export const inject = ['tools'];
// No invented UI/model services: native lifecycle + loopback companion gateway.
export async function apply(ctx, config = {}) {
  const path = config.configPath || process.env.COMPANION_CONFIG || await desktopConfigPath();
  const runtime = await startRuntime(path);
  {
    try {
      if (ctx.inject) registerSettings(ctx, runtime.engine, runtime.qq);
      if (ctx.on) {
        guardScheduleDispatch(ctx, runtime.qq);
        observeScheduleReplies(ctx, runtime.qq);
      }
      ctx.inject?.(['schedule'], child => attachScheduleService(runtime.engine, child.schedule));
      ctx.inject?.(['agents','sessions'], child => {
        const sessions = createTaskSessions(child);
        runtime.engine.taskSessions = sessions;
        return () => { if (runtime.engine.taskSessions === sessions) delete runtime.engine.taskSessions; };
      });
      ctx.inject?.(['agents','workspaceRegistry','llm','sessionPersistence','systemPrompt','tools','agentDefaultModel'], child => {
        const routing = createHarnessRouting(child, runtime.engine.config);
        runtime.engine.harnessRouting = routing;
        return () => { if (runtime.engine.harnessRouting === routing) delete runtime.engine.harnessRouting; };
      });
      ctx.tools.register({
        name:'companion_chat', description:'与 AI伙伴聊天。仅在用户要求时调用；返回角色原话。',
        parameters:{type:'object',properties:{text:{type:'string',minLength:1,maxLength:8000}},required:['text'],additionalProperties:false},
        output:{schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]},
        execute:async ({text}) => {
          const {llm, ownerId} = runtime.engine.config;
          if (llm.model === 'YOUR_MODEL' || !process.env[llm.apiKeyEnv]) {
            throw new Error(`请先在 ${path} 设置 llm.baseUrl、llm.model，并为启动 DSH 的进程设置 ${llm.apiKeyEnv}，再重启 DSH。`);
          }
          return (await runtime.engine.chat(ownerId,text)).reply;
        }
      });
      ctx.tools.register({
        name:'companion_state', description:'查看 AI 角色的模拟状态（不是生理数据）。',
        parameters:{type:'object',properties:{},additionalProperties:false},
        output:{schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]},
        execute:async () => JSON.stringify(runtime.engine.snapshot())
      });
      const {engine} = runtime;
      const {ownerId} = engine.config;
      function memoryTool(name, description, properties, required, execute) {
        ctx.tools.register({
          name, description,
          parameters: {type: 'object', properties, required, additionalProperties: false},
          output: {schema: {type: 'string'}, render: (_args, value) => [{type: 'text', text: value}]},
          execute
        });
      }
      memoryTool('companion_remember', '仅在用户明确要求 AI伙伴记住某事时，保存该条长期记忆。',
        {text: {type: 'string', minLength: 1, maxLength: 1000}}, ['text'],
        async ({text}) => JSON.stringify(await engine.remember(ownerId, text)));
      memoryTool('companion_memories', '用户要求查看或管理 AI伙伴的长期记忆时调用，按最新优先返回，每页最多 20 条。',
        {offset: {type: 'integer', minimum: 0}}, [],
        async ({offset}) => JSON.stringify(await engine.listMemories(ownerId, offset)));
      memoryTool('companion_forget', '仅在用户明确要求时，使用记忆列表中的 id 删除对应的长期记忆。',
        {id: {type: 'string', minLength: 1}}, ['id'],
        async ({id}) => (await engine.forget(ownerId, id)) ? '已删除这条记忆。' : '未找到这条记忆。');
      ctx.logger?.info?.(`AI伙伴 listening on 127.0.0.1:${runtime.server.port}`);
    } catch (e) { await runtime.close(); throw e; }
  }
  // Cordis 4 collects the function returned by async apply as its disposer.
  return () => runtime.close();
}
// DSH's loader unwraps the default export before Cordis checks dependencies.
export default Object.assign(apply, {inject});
