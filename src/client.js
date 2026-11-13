window.__ModuleLoader__.load({
  id: 'dsh-ai-companion',
  factory: require => {
    const React = require('react');
    const h = React.createElement;
    const connectionLabels = {connecting: '连接中', connected: '已连接', reconnecting: '重新连接中',
      disconnected: '已断开', failed: '连接失败'};
    function QQPanel({qq, refresh}) {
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
    function StatusPage() {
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
        tab === 'QQ Bot' && data && (data.qq ? h(QQPanel, {qq: data.qq, refresh}) : h('p', null, '需要 DSH 主人权限才能管理 QQ Bot。')),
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
        name: 'settings.section', id: 'ai-companion', order: 80, label: () => 'AI伙伴'
      }, StatusPage));
    }
    return {inject: ['slots'], apply};
  }
});
