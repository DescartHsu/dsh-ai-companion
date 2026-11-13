import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

export function createHarnessRouting(ctx, config) {
  async function catalog() {
    const groups = await Promise.all(ctx.llm.listProviders().map(async provider => {
      try {
        return (await ctx.llm.listModels(provider.id)).map(model => ({
          provider: provider.id, model: model.id, label: (provider.name || provider.id) + ' / ' + (model.name || model.id)
        }));
      } catch { return []; }
    }));
    const presets = await ctx.get('agentPresets')?.list() ?? [];
    return {models: groups.flat(), presets: presets.filter(p => !p.broken).map(p => ({id:p.id, label:p.name || p.id})),
      workspaces: ctx.workspaceRegistry.list().map(({id, title, path}) => ({id, title, path}))};
  }
  async function select(input) {
    const model = input.model;
    if (model && !(await catalog()).models.some(item => item.provider === model.provider && item.model === model.model)) {
      throw new Error('模型已不可用，请刷新列表。');
    }
    const preset = input.preset || '';
    if (preset && !(await ctx.get('agentPresets')?.resolve(preset))) throw new Error('智能体预设不可用');
    let workspace;
    if (input.path) {
      if (typeof input.path !== 'string' || !isAbsolute(input.path)) throw new Error('请选择已有目录的绝对路径。');
      workspace = await ctx.workspaceRegistry.create(input.path);
    } else if (input.workspaceId) {
      workspace = ctx.workspaceRegistry.get(input.workspaceId);
      if (!workspace) throw new Error('工作区已移除，请重新选择。');
    }
    return {workspaceId: workspace?.id ?? '', model: model ? {provider: model.provider, model: model.model} : null, preset};
  }
  function conversation(route, appId, sender, botSignal) {
    return {async complete(messages, engineSignal) {
      const signal = AbortSignal.any([engineSignal, botSignal, AbortSignal.timeout(180_000)]);
      signal.throwIfAborted();
      const workspace = route.workspaceId ? ctx.workspaceRegistry.get(route.workspaceId) : null;
      if (route.workspaceId && !workspace) throw new Error('所选工作区已移除');
      const cwd = workspace?.path ?? join(config.dataDir, 'qq-workspace');
      if (!workspace) await mkdir(cwd, {recursive: true});
      const {provider, model} = route.model ?? ctx.agentDefaultModel.currentSelection();
      if (!provider || !model) throw new Error('DSH 尚未配置默认模型');
      const presets = ctx.get('agentPresets');
      if (route.preset && !presets) throw new Error('DSH 智能体预设不可用');
      const preset = (await presets?.resolve(route.preset || undefined))?.id;
      const key = JSON.stringify([config.dataDir, appId, sender, workspace?.id, cwd, provider, model, preset]);
      const sessionId = 'qq-companion-' + createHash('sha256').update(key).digest('hex');
      const options = {signal, agentOptions: {provider, model}, async setup(scoped) {
        if (preset) await presets.mount(scoped, preset);
        scoped.systemPrompt.section({name: 'ai-companion:persona', order: 50, text: messages[0].content});
        // Re-entering companion tools from its own queued turn could deadlock
        // or expose the desktop owner's memories to a different QQ sender.
        scoped.tools.restrict({deny: ['companion_chat','companion_state','companion_memories','companion_remember','companion_forget']});
      }};
      const stored = await ctx.sessionPersistence.stat(sessionId, {signal});
      const handle = stored
        ? await ctx.agents.resume({...options, resumeSessionId: sessionId})
        : await ctx.agents.create({...options, sessionId, meta: {cwd, ...(preset && {agentPreset:preset})}});
      const {agent} = handle;
      const cancel = () => agent.cancel({kind: 'user'});
      try {
        if (workspace) await workspace.attachSession(sessionId);
        signal.addEventListener('abort', cancel, {once: true});
        signal.throwIfAborted();
        const offset = agent.session.seq;
        agent.followup({id: randomUUID(), role: 'user', source: {kind: 'user'},
          content: [{type: 'text', text: messages.at(-1).content}]});
        await agent.whenIdle();
        signal.throwIfAborted();
        const events = agent.session.snapshotEvents(offset);
        const end = events.findLast(event => event.type === 'turn/end');
        if (end?.data.reason.kind !== 'completed') throw new Error('DSH 会话未完成');
        const answer = events.findLast(event => event.type === 'assistant/message' && event.data.turn === end.data.turn);
        const text = answer?.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('');
        if (!text?.trim()) throw new Error('DSH 未返回文字回复');
        return text;
      } finally {
        signal.removeEventListener('abort', cancel);
        await handle.dispose();
      }
    }};
  }
  return {catalog, select, conversation};
}
