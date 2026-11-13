window.__ModuleLoader__.load({
  id: 'dsh-ai-companion',
  factory: require => {
    const React = require('react');
    const h = React.createElement;
    const connectionLabels = {connecting: '连接中', connected: '已连接', reconnecting: '重新连接中',
      disconnected: '已断开', failed: '连接失败'};
    async function qqAction(input, signal) {
      const res = await fetch('/api/ai-companion/qq', {method: 'POST', signal,
        headers: {'Content-Type': 'application/json'}, body: JSON.stringify(input)});
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || '请求失败。');
      return result;
    }
    function ConversationSettings({qq, refresh, pickDirectory}) {
      const [mode, setMode] = React.useState(qq.harness ? 'dsh' : 'companion');
      const [workspace, setWorkspace] = React.useState(qq.harness?.workspaceId || '');
      const encode = model => model ? JSON.stringify([model.provider, model.model]) : '';
      const [model, setModel] = React.useState(encode(qq.harness?.model));
      const [preset, setPreset] = React.useState(qq.harness?.preset || '');
      const [path, setPath] = React.useState('');
      const [catalog, setCatalog] = React.useState(null);
      const [notice, setNotice] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [revision, reload] = React.useReducer(n => n + 1, 0);
      React.useEffect(() => {
        if (!qq.harnessAvailable) return;
        const controller = new AbortController();
        setCatalog(null);
        qqAction({action: 'catalog'}, controller.signal).then(value => {
          if (!controller.signal.aborted) setCatalog(value);
        }).catch(() => { if (!controller.signal.aborted) setNotice('无法读取 DSH 列表，请刷新重试。'); });
        return () => controller.abort();
      }, [qq.harnessAvailable, revision]);
      async function submit(event) {
        event.preventDefault();
        setBusy(true);
        try {
          const [provider, id] = model ? JSON.parse(model) : [];
          const value = await qqAction({action: 'routing', appId: qq.appId, mode, workspaceId: workspace,
            path: workspace === '@directory' ? path : '', model: model ? {provider, model: id} : null, preset});
          setWorkspace(value.harness?.workspaceId || '');
          setModel(encode(value.harness?.model));
          setPreset(value.harness?.preset || '');
          setNotice('已保存，下条 QQ 消息使用此设置。');
          reload();
          refresh();
        } catch (error) {setNotice(error.message);}
        finally {setBusy(false);}
      }
      const field = {display: 'grid', gap: 4, margin: '10px 0', maxWidth: 480};
      return h('form', {onSubmit: submit, 'aria-label': 'QQ 会话设置'},
        h('h4', null, '会话设置'),
        h('label', {style: field}, '回复方式', h('select', {value: mode, onChange: e => setMode(e.target.value)},
          h('option', {value: 'companion'}, 'AI伙伴配置文件中的模型'),
          h('option', {value: 'dsh', disabled: !qq.harnessAvailable}, qq.harnessAvailable ? 'DSH 工作区与模型' : 'DSH 会话服务未就绪'))),
        (qq.harnessAvailable || mode === 'dsh') && h(React.Fragment, null,
          h('label', {style: field}, '工作区', h('select', {value: workspace, onChange: e => {setWorkspace(e.target.value); setMode('dsh');}},
            h('option', {value: ''}, 'AI伙伴专用目录'),
            workspace && workspace !== '@directory' && !catalog?.workspaces.some(w => w.id === workspace) && h('option', {value: workspace}, '已保存的工作区（列表中未找到）'),
            ...(catalog?.workspaces || []).map(w => h('option', {key: w.id, value: w.id}, w.title + ' · ' + w.path)),
            h('option', {value: '@directory'}, '选择其他目录…'))),
          workspace === '@directory' && h('label', {style: field}, '目录路径',
            h('input', {required: true, value: path, placeholder: '输入工作区绝对路径', onChange: e => setPath(e.target.value)}),
            pickDirectory && h('button', {type: 'button', onClick: async () => {
              try { const dir = await pickDirectory(); if (dir) setPath(dir); }
              catch { setNotice('目录选择器不可用，可手动输入绝对路径。'); }
            }}, '浏览目录')),
          h('label', {style: field}, '模型', h('select', {value: model, onChange: e => {setModel(e.target.value); setMode('dsh');}},
            h('option', {value: ''}, '跟随 DSH 默认模型'),
            model && !catalog?.models.some(m => encode(m) === model) && h('option', {value: model}, JSON.parse(model).join(' / ')),
            ...(catalog?.models || []).map(m => h('option', {key: encode(m), value: encode(m)}, m.label)))),
          (catalog?.presets?.length > 0 || preset) && h('label', {style: field}, '智能体预设', h('select', {value:preset, onChange:e=>{setPreset(e.target.value); setMode('dsh');}},
            h('option', {value:''}, '跟随 DSH 默认预设'),
            ...(catalog?.presets || []).map(p => h('option', {key:p.id, value:p.id}, p.label)))),
          mode === 'dsh' && h('p', null, '已授权的 QQ 账号将通过 DSH 在所选工作区对话，并可调用该会话开放的工具。'),
          h('button', {type: 'button', onClick: reload}, '刷新工作区与模型列表')),
        h('button', {type: 'submit', disabled: busy || (mode === 'dsh' && (!catalog || !qq.harnessAvailable))}, '保存会话设置'),
        notice && h('p', {role: 'status'}, notice));
    }
    function QQPanel({qq, refresh, pickDirectory}) {
      const [appId, setAppId] = React.useState(null);
      const [secret, setSecret] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [notice, setNotice] = React.useState('');
      const [shareOwner, setShareOwner] = React.useState(false);
      const [manual, setManual] = React.useState(false);
      const currentId = appId ?? qq.appId;
      async function save(input) {
        setBusy(true);
        setNotice('');
        try {
          const res = await fetch('/api/ai-companion/qq', {method: 'POST',
            headers: {'Content-Type': 'application/json'}, body: JSON.stringify(input)});
          const result = await res.json();
          if (!res.ok) throw new Error(result.error || '保存失败。');
          setSecret('');
          setAppId(null);
          setShareOwner(false);
          if (input.action === 'connect') setManual(false);
          const messages = {authorize: '账号已授权。', disconnect: '连接已关闭。', connect: '配置已保存，正在连接。'};
          setNotice(messages[input.action] || '');
          refresh();
        } catch (err) { setNotice(err.message || '无法连接设置服务。'); }
        finally { setBusy(false); }
      }
      const field = {display: 'grid', gap: 6, maxWidth: 420, marginBottom: 12};
      const inputStyle = {padding: '8px 10px', borderRadius: 8, color: 'inherit', background: 'transparent',
        border: '1px solid var(--dsw-alias-border-l2, #8886)', font: 'inherit'};
      const actionStyle = {...inputStyle, padding: '7px 14px', cursor: 'pointer'};
      const priorSecret = qq.hasSecret && (!qq.appId || currentId === qq.appId);
      const scanning = qq.scan && qq.scan.phase !== 'failed';
      return h('section', {style: {marginTop: 28}},
        h('h3', null, 'QQ Bot 接入'),
        qq.mode === 'onebot' ? h('p', null, '当前使用 OneBot 11，本机配置中可管理此连接。') :
          h(React.Fragment, null,
            h('div', {style: {padding: 16, border: '1px solid var(--dsw-alias-border-l2, #8884)', borderRadius: 12}},
              h('strong', null, qq.appId ? '已配置的机器人' : '尚未绑定 QQ 机器人'),
              qq.appId && h('p', null, 'AppID ', h('code', null, qq.appId)),
              h('p', {role: 'status'}, connectionLabels[qq.connection] || '未连接'),
              qq.appId && qq.hasSecret && h('button', {type: 'button', disabled: busy, onClick: () => save({action: 'connect', appId: qq.appId})}, '重新连接'),
              qq.mode === 'official' && h('button', {type: 'button', disabled: busy, style: {marginLeft: 8}, onClick: () => save({action: 'disconnect'})}, '断开连接')),
            qq.lastError && h('p', {role: 'alert'}, qq.connection === 'failed' ? '连接失败，请检查 AppID、AppSecret 和开放平台权限。' : 'QQ 消息或网关请求失败，请检查网络及模型配置。'),
            h(ConversationSettings, {key: qq.appId, qq, refresh, pickDirectory}),
            qq.appId && h('p', null, '接入其他 AppID 会替换当前机器人，新机器人需要重新配对。'),
            h('div', {style: {display: 'flex', gap: 8, margin: '16px 0'}},
              h('button', {type: 'button', style: {...actionStyle, fontWeight: 600}, disabled: busy || scanning, onClick: () => {setManual(false); void save({action: 'scan'});}}, '扫码接入'),
              h('button', {type: 'button', style: actionStyle, disabled: busy || scanning, 'aria-expanded': manual, onClick: () => setManual(!manual)}, manual ? '收起凭据' : '手动接入')),
            qq.scan && h('div', {'aria-live': 'polite'},
              h('p', null, {loading: '正在获取二维码…', waiting: '用手机 QQ 扫码并在腾讯页面确认绑定。', connecting: '正在连接机器人…', failed: '扫码接入未完成，可重新发起。'}[qq.scan.phase]),
              qq.scan.image && h('img', {src: qq.scan.image, width: 220, height: 220, alt: 'QQ 机器人绑定二维码'}),
              scanning && h('p', null, h('button', {type: 'button', disabled: busy, onClick: () => save({action: 'cancelScan'})}, '取消扫码'))),
            manual && h('form', {onSubmit: event => {
              event.preventDefault();
              void save({action: 'connect', appId: currentId.trim(), appSecret: secret});
            }},
              h('label', {style: field}, 'AppID', h('input', {style: inputStyle, required: true, value: currentId, pattern: '[0-9]+', inputMode: 'numeric',
                onChange: event => setAppId(event.target.value)})),
              h('label', {style: field}, 'AppSecret', h('input', {style: inputStyle, type: 'password', required: !priorSecret, autoComplete: 'new-password',
                placeholder: priorSecret ? '留空使用已有密钥' : '输入 QQ 开放平台提供的密钥',
                value: secret, onChange: event => setSecret(event.target.value)})),
              h('button', {type: 'submit', disabled: busy}, '保存并连接')),
            qq.connection === 'connected' && h('div', null,
              h('p', null, '在手机 QQ 中私聊机器人，发送以下配对命令：'),
              h('code', {style: {userSelect: 'all'}}, '/pair ' + qq.pairingCode),
              qq.pairedOpenId && h('div', null,
                h('p', null, '配对账号：', h('code', null, qq.pairedOpenId)),
                h('label', null, h('input', {type: 'checkbox', checked: shareOwner, onChange: e => setShareOwner(e.target.checked)}), '与桌面主人共享记忆'),
                h('button', {type: 'button', disabled: busy, style: {marginLeft: 8},
                  onClick: () => save({action: 'authorize', openId: qq.pairedOpenId, shareOwner})}, '授权此账号'))),
            qq.allowedUsers?.length > 0 && h('details', null,
              h('summary', null, '已授权账号（' + qq.allowedUsers.length + '）'),
              h('ul', null, ...qq.allowedUsers.map(id => h('li', {key: id}, id, id === qq.ownerOpenId && ' · 与主人共享记忆')))),
            notice && h('p', {role: 'status'}, notice)));
    }
    function StatusPage({pickDirectory}) {
      const [tab, setTab] = React.useState('角色状态');
      const [data, setData] = React.useState(null);
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(true);
      const [revision, refresh] = React.useReducer(value => value + 1, 0);
      React.useEffect(() => {
        const controller = new AbortController();
        let pending = false;
        async function update() {
          if (pending) return;
          pending = true;
          setBusy(true);
          try {
            const response = await fetch('/api/ai-companion/status', {
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
              cache: 'no-store'
            });
            if (!response.ok) throw new Error('读取失败');
            const next = await response.json();
            if (!controller.signal.aborted) { setData(next); setError(''); }
          } catch {
            if (!controller.signal.aborted) setError('无法读取角色状态，请确认 AI伙伴插件已启用后重试。');
          } finally {
            pending = false;
            if (!controller.signal.aborted) setBusy(false);
          }
        }
        void update();
        const timer = setInterval(update, 5000);
        return () => { controller.abort(); clearInterval(timer); };
      }, [revision]);
      const secondary = {color: 'var(--dsw-alias-label-secondary, #888)', fontSize: 13};
      const state = data?.state;
      const metrics = state ? [
        ['心情', state.mood.toFixed(2), '-1 ～ 1'],
        ['精力', state.energy.toFixed(1), '/ 100'],
        ['信任度', state.trust.toFixed(1), '/ 100'],
        ['模拟心率', String(state.bpm), 'bpm']
      ] : [];
      return h('section', {style: {padding: 24, maxWidth: 760, color: 'inherit'}},
        h('div', {style: {display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16}},
          h('h2', {style: {fontSize: 20, margin: 0}}, 'AI伙伴'),
          h('button', {type: 'button', disabled: busy, onClick: refresh,
            style: {padding: '6px 14px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2, #8886)',
              background: 'transparent', color: 'inherit', cursor: 'pointer'}}, busy ? '刷新中…' : '刷新')),
        h('nav', {'aria-label': 'AI伙伴功能', style: {display: 'flex', gap: 6, marginTop: 18, borderBottom: '1px solid var(--dsw-alias-border-l2, #8884)'}},
          ...['角色状态', 'QQ Bot'].map(label => h('button', {key: label, type: 'button', 'aria-pressed': tab === label,
            onClick: () => setTab(label), style: {padding: '8px 16px', cursor: 'pointer', color: 'inherit', background: 'transparent',
              border: 0, borderBottom: tab === label ? '2px solid currentColor' : '2px solid transparent', fontWeight: tab === label ? 600 : 400}}, label))),
        error && h('p', {role: 'alert'}, error),
        !data && !error && h('p', {role: 'status', style: secondary}, '正在读取角色状态…'),
        tab === 'QQ Bot' && data && (data.qq ? h(QQPanel, {qq: data.qq, refresh, pickDirectory}) : h('p', null, '需要 DSH 主人权限才能管理 QQ Bot。')),
        tab === '角色状态' && data && h(React.Fragment, null,
          h('h3', {style: {fontSize: 16, marginTop: 28}}, data.name),
          error && h('p', {style: secondary}, '以下显示上次读取的状态'),
          h('dl', {style: {display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12}},
            ...metrics.map(([label, value, unit]) => h('div', {key: label,
              style: {padding: 16, borderRadius: 12, border: '1px solid var(--dsw-alias-border-l2, #8884)'}},
              h('dt', {style: secondary}, label),
              h('dd', {style: {margin: '12px 0 0', fontSize: 24, fontVariantNumeric: 'tabular-nums'}},
                value, h('span', {style: {...secondary, marginLeft: 6}}, unit))))),
          h('p', {style: secondary}, '数值由角色规则模拟，每 5 秒自动刷新。')));
    }
    function apply(ctx) {
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section', id: 'ai-companion', order: 80, label: () => 'AI伙伴',
        inject: () => ({pickDirectory: ctx.get?.('uiWorkspace') ? () => ctx.get('uiWorkspace').pickDirectory() : undefined})
      }, StatusPage));
    }
    return {inject: ['slots'], apply};
  }
});
