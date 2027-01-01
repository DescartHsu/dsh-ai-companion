window.__ModuleLoader__.load({
  id: 'dsh-ai-companion',
  factory: require => {
    const React = require('react');
    const h = React.createElement;
    const styles = `
      .ac-settings {
        --ac-surface: var(--dsw-alias-bg-layer-1, Canvas);
        --ac-ink: var(--dsw-alias-label-primary, CanvasText);
        --ac-muted: var(--dsw-alias-label-secondary, color-mix(in srgb, var(--ac-ink) 68%, var(--ac-surface)));
        --ac-line: var(--dsw-alias-border-l2, color-mix(in srgb, var(--ac-ink) 18%, var(--ac-surface)));
        --ac-wash: color-mix(in srgb, var(--ac-surface) 94%, var(--ac-ink));
        box-sizing: border-box; container-type: inline-size; width: 100%; max-width: 880px;
        margin-inline: auto; padding: clamp(14px, 3vw, 30px); color: var(--ac-ink); font: inherit;
      }
      .ac-settings *, .ac-settings *::before, .ac-settings *::after { box-sizing: border-box; }
      .ac-settings button, .ac-settings input, .ac-settings select { font: inherit; }
      .ac-settings button { cursor: pointer; }
      .ac-settings :is(button,select,input,summary):focus-visible { outline: 3px solid #338ce2; outline-offset: 3px; }
      .ac-tabs { display: inline-flex; flex-wrap: wrap; gap: 4px; margin: 16px 0; padding: 4px; background: var(--ac-wash); border-radius: 12px; }
      .ac-tabs button { border: 0; color: var(--ac-muted); background: transparent; border-radius: 9px; padding: 7px 18px; font-size: 14px; }
      .ac-tabs button[aria-pressed=true] { background: var(--ac-surface); color: var(--ac-ink); font-weight: 650; box-shadow: 0 1px 5px #0002; }
      .ac-qq { display: grid; gap: 14px; font-size: 14px; line-height: 1.55; }
      .ac-qq h3, .ac-qq p { margin: 0; }
      .ac-qq button { min-height: 34px; padding: 6px 13px; border: 1px solid var(--ac-line); border-radius: 8px; background: var(--ac-surface); color: var(--ac-ink); font-size: 13px; font-weight: 550; }
      .ac-qq button:hover:not(:disabled) { filter: brightness(.94); }
      .ac-qq button:disabled { opacity: .55; cursor: default; }
      .ac-hero { position: relative; isolation: isolate; overflow: hidden; display: grid; gap: 6px; padding: 22px 24px;
        border-radius: 17px; color: #f1f8ff; background: linear-gradient(112deg,#152e4b,#1f4861 70%,#29656a); }
      .ac-hero::after { content: ''; position: absolute; inset: 0; z-index: -1; pointer-events: none;
        background: repeating-radial-gradient(circle at 97% 18%,transparent 0 19px,#c4fff51a 20px,transparent 21px 40px);
        mask-image: linear-gradient(90deg, transparent 42%, black); }
      .ac-hero-top,.ac-section-head,.ac-form-foot,.ac-actions { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; }
      .ac-hero h3 { color:inherit; font-size:24px; font-weight:650; letter-spacing:.01em; }
      .ac-hero p { color:#d3e7f1; }
      .ac-chat-icon { width:36px; height:36px; border-radius:11px; background:#ffffff1b; display:grid; place-items:center; border:1px solid #ffffff36; }
      .ac-chat-icon i { display:block; position:relative; width:19px; height:14px; border-radius:5px; background:#d9f8ff; }
      .ac-chat-icon i::after { content:''; position:absolute; bottom:-3px; left:4px; border:4px solid transparent; border-left-color:#d9f8ff; }
      .ac-chat-icon i::before { content:''; position:absolute; top:6px; left:4px; width:3px; height:3px; border-radius:50%; background:#2f556d; box-shadow:5px 0 #2f556d,10px 0 #2f556d; }
      .ac-status { display:inline-flex; align-items:center; gap:7px; color:#fff; background:#142f43; border:1px solid #ffffff45; border-radius:99px; padding:4px 11px; font-size:12px; }
      .ac-status::before { content:''; width:7px; height:7px; border-radius:50%; background:#c6d4de; }
      .ac-status[data-state=connected]::before { background:#6de0b3; }
      .ac-status:is([data-state=connecting],[data-state=reconnecting])::before { background:#ffce7a; }
      .ac-status[data-state=failed]::before { background:#ff9997; }
      .ac-actions { justify-content:flex-start; margin-top:10px; }
      .ac-hero button { color:white; background:#203d52; border-color:#ffffff50; }
      .ac-hero .ac-scan { color:#173848; background:#def8f3; border-color:transparent; }
      .ac-disconnect { margin-inline-start:auto; }
      .ac-card { min-width:0; margin:0; background:var(--ac-surface); border:1px solid var(--ac-line); border-radius:16px; padding:20px 22px; }
      .ac-card h3 { font-size:17px; font-weight:650; color:var(--ac-ink); }
      .ac-section-head { margin-bottom:14px; }
      .ac-card .ac-link { min-height:28px; padding:2px 8px; color:var(--ac-muted); background:transparent; }
      .ac-fields,.ac-manual { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:14px 18px; }
      .ac-manual h3 { grid-column:1/-1; } .ac-manual button { justify-self:start; }
      .ac-field { display:grid; align-content:start; min-width:0; gap:6px; font-size:13px; font-weight:550; }
      .ac-field :is(input,select) { width:100%; min-width:0; height:39px; padding:0 10px; border:1px solid var(--ac-line); border-radius:8px; background:var(--ac-wash); color:var(--ac-ink); font-size:14px; font-weight:400; text-overflow:ellipsis; }
      .ac-form-foot { border-top:1px solid var(--ac-line); margin-top:18px; padding-top:14px; }
      .ac-qq small,.ac-qq .ac-hint { display:block; color:var(--ac-muted); font-size:13px; }
      .ac-qq .ac-primary,.ac-manual button[type=submit] { background:#215a65; border-color:transparent; color:white; }
      .ac-command { display:block; overflow-wrap:anywhere; margin:8px 0; padding:10px 12px; border-radius:8px; background:var(--ac-wash); user-select:all; }
      .ac-account { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; padding:12px 0; }
      .ac-account p { flex-basis:100%; overflow-wrap:anywhere; }
      .ac-check { display:flex; align-items:center; gap:9px; cursor:pointer; } .ac-check input { width:17px; height:17px; accent-color:#23717a; }
      .ac-qq details { margin-top:12px; padding-top:12px; border-top:1px solid var(--ac-line); overflow-wrap:anywhere; }
      .ac-qq summary { cursor:pointer; } .ac-scan-panel { display:grid; justify-items:center; gap:12px; text-align:center; }
      .ac-scan-panel img { max-width:100%; height:auto; border:1px solid var(--ac-line); border-radius:10px; }
      .ac-qq [role=alert] { border-inline-start:3px solid #d67e3b; padding:8px 12px; background:var(--ac-surface); }
      .ac-profile { display:grid; grid-template-columns:minmax(0,.9fr) minmax(0,1fr); align-items:center;
        gap:clamp(18px,3vw,34px); padding:14px; border-radius:20px; border:1px solid var(--ac-line); background:var(--ac-surface); }
      .ac-profile img { display:block; width:100%; height:auto; aspect-ratio:4/5; object-fit:contain; border-radius:13px; background:#8caaa5; }
      .ac-profile-info { min-width:0; padding:8px 12px 8px 0; }
      .ac-profile-info h3 { margin:0 0 18px; font-size:clamp(22px,3vw,32px); overflow-wrap:anywhere; }
      .ac-profile-name { display:flex; flex-wrap:wrap; align-items:baseline; gap:8px 12px; margin-bottom:14px; }
      .ac-profile-name h3 { margin:0; }
      .ac-profile-name button { background:var(--ac-wash); color:var(--ac-ink); border:1px solid var(--ac-line); border-radius:8px; padding:5px 10px; }
      .ac-profile-name input { min-width:0; width:100%; }
      .ac-metrics { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px; margin:0; }
      .ac-metrics > div { border:1px solid var(--ac-line); border-radius:12px; padding:12px; }
      .ac-metrics dd { margin:8px 0 0; font-size:22px; font-variant-numeric:tabular-nums; }
      .ac-metrics dd span { white-space:nowrap; }
      @container (max-width:560px) {
        .ac-profile { grid-template-columns:minmax(0,1fr); gap:8px; }
        .ac-profile img { width:auto; max-width:100%; height:auto; max-height:320px; margin:auto; }
        .ac-profile-info { padding:6px; }
      }
      @container (max-width:480px) {
        .ac-fields,.ac-manual { grid-template-columns:minmax(0,1fr); }
        .ac-card,.ac-hero { padding:16px; } .ac-disconnect { margin-inline-start:0; }
        .ac-form-foot { align-items:start; }
        .ac-actions { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
      }
    `;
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
      const [picking, setPicking] = React.useState(false);
      const [pickerNotice, setPickerNotice] = React.useState('');
      const [catalog, setCatalog] = React.useState(null);
      const [notice, setNotice] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [revision, reload] = React.useReducer(n => n + 1, 0);
      React.useEffect(() => {
        if (!qq.harnessAvailable) return;
        const controller = new AbortController();
        setCatalog(null);
        qqAction({action:'catalog',accountId:qq.accountId}, controller.signal).then(value => {
          if (!controller.signal.aborted) setCatalog(value);
        }).catch(() => { if (!controller.signal.aborted) setNotice('无法读取 DSH 列表，请刷新重试。'); });
        return () => controller.abort();
      }, [qq.harnessAvailable, revision]);
      async function submit(event) {
        event.preventDefault();
        setBusy(true);
        try {
          const [provider, id] = model ? JSON.parse(model) : [];
          const value = await qqAction({action: 'routing', accountId:qq.accountId, appId: qq.appId, mode, workspaceId: workspace,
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
      return h('form', {className: 'ac-card', onSubmit: submit, 'aria-label': 'QQ 会话设置'},
        h('header', {className: 'ac-section-head'}, h('h3', null, '会话设置'),
          qq.harnessAvailable && h('button', {type: 'button', className: 'ac-link', onClick: reload}, '刷新列表')),
        h('div', {className: 'ac-fields'},
        h('label', {className: 'ac-field'}, '回复方式', h('select', {value: mode, onChange: e => setMode(e.target.value)},
          h('option', {value: 'companion'}, 'AI伙伴配置文件中的模型'),
          h('option', {value: 'dsh', disabled: !qq.harnessAvailable}, qq.harnessAvailable ? 'DSH 工作区与模型' : 'DSH 会话服务未就绪'))),
        (qq.harnessAvailable || mode === 'dsh') && h(React.Fragment, null,
          h('label', {className: 'ac-field'}, '工作区', h('select', {value: workspace, disabled:picking, onChange: e => {setPickerNotice(''); setWorkspace(e.target.value); setMode('dsh');}},
            h('option', {value: ''}, 'AI伙伴专用目录'),
            workspace && workspace !== '@directory' && !catalog?.workspaces.some(w => w.id === workspace) && h('option', {value: workspace}, '已保存的工作区（列表中未找到）'),
            ...(catalog?.workspaces || []).map(w => h('option', {key: w.id, value: w.id}, w.title + ' · ' + w.path)),
            h('option', {value: '@directory'}, '选择其他目录…'))),
          workspace === '@directory' && h('div', {className: 'ac-field'},
            h('label', {className:'ac-field'}, '目录路径', h('input', {required: true, value: path, disabled:picking,
              placeholder: '输入工作区绝对路径', onChange: e => {setPath(e.target.value); setPickerNotice('');}})),
            pickDirectory && h('button', {type: 'button', disabled:picking, onClick: async () => {
              setPicking(true);
              setPickerNotice('');
              try {
                const dir = await pickDirectory();
                if (dir) setPath(dir);
                else setPickerNotice('已取消选择。');
              } catch { setPickerNotice('目录选择器未能打开，请重试或手动输入绝对路径。'); }
              finally { setPicking(false); }
            }}, picking ? '正在选择目录…' : '浏览目录'),
            (pickerNotice || !pickDirectory) && h('small', {role:'status'}, pickerNotice || '当前客户端不支持浏览目录，请手动输入绝对路径。')),
          h('label', {className: 'ac-field'}, '模型', h('select', {value: model, onChange: e => {setModel(e.target.value); setMode('dsh');}},
            h('option', {value: ''}, '跟随 DSH 默认模型'),
            model && !catalog?.models.some(m => encode(m) === model) && h('option', {value: model}, JSON.parse(model).join(' / ')),
            ...(catalog?.models || []).map(m => h('option', {key: encode(m), value: encode(m)}, m.label)))),
          (catalog?.presets?.length > 0 || preset) && h('label', {className: 'ac-field'}, '智能体预设', h('select', {value:preset, onChange:e=>{setPreset(e.target.value); setMode('dsh');}},
            h('option', {value:''}, '跟随 DSH 默认预设'),
            ...(catalog?.presets || []).map(p => h('option', {key:p.id, value:p.id}, p.label)))),
          )),
        h('footer', {className: 'ac-form-foot'},
          h('small', null, mode === 'dsh' ? '已授权账号可调用此工作区中的会话工具。' : '使用 AI伙伴配置文件中的模型回复。'),
          h('button', {type: 'submit', className: 'ac-primary', disabled: busy || picking || (mode === 'dsh' && (!catalog || !qq.harnessAvailable))}, '保存会话设置')),
        notice && h('p', {role: 'status'}, notice));
    }
    function ScheduleStatus({qq, refresh}) {
      const [tasks,setTasks] = React.useState(null);
      const [id,setId] = React.useState('');
      const [recipient,setRecipient] = React.useState('');
      const [message,setMessage] = React.useState('');
      const [busy,setBusy] = React.useState(false);
      const selected = tasks?.find(task => task.id === id);
      const history = (qq.pushHistory ?? (qq.lastPush ? [qq.lastPush] : [])).filter(entry => entry.kind !== 'desktop');
      const taskRecord = history.find(entry => entry.taskIds?.includes(id));
      async function request(action) {
        setBusy(true);
        setMessage('');
        try {
          const res = await fetch('/api/ai-companion/qq',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({action,accountId:qq.accountId,appId:qq.appId,id,openId:recipient})});
          const result = await res.json();
          if (!res.ok) throw new Error(result.error || '无法读取任务状态。');
          if (action === 'inspectSchedules') {
            setTasks(result.tasks);
            setId(result.tasks.some(task => task.id === id) ? id : result.tasks[0]?.id || '');
            if (result.catalogError) setMessage('DSH 任务目录暂时读取失败，当前仅显示插件已知的任务。');
          } else {
            setTasks(tasks.map(task => task.id === id ? {...task,openId:recipient} : task));
            setMessage('已保存。可在 DSH 对这项任务点「立即运行」验证。');
            refresh();
          }
        } catch (error) { setMessage(error.message || '无法连接设置服务。'); }
        finally { setBusy(false); }
      }
      return h('section',{className:'ac-card','aria-label':'QQ 主动推送'},
        h('h3',null,'定时任务推送状态'),
        qq.canAskTask && h('p',null,'引用一条任务报告即可在对应 DSH 会话中追问。继续追问请引用它的新答复，不引用则回到普通私聊。'),
        qq.mode === 'disabled' && h('p',null,'QQ 机器人未启用。'),
        !qq.scheduleAvailable && h('p',null,'DSH 任务列表暂不可用，仍会记录收到的定时任务事件。'),
        qq.canEditReport && h('p',null,'在 QQ 私聊引用最近 7 天的单项任务报告或确认消息，回复「法定节假日也不要提醒我」「改到 15:30」或「暂停提醒」可修改原任务。'),
        qq.canRerunReport && h('p',null,'引用单项任务报告，回复「补跑一下」可重新执行原任务。'),
        !qq.harness && h('p',null,'选择「DSH 工作区与模型」后即可在 QQ 私聊创建定时任务。'),
        h('p',{role:'status'}, history.length ? '最近记录 · ' + history[0].status : '尚无推送记录。可检查已有任务的 DSH 触发时间和 QQ 收件人。'),
        history.length > 0 && h('details',null,h('summary',null,'查看推送记录'),
          h('ul',null,...history.map((entry,index) => h('li',{key:index},
            new Date(entry.time).toLocaleString() + ' · ' + (entry.taskIds?.join('、') || '定时任务') + ' · ' + entry.status)))),
        qq.historyError && h('p',{role:'alert'},'记录暂时只能在本次运行中查看，请检查插件数据目录的写入权限。'),
        qq.appId && h('button',{type:'button',disabled:busy,onClick:()=>request('inspectSchedules')},'检查已有任务'),
        tasks?.length === 0 && h('p',null,'目前没有可查看的任务。'),
        tasks?.length > 0 && h(React.Fragment,null,
          h('label',{className:'ac-field'},'任务',h('select',{value:id,onChange:e=>{setId(e.target.value);setMessage('');}},
            ...tasks.map(task=>h('option',{key:task.id,value:task.id},task.title)))),
          selected && h('p',null,(selected.deliveredAt ? 'DSH 最近触发 · ' + new Date(selected.deliveredAt).toLocaleString() : '没有可查的 DSH 触发时间') +
            (selected.next ? ' · 下次计划 ' + new Date(selected.next).toLocaleString() : '')),
          selected && h('p',null,selected.openId ? '已绑定 QQ 收件人 · ' + selected.openId +
            (qq.allowedUsers?.includes(selected.openId) ? '' : '（此账号尚未授权）') : '此任务尚未绑定 QQ 收件人。'),
          selected && h('p',null,taskRecord ? '该任务最近记录 · ' + new Date(taskRecord.time).toLocaleString() + ' · ' + taskRecord.status : '该任务尚无 QQ 推送记录。'),
          selected && !selected.openId && qq.mode === 'official' && h(React.Fragment,null,
            h('label',{className:'ac-field'},'QQ 收件人',h('select',{value:recipient,onChange:e=>setRecipient(e.target.value)},
              h('option',{value:''},'选择已授权账号'),...(qq.allowedUsers ?? []).map(user=>h('option',{value:user,key:user},user)))),
            h('button',{type:'button',disabled:busy || !recipient,onClick:()=>request('repairSchedule')},'绑定此任务'))),
        message && h('p',{role:'status'},message));
    }
    function QQPanel({qq, refresh, pickDirectory}) {
      const [appId, setAppId] = React.useState(null);
      const [secret, setSecret] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [notice, setNotice] = React.useState('');
      const [shareOwner, setShareOwner] = React.useState(false);
      const [manual, setManual] = React.useState(false);
      const [label, setLabel] = React.useState(null);
      const currentId = appId ?? qq.appId;
      const lastDesktopPush = qq.pushHistory?.find(entry => entry.kind === 'desktop');
      async function save(input) {
        setBusy(true);
        setNotice('');
        try {
          const res = await fetch('/api/ai-companion/qq', {method: 'POST',
            headers: {'Content-Type': 'application/json'}, body: JSON.stringify({...input,accountId:qq.accountId})});
          const result = await res.json();
          if (!res.ok) throw new Error(result.error || '保存失败。');
          if (input.action === 'rename') setLabel(null);
          if (['authorize','connect','disconnect'].includes(input.action)) {
            setSecret('');
            setAppId(null);
            setShareOwner(false);
          }
          if (input.action === 'connect') setManual(false);
          const messages = {authorize: '账号已授权。', disconnect: '连接已关闭。', connect: '配置已保存，正在连接。',
            desktopRecipient: input.openId ? '桌面任务推送已开启。' : '桌面任务推送已关闭。',rename:'机器人备注已保存。'};
          setNotice(messages[input.action] || '');
          refresh();
        } catch (err) { setNotice(err.message || '无法连接设置服务。'); }
        finally { setBusy(false); }
      }
      const priorSecret = qq.hasSecret && (!qq.appId || currentId === qq.appId);
      const scanning = qq.scan && qq.scan.phase !== 'failed';
      return h('section', {className: 'ac-qq', 'aria-label': 'QQ Bot 设置'},
        qq.mode === 'onebot' ? h('p', {className: 'ac-card'}, '当前使用 OneBot 11，本机配置中可管理此连接。') :
          h(React.Fragment, null,
            h('header', {className: 'ac-hero'},
              h('div', {className: 'ac-hero-top'}, h('span', {className: 'ac-chat-icon', 'aria-hidden': true}, h('i')),
                h('span', {className: 'ac-status', 'data-state': qq.connection, role: 'status'}, connectionLabels[qq.connection] || '未连接')),
              h('h3', null, qq.label || 'QQ 机器人'),
              h('p', null, qq.appId ? h('code', null, 'AppID · ' + qq.appId) : '使用手机 QQ 扫码，或填写机器人凭据完成接入。'),
              h('div', {className: 'ac-actions'},
                h('button', {type: 'button', className: 'ac-scan', disabled: busy || scanning, onClick: () => {setManual(false); void save({action: 'scan'});}}, '扫码接入'),
                h('button', {type: 'button', disabled: busy || scanning, 'aria-expanded': manual, onClick: () => setManual(!manual)}, manual ? '收起凭据' : '手动接入'),
                qq.appId && qq.hasSecret && h('button', {type: 'button', disabled: busy, onClick: () => save({action: 'connect', appId: qq.appId})}, '重新连接'),
                qq.mode === 'official' && h('button', {type: 'button', className: 'ac-disconnect', disabled: busy, onClick: () => save({action: 'disconnect'})}, '断开连接'))),
            qq.mode === 'official' && h('section', {className: 'ac-card', 'aria-label': '私聊收发'},
              h('header', {className: 'ac-section-head'}, h('h3', null, '私聊收发')),
              h('p', {role: 'status'}, qq.lastMessage
                ? ['最近私聊', new Date(qq.lastMessage.receivedAt).toLocaleTimeString(), qq.lastMessage.quoteStatus,
                    qq.lastMessage.status].filter(Boolean).join(' · ')
                : '本次连接尚未收到私聊。'),
              h('p', {className: 'ac-hint'}, '用已授权的 QQ 私聊发送 /ping，机器人会直接回复「QQ 收发正常」。')),
            qq.gatewayError && h('p', {role: 'alert'}, qq.gatewayError),
            qq.lastError && qq.lastError !== qq.gatewayError && h('p', {role: 'alert'}, qq.lastError),
            qq.accountId && h('form',{className:'ac-card',onSubmit:e=>{
              e.preventDefault(); void save({action:'rename',label:label ?? qq.label ?? ''});
            }},h('label',{className:'ac-field'},'机器人备注',h('input',{value:label ?? qq.label ?? '',maxLength:48,
              placeholder:'例如：天气助手',onChange:e=>setLabel(e.target.value)})),
              h('button',{type:'submit',disabled:busy || label === null},'保存备注')),
            qq.scan && h('div', {className: 'ac-card ac-scan-panel', 'aria-live': 'polite'},
              h('p', null, qq.scan.error || {loading: '正在获取二维码…', waiting: '用手机 QQ 扫码并在腾讯页面确认绑定。', select:'选择要接入的 AppID', connecting: '正在连接机器人…', failed: '扫码接入未完成，可重新发起。'}[qq.scan.phase]),
              qq.scan.phase === 'select' && qq.scan.appIds.map(id=>h('button',{key:id,type:'button',disabled:busy,
                onClick:()=>save({action:'selectScanned',appId:id})},id)),
              qq.scan.image && h('img', {src: qq.scan.image, width: 220, height: 220, alt: 'QQ 机器人绑定二维码'}),
              scanning && h('p', null, h('button', {type: 'button', disabled: busy, onClick: () => save({action: 'cancelScan'})}, '取消扫码'))),
            manual && h('form', {className: 'ac-card ac-manual', onSubmit: event => {
              event.preventDefault();
              void save({action: 'connect', appId: currentId.trim(), appSecret: secret});
            }},
              h('h3', null, '机器人凭据'),
              h('label', {className: 'ac-field'}, 'AppID', h('input', {required: true, value: currentId, readOnly:Boolean(qq.accountId && qq.appId), pattern: '[0-9]+', inputMode: 'numeric',
                onChange: event => setAppId(event.target.value)})),
              h('label', {className: 'ac-field'}, 'AppSecret', h('input', {type: 'password', required: !priorSecret, autoComplete: 'new-password',
                placeholder: priorSecret ? '留空使用已有密钥' : '输入 QQ 开放平台提供的密钥',
                value: secret, onChange: event => setSecret(event.target.value)})),
              h('button', {type: 'submit', disabled: busy}, '保存并连接')),
            qq.mode === 'official' && h('section', {className:'ac-card', 'aria-label':'接管 DSH 消息'},
              h('h3',null,'接管 DSH 消息'),
              h('p',null,'将各工作区中由你发起的桌面任务的最终文字推送到 QQ。已绑定的定时任务沿用原收件人。'),
              h('label',{className:'ac-field'},'桌面任务收件人',h('select',{
                value:qq.desktopRecipient || '', disabled:busy,
                onChange:e=>save({action:'desktopRecipient',appId:qq.appId,openId:e.target.value})
              },h('option',{value:''},'关闭推送'),...(qq.allowedUsers ?? []).map(id=>h('option',{key:id,value:id},id)))),
              !qq.allowedUsers?.length && h('p',{className:'ac-hint'},'先在下方「账号与权限」配对并授权你的 QQ。'),
              lastDesktopPush && h('p',{role:'status'},'最近一次桌面推送 · ' +
                new Date(lastDesktopPush.time).toLocaleString() + ' · ' + lastDesktopPush.status)),
            h(ScheduleStatus, {key:'push-'+qq.appId, qq, refresh}),
            h(ConversationSettings, {key: qq.appId, qq, refresh, pickDirectory}),
              qq.schedulePush && h('button',{type:'button',disabled:busy,onClick:()=>save({
                action:'schedulePush',appId:qq.appId,taskIds:[]
              })},'关闭旧版手动推送'),
            (qq.connection === 'connected' || qq.allowedUsers?.length > 0) && h('section', {className: 'ac-card'},
              h('header', {className: 'ac-section-head'}, h('h3', null, '账号与权限')),
              qq.connection === 'connected' && h(React.Fragment, null,
                h('p', {className: 'ac-hint'}, '用手机 QQ 私聊机器人，发送配对命令。'),
                h('code', {className: 'ac-command'}, '/pair ' + qq.pairingCode),
                qq.pairedOpenId && h('div', {className: 'ac-account'},
                  h('p', null, '配对账号 ', h('code', null, qq.pairedOpenId)),
                  h('label', {className: 'ac-check'}, h('input', {type: 'checkbox', checked: shareOwner, onChange: e => setShareOwner(e.target.checked)}),
                    h('span', null, '与桌面主人共享记忆', h('small', null, '仅在绑定自己的 QQ 时勾选。'))),
                  h('button', {type: 'button', className: 'ac-primary', disabled: busy,
                    onClick: () => save({action: 'authorize', openId: qq.pairedOpenId, shareOwner})}, '授权此账号'))),
              qq.allowedUsers?.length > 0 && h('details', null,
                h('summary', null, '已授权账号（' + qq.allowedUsers.length + '）'),
                h('ul', null, ...qq.allowedUsers.map(id => h('li', {key: id}, id, id === qq.ownerOpenId && ' · 与主人共享记忆'))))),
            notice && h('p', {role: 'status'}, notice)));
    }
    function ImageSettings({settings, refresh, accountId}) {
      const [draft, setDraft] = React.useState(null);
      const [key, setKey] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [notice, setNotice] = React.useState('');
      const value = draft ?? settings;
      function change(field, update) {
        setDraft({...value, [field]:update});
        setNotice('');
      }
      async function save(event) {
        event.preventDefault();
        setBusy(true);
        setNotice('');
        try {
          const res = await fetch('/api/ai-companion/images', {method:'POST', headers:{'Content-Type':'application/json'},
            body:JSON.stringify({accountId, enabled:value.enabled, endpoint:value.endpoint, model:value.model, apiKey:key})});
          const saved = await res.json();
          if (!res.ok) throw new Error(saved.error || '保存失败，请重试。');
          setDraft(saved);
          setKey('');
          setNotice(saved.enabled ? '已启用，可在 QQ 私聊发送画图请求。' : '生图已停用。');
          refresh();
        } catch (error) { setNotice(error.message || '保存失败，请重试。'); }
        finally { setBusy(false); }
      }
      return h('section', {className:'ac-qq'},
        h('form', {className:'ac-card', 'aria-label':'生图设置', onSubmit:save},
          h('header', {className:'ac-section-head'}, h('h3', null, '生图 API'),
            h('label', {className:'ac-check'}, h('input', {type:'checkbox', checked:value.enabled, disabled:busy,
              onChange:e=>change('enabled',e.target.checked)}), '启用 QQ 生图')),
          h('div', {className:'ac-fields'},
            h('label', {className:'ac-field', style:{gridColumn:'1 / -1'}}, 'API 地址', h('input', {type:'url', required:value.enabled,
              placeholder:'https://你的服务地址/v1/images/generations', value:value.endpoint, disabled:busy,
              onChange:e=>change('endpoint',e.target.value)})),
            h('label', {className:'ac-field'}, '生图模型', h('input', {required:value.enabled, value:value.model, disabled:busy,
              placeholder:'填写服务商提供的模型 ID', onChange:e=>change('model',e.target.value)})),
            h('label', {className:'ac-field'}, 'API Key', h('input', {type:'password', autoComplete:'new-password', value:key, disabled:busy,
              placeholder:value.hasKey && value.endpoint === settings.endpoint ? '已保存，留空沿用' : '填写密钥，本机免密服务可留空',
              onChange:e=>{setKey(e.target.value); setNotice('');}}))),
          h('footer', {className:'ac-form-foot'}, h('small', null, '使用兼容 OpenAI Images 的接口。'),
            h('button', {type:'submit', className:'ac-primary', disabled:busy}, busy ? '保存中…' : '保存生图设置')),
          notice && h('p', {role:'status'}, notice)),
        h('section', {className:'ac-card'}, h('h3', null, '在 QQ 中画图'),
          h('p', null, '可以说「自拍，背景是海边」或「/draw 月光下的白猫」。接着问「图呢？」可以取图，说「换成水彩风格」可以按上一张的描述再画。')));
    }
    function VoiceSettings({settings, refresh, qq}) {
      const [draft, setDraft] = React.useState(null);
      const [notice, setNotice] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [audio, setAudio] = React.useState('');
      const value = draft ?? settings;
      function change(field, next) { setDraft({...value, [field]:next}); setNotice(''); setAudio(''); }
      function field(key, label, placeholder, type = 'text', required = false) {
        return h('label', {className:'ac-field'}, label, h('input', {type, required, placeholder,
          autoComplete:type === 'password' ? 'new-password' : undefined, disabled:busy, value:value[key] ?? '',
          onChange:e => change(key,e.target.value)}));
      }
      async function save(event, preview = false) {
        event.preventDefault();
        setBusy(true);
        setNotice('');
        setAudio('');
        try {
          const res = await fetch('/api/ai-companion/voice', {method:'POST', headers:{'Content-Type':'application/json'},
            body:JSON.stringify({...value, accountId:qq?.accountId, apiKey:value.apiKey || '', asrKey:value.asrKey || ''})});
          const next = await res.json();
          if (!res.ok) throw new Error(next.error || '语音设置未保存。');
          setDraft(next);
          setNotice('语音设置已保存，下条私聊消息生效。');
          refresh();
          if (preview) {
            setNotice('设置已保存，正在调用语音服务并测试 QQ 音频转换…');
            const response = await fetch('/api/ai-companion/voice/test', {method:'POST',
              headers:{'Content-Type':'application/json'}, body:JSON.stringify({accountId:qq?.accountId}), signal:AbortSignal.timeout(90000)});
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || '试听失败，请查看下方语音状态。');
            setAudio(result.audio);
            setNotice('语音合成和格式转换成功，点击播放试听。QQ 送达结果见下方最近私聊。');
            refresh();
          }
        } catch (error) { setNotice(error.message || '语音设置未保存。'); }
        finally { setBusy(false); }
      }
      const spoken = value.mode !== 'text';
      const fish = value.provider === 'fish';
      return h('form', {className:'ac-qq', 'aria-label':'QQ 语音设置',
        onSubmit:event=>save(event,event.nativeEvent?.submitter?.value === 'preview')},
        h('section', {className:'ac-card'}, h('h3', null, 'QQ 语音回复'),
          h('label', {className:'ac-field'}, '回复方式', h('select', {value:value.mode, disabled:busy,
            onChange:e=>change('mode',e.target.value)},
            ...[['follow','跟随来信（语音回语音，文字回文字）'], ['text','仅文字'], ['voice','仅语音'], ['both','文字＋语音']]
              .map(([id,label])=>h('option',{key:id,value:id},label))))),
        h('section', {className:'ac-card'}, h('h3', null, '语音合成'),
          h('label', {className:'ac-field'}, 'TTS 服务类型', h('select', {value:value.provider ?? 'openai', disabled:busy,
            onChange:e=>change('provider',e.target.value)},
            h('option',{value:'openai'},'OpenAI 兼容'),
            h('option',{value:'fish'},'Fish Audio'))),
          h('p', null, '填写完整的 TTS 请求地址，保存后按该地址调用。'),
          fish && h('p', null, 'Fish Audio 官方地址为 https://api.fish.audio/v1/tts。音色填写声音详情页的 reference_id。'),
          h('div', {className:'ac-fields'},
            field('endpoint','TTS 服务地址',fish ? 'https://api.fish.audio/v1/tts' : 'https://服务地址/v1/audio/speech','url',spoken),
            field('model','TTS 模型',fish ? '例如 s2-pro，按账号可用模型填写' : '填写服务商的模型 ID','text',spoken),
            field('apiKey','TTS API Key',settings.hasKey && value.endpoint === settings.endpoint ? '已保存，留空沿用' : '本机免密服务可留空','password'))),
        h('section', {className:'ac-card'}, h('h3', null, value.character + '的声音'),
          h('div', {className:'ac-fields'}, field('female',fish ? '女性角色音色 reference_id' : '女性角色音色','服务商音色 ID','text',spoken),
            field('male',fish ? '男性角色音色 reference_id' : '男性角色音色','服务商音色 ID','text',spoken)),
          h('label', {className:'ac-check'}, h('input',{type:'checkbox',checked:value.emotion, disabled:busy,
            onChange:e=>change('emotion',e.target.checked)}),'随角色心情调整语速')),
        h('section', {className:'ac-card'}, h('h3', null, '语音识别'),
          h('p', null, '优先使用 QQ 随语音附带的转写。没有转写时，或使用 OneBot 时，由下方服务识别。'),
          h('div', {className:'ac-fields'}, field('asrEndpoint','识别服务地址','https://服务地址/v1','url'),
            field('asrModel','识别模型','填写服务商的转写模型 ID'),
            field('asrKey','识别 API Key',settings.hasAsrKey && value.asrEndpoint === settings.asrEndpoint ? '已保存，留空沿用' : '本机免密服务可留空','password'))),
        h('footer', {className:'ac-form-foot'},
          h('button',{type:'submit',className:'ac-primary',disabled:busy},busy ? '处理中…' : '保存语音设置'),
          h('button',{type:'submit',value:'preview',disabled:busy},'保存并试听')),
        notice && h('p',{role:'status'},notice),
        audio && h('audio',{controls:true,src:audio,'aria-label':'角色语音试听',style:{width:'100%'}}),
        h('section',{className:'ac-card','aria-label':'语音处理状态'},h('h3',null,'语音处理状态'),
          settings.lastDelivery ? h('div',null,
            h('p',null,new Date(settings.lastDelivery.time).toLocaleTimeString() + ' · ' + settings.lastDelivery.source),
            h('p',null,(settings.lastDelivery.provider === 'fish' ? 'Fish Audio' : 'OpenAI 兼容') + ' · ' + settings.lastDelivery.model),
            h('p',null,settings.lastDelivery.status),
            settings.lastDelivery.error && h('p',{role:'alert'},settings.lastDelivery.error))
            : h('p',null,'本次启动尚未处理语音回复，可先点击「保存并试听」。'),
          qq?.lastMessage && h('p',null,'最近私聊 · ' + new Date(qq.lastMessage.receivedAt).toLocaleTimeString() +
            ' · 收到' + (qq.lastMessage.inputType || '消息') + ' · ' + qq.lastMessage.status),
          qq?.lastError && h('p',{role:'alert'},qq.lastError)));
    }
    function CharacterName({name, accountId, editable, onSaved}) {
      const [draft, setDraft] = React.useState(null);
      const [saving, setSaving] = React.useState(false);
      const [error, setError] = React.useState('');
      if (!editable || draft === null) return h('div', {className:'ac-profile-name'},
        h('h3', null, name), editable && h('button', {type:'button', onClick:() => {setDraft(name); setError('');}}, '改名'));
      async function save(event) {
        event.preventDefault();
        if (!draft.trim() || saving) return;
        setSaving(true);
        setError('');
        try {
          const response = await fetch('/api/ai-companion/name', {method:'POST',
            headers:{'Content-Type':'application/json'}, body:JSON.stringify({name:draft.trim(),accountId})});
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '名字未保存，请重试。');
          onSaved(result.name);
          setDraft(null);
        } catch (err) { setError(err.message || '名字未保存，请重试。'); }
        finally { setSaving(false); }
      }
      return h('form', {className:'ac-profile-name', onSubmit:save, 'aria-label':'修改角色名字'},
        h('label', {className:'ac-field'}, '角色名字', h('input', {required:true, autoFocus:true, maxLength:48,
          value:draft, disabled:saving, onChange:e => setDraft(e.target.value)})),
        h('button', {type:'submit', disabled:saving || !draft.trim()}, saving ? '保存中…' : '保存名字'),
        h('button', {type:'button', disabled:saving, onClick:() => setDraft(null)}, '取消'),
        error && h('span', {role:'alert'}, error));
    }
    const stateFields = [
      {key:'mood',label:'心情',min:-1,max:1,step:0.01},
      {key:'energy',label:'精力',min:0,max:100,step:0.1},
      {key:'trust',label:'信任度',min:0,max:100,step:0.1},
      {key:'bpm',label:'模拟心率',min:40,max:200,step:1}
    ];
    function StateEditor({state,accountId,refresh}) {
      const [draft,setDraft] = React.useState(null);
      const [saving,setSaving] = React.useState(false);
      const [error,setError] = React.useState('');
      function edit() {
        setError('');
        const values = Object.fromEntries(stateFields.map(({key,step}) =>
          [key,String(Number(state[key].toFixed(step === 1 ? 0 : step === 0.1 ? 1 : 2)))]));
        setDraft({values,changes:{}});
      }
      if (!draft) return h('button',{type:'button',onClick:edit},'调整模拟状态');
      async function save(e) {
        e.preventDefault();
        setSaving(true); setError('');
        try {
          const response = await fetch('/api/ai-companion/state',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({accountId,changes:draft.changes})});
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '状态未保存。');
          setDraft(null); refresh();
        } catch (err) { setError(err.message || '状态未保存。'); }
        finally { setSaving(false); }
      }
      return h('form',{onSubmit:save,'aria-label':'调整模拟状态'},
        h('div',{className:'ac-fields'},...stateFields.map(({key,label,min,max,step})=>
          h('label',{key,className:'ac-field'},label+'（'+min+' ～ '+max+'）',h('input',{
            type:'number',min,max,step,required:true,disabled:saving,value:draft.values[key],
            onChange:e=>setDraft({values:{...draft.values,[key]:e.target.value},changes:{...draft.changes,[key]:e.target.valueAsNumber}})
          })))),
        h('div',{className:'ac-actions'},
          h('button',{type:'submit',disabled:saving || !Object.keys(draft.changes).length},'保存状态'),
          h('button',{type:'button',disabled:saving,onClick:()=>setDraft(null)},'取消')),
        error && h('p',{role:'alert'},error));
    }
    function StatusPage({pickDirectory}) {
      const [tab, setTab] = React.useState('角色状态');
      const [accountId, setAccountId] = React.useState('primary');
      const [adding, setAdding] = React.useState(false);
      const [accountError, setAccountError] = React.useState('');
      const [data, setData] = React.useState(null);
      const [savingGender, setSavingGender] = React.useState(false);
      const [genderError, setGenderError] = React.useState('');
      async function chooseGender(gender) {
        if (savingGender || role?.gender === gender) return;
        setSavingGender(true);
        setGenderError('');
        try {
          const response = await fetch('/api/ai-companion/gender', {method: 'POST',
            headers: {'Content-Type': 'application/json'}, body: JSON.stringify({gender,accountId:selected?.accountId})});
          if (!response.ok) throw new Error();
          refresh();
        } catch { setGenderError('角色选择未保存，请重试。'); }
        finally { setSavingGender(false); }
      }
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(true);
      const [revision, refresh] = React.useReducer(value => value + 1, 0);
      async function addAccount() {
        setAdding(true);
        setAccountError('');
        try {
          const result = await qqAction({action:'addAccount'});
          setAccountId(result.accountId);
          refresh();
        } catch (err) { setAccountError(err.message); }
        finally { setAdding(false); }
      }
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
      const accounts = data?.qq?.accounts;
      const selected = accounts ? accounts.find(bot=>bot.accountId === accountId) : data?.qq;
      const role = accounts ? selected?.role : data;
      const state = role?.state;
      const images = accounts ? selected?.images : data?.images;
      const voice = accounts ? selected?.voice : data?.voice;
      const metrics = state ? [
        ['心情', state.mood.toFixed(2), '-1 ～ 1'],
        ['精力', state.energy.toFixed(1), '/ 100'],
        ['信任度', state.trust.toFixed(1), '/ 100'],
        ['模拟心率', String(state.bpm), 'bpm']
      ] : [];
      return h('section', {className: 'ac-settings'},
        h('style', null, styles),
        h('div', {style: {display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16}},
          h('h2', {style: {fontSize: 20, margin: 0}}, 'AI伙伴',
            data?.version && h('small', {style:{...secondary, marginInlineStart:8, fontWeight:500}}, 'v' + data.version)),
          h('button', {type: 'button', disabled: busy, onClick: refresh,
            style: {padding: '6px 14px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2, #8886)',
              background: 'transparent', color: 'inherit', cursor: 'pointer'}}, busy ? '刷新中…' : '刷新')),
        h('nav', {'aria-label': 'AI伙伴功能', className: 'ac-tabs'},
          ...['角色状态', 'QQ Bot', '生图', '语音'].map(label => h('button', {key: label, type: 'button', 'aria-pressed': tab === label,
            onClick: () => setTab(label)}, label))),
        error && h('p', {role: 'alert'}, error),
        !data && !error && h('p', {role: 'status', style: secondary}, '正在读取角色状态…'),
        accounts && h('section',{className:'ac-qq ac-card','aria-label':'机器人管理'},
          h('label',{className:'ac-field'},'当前机器人',h('select',{value:accountId,disabled:savingGender,onChange:e=>{setAccountId(e.target.value);setGenderError('');}},
            ...accounts.map(bot=>h('option',{key:bot.accountId,value:bot.accountId},
              (bot.label || (bot.appId ? 'QQ 机器人' : '待接入机器人')) + (bot.appId ? ' · '+bot.appId : '') +
              (bot.connection ? ' · '+(connectionLabels[bot.connection] || '未连接') : ''))))),
          tab === 'QQ Bot' && h('button',{type:'button',disabled:adding,onClick:addAccount},'添加机器人'),
          accountError && h('p',{role:'alert'},accountError)),
        tab === 'QQ Bot' && data && (selected ? h(QQPanel, {key:accountId,qq:selected,refresh,pickDirectory}) : h('p', null, accounts ? '正在读取机器人设置…' : '需要 DSH 主人权限才能管理 QQ Bot。')),
        tab === '生图' && data && (images ? h(ImageSettings, {key:accountId,accountId:selected?.accountId,settings:images,refresh}) : h('p', null, '需要 DSH 主人权限才能管理生图 API。')),
        tab === '语音' && data && (voice ? h(VoiceSettings, {key:accountId+'-'+voice.character,settings:voice,refresh,qq:selected})
          : h('p', null, '需要 DSH 主人权限才能管理语音。')),
        tab === '角色状态' && role && h('div', {className: 'ac-profile',key:accountId},
          h('img', {src: role.gender === 'male' ? '/api/ai-companion/character-male.webp' : '/api/ai-companion/character.webp',
            alt: role.name + '的' + (role.gender === 'male' ? '男性' : '女性') + '角色立绘', width:800, height:1000}),
          h('div', {className: 'ac-profile-info'},
          h(CharacterName, {name:role.name,accountId:selected?.accountId,editable:data.canEditName,onSaved:refresh}),
          data.canEditGender && h('div', {className: 'ac-tabs', role: 'group', 'aria-label': '角色性别', style: {marginTop:0}},
            ...[['female','女'], ['male','男']].map(([gender,label]) => h('button', {key:gender, type:'button',
              disabled:savingGender, 'aria-pressed':(role.gender || 'female') === gender, onClick:() => chooseGender(gender)}, label))),
          genderError && h('p', {role:'alert'}, genderError),
          error && h('p', {style: secondary}, '以下显示上次读取的状态'),
          h('dl', {className: 'ac-metrics'},
            ...metrics.map(([label, value, unit]) => h('div', {key: label},
              h('dt', {style: secondary}, label),
              h('dd', null,
                value, h('span', {style: {...secondary, marginLeft: 6}}, unit))))),
          h('p', {style: secondary}, '数值由角色规则模拟，每 5 秒自动刷新。'),
          data.canEditName && h('div',{className:'ac-qq'},h(StateEditor,{state,accountId:selected?.accountId,refresh})))));
    }
    function apply(ctx) {
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section', id: 'ai-companion', order: 80, label: () => 'AI伙伴',
        inject: () => {
          const desktop = window.__DSH_DIRECTORY_PICKER__;
          if (typeof desktop?.pick === 'function') return {pickDirectory:() => desktop.pick()};
          const workspace = ctx.get?.('uiWorkspace');
          return {pickDirectory:typeof workspace?.pickDirectory === 'function' ? () => workspace.pickDirectory() : undefined};
        }
      }, StatusPage));
    }
    return {inject: ['slots'], apply};
  }
});
