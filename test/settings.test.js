import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { Readable } from 'node:stream';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, {act} from 'react';
import { registerSettings } from '../src/settings.js';
import metadata from '../package.json' with {type:'json'};

function host(services) {
  return {...services, inject(dependencies, apply) {
    if (dependencies.every(name => this[name])) return apply(this);
  }};
}

test('settings status enforces host access and returns only name and simulated state', async () => {
  let route;
  let reject;
  let released = false;
  const state = {mood: 0, energy: 81.3, trust: 0, bpm: 73, lastTick: 1};
  const ctx = host({
    effect: callback => { ctx.dispose = callback(); },
    connection: {requestRejection: () => reject},
    webServer: {register(value) {route = value; return () => { released = true; };}}
  });
  registerSettings(ctx, {characterName:'澜', gender:'female', snapshot: () => state});
  const response = {writeHead(code) {this.status = code;}, end(body) {this.body = JSON.parse(body);}};
  reject = 401;
  await route.handler({method: 'GET'}, response);
  assert.equal(response.status, 401);
  reject = undefined;
  await route.handler({method: 'POST'}, response);
  assert.equal(response.status, 405);
  await route.handler({method: 'GET'}, response);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {version:metadata.version, name:'澜', gender:'female', canEditGender:false, canEditName:false, state});
  ctx.dispose();
  assert.ok(released);
});

test('desktop QQ settings accept only owner JSON actions and hide pairing details from other peers', async () => {
  const routes = new Map();
  const updates = [];
  let kind = 'guest';
  registerSettings(host({
    connection: {requestRejection: () => undefined, admit: () => ({peer: {principal: {kind}}})},
    effect: fn => fn(), webServer: {register: route => routes.set(route.path, route)}
  }), {characterName:'澜', setCharacterName:async name => name, snapshot: () => ({}),
    images:{status:()=>({hasKey:true}), update:async ()=>({hasKey:true})},
    voice:{status:()=>({mode:'follow'}), update:async (_input,character)=>({character}),
      preview:async()=>({audio:'data:audio/wav;base64,test'})}}, {
    status: () => ({pairingCode: 'owner-only'}), update: async input => {updates.push(input); return {mode: 'official'};}
  });
  const res = {writeHead(code) {this.code = code;}, end(body) {this.body = JSON.parse(body);}};
  const post = async (body, type = 'application/json', path = '/api/ai-companion/qq') => {
    const req = Object.assign(Readable.from([body]), {method: 'POST', headers: {'content-type': type}});
    await routes.get(path).handler(req, res);
    return res.code;
  };
  await routes.get('/api/ai-companion/status').handler({method: 'GET'}, res);
  assert.equal(res.body.qq, undefined);
  assert.equal(res.body.images, undefined);
  assert.equal(res.body.voice, undefined);
  assert.equal(await post('{}','application/json','/api/ai-companion/voice'),403);
  assert.equal(await post('{}','application/json','/api/ai-companion/voice/test'),403);
  assert.equal(await post('{}','application/json','/api/ai-companion/images'),403);
  assert.equal(await post('{"accountId":"second","changes":{"trust":10}}','application/json','/api/ai-companion/state'),403);
  assert.equal(await post('{}'), 403);
  assert.equal(await post('{"name":"小葵"}','application/json','/api/ai-companion/name'), 403);
  kind = 'owner';
  assert.equal(await post('{}','application/json','/api/ai-companion/voice/test'),200);
  assert.equal(res.body.audio,'data:audio/wav;base64,test');
  assert.equal(await post('{}','application/json','/api/ai-companion/voice'),200);
  assert.equal(res.body.character,'澜');
  assert.equal(await post('{}','application/json','/api/ai-companion/images'),200);
  assert.equal(await post('{"name":"小葵"}','application/json','/api/ai-companion/name'), 200);
  assert.equal(res.body.name,'小葵');
  assert.equal(await post('{}', 'text/plain'), 415);
  assert.equal(await post('invalid'), 400);
  assert.equal(await post('x'.repeat(9000)), 413);
  assert.equal(await post('{"action":"disconnect"}'), 200);
  assert.deepEqual(updates, [{action: 'disconnect'}]);
});

test('owner Fetch routes work without webServer or requestRejection and preserve per-bot updates', async () => {
  const routes = new Map();
  const updates = [];
  registerSettings(host({connection:{fetch:{register(route) {routes.set(route.path,route);}}}}),
    {snapshot:()=>({bpm:70})}, {status:()=>({accounts:[]}),update:input=>{updates.push(input);return {ok:true};}});
  const request = (path, body, type = 'application/json') => {
    const url = '/api/ai-companion/' + path;
    const method = body === undefined ? 'GET' : 'POST';
    const route = routes.get(url);
    assert.deepEqual(route.methods,[method]);
    return route.fetch(new Request('http://localhost'+url,{method, body, headers:{'content-type':type}}));
  };
  const result = await request('status');
  assert.equal(result.headers.get('cache-control'),'no-store');
  assert.deepEqual((await result.json()).qq,{accounts:[]});
  for (const image of ['character.webp','character-male.webp']) {
    const response = await request(image);
    assert.equal(response.headers.get('content-type'),'image/webp');
    assert.equal(Buffer.from(await response.arrayBuffer()).toString('ascii',8,12),'WEBP');
  }
  assert.equal((await request('qq','{}','text/plain')).status,415);
  assert.equal((await request('qq','invalid')).status,400);
  assert.equal((await request('qq','界'.repeat(3000))).status,413);
  const input = {action:'disconnect',accountId:'second'};
  assert.deepEqual(await (await request('qq',JSON.stringify(input))).json(),{ok:true});
  assert.deepEqual(updates,[input]);
});

test('webServer fallback requires an authenticated peer when both connection APIs are absent', async () => {
  const routes = new Map();
  registerSettings(host({connection:{}, effect:fn=>fn(),webServer:{register:r=>routes.set(r.path,r)}}),
    {snapshot:()=>({})},{status:()=>({pairingCode:'private'})});
  const route = routes.get('/api/ai-companion/status');
  assert.equal(route.auth,'required');
  const res = {writeHead(code){this.code=code;},end(body){this.body=JSON.parse(body);}};
  await route.handler({method:'GET'},res);
  assert.equal(res.code,403);
  await route.handler({method:'GET'},res,{principal:{kind:'guest'}});
  assert.equal(res.body.qq,undefined);
  await route.handler({method:'GET'},res,{principal:{kind:'owner'}});
  assert.equal(res.body.qq.pairingCode,'private');
});

test('settings navigation mounts a live state page with refresh, error feedback and cleanup', async () => {
  let module;
  const dom = new JSDOM('<div id="root"></div>', {url: 'http://localhost'});
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  const {createRoot} = await import('react-dom/client');
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const timers = new Set();
  let calls = 0;
  let fail = false;
  let signal;
  const actions = [];
  let accounts;
  let previews = 0;
  let characterName = '澜';
  let desktopRecipient = '';
  let imageConfig = {enabled:false,endpoint:'https://image.example/v1',model:'my-model',hasKey:false};
  let voiceConfig = {mode:'follow',endpoint:'https://speaker.example/v1',model:'test-speech',male:'onyx',female:'alloy',
    asrEndpoint:'',asrModel:'',emotion:true};
  const sandbox = {
    window: {__ModuleLoader__: {load(value) { module = value.factory(() => React); }}},
    AbortController, AbortSignal,
    setInterval(callback) { timers.add(callback); return callback; },
    clearInterval(callback) { timers.delete(callback); },
    async fetch(path, options) {
      if (path === '/api/ai-companion/voice/test') {
        previews++;
        return {ok:previews === 1, json:async()=>previews === 1 ? {audio:'data:audio/wav;base64,test'}
          : {error:'Fish Audio 合成失败（HTTP 402）。'}};
      }
      if (path === '/api/ai-companion/voice') {
        const {apiKey, asrKey, ...values} = JSON.parse(options.body);
        assert.ok(apiKey === 'new-speech-key' || apiKey === '');
        voiceConfig = {...values,hasKey:true};
        return {ok:true,json:async()=>voiceConfig};
      }
      if (path === '/api/ai-companion/images') {
        const {enabled,endpoint,model,apiKey} = JSON.parse(options.body);
        assert.equal(apiKey,'new-image-key');
        imageConfig = {enabled,endpoint,model,hasKey:true};
        return {ok:true,json:async()=>imageConfig};
      }
      if (path === '/api/ai-companion/name') {
        const {name,accountId} = JSON.parse(options.body);
        if (accountId) accounts.find(bot=>bot.accountId === accountId).role.name = name;
        else characterName = name;
        return {ok:true, json:async () => ({name})};
      }
      if (path === '/api/ai-companion/state') {
        const {accountId,changes} = JSON.parse(options.body);
        assert.equal(accountId,'second');
        assert.deepEqual(changes,{trust:45});
        const {state} = accounts.find(bot=>bot.accountId === accountId).role;
        Object.assign(state,changes);
        return {ok:true,json:async()=>({state})};
      }
      if (path === '/api/ai-companion/qq') {
        const input = JSON.parse(options.body);
        if (input.action === 'addAccount') {
          accounts.push({accountId:'second',mode:'disabled',appId:'',allowedUsers:[],label:'备用机器人',
            role:{name:'小杉',gender:'male',state:{mood:0,energy:60,trust:3,bpm:75}},
            images:{...imageConfig,model:'second-image'},voice:{...voiceConfig,character:characterName}});
          return {ok:true,json:async()=>({accountId:'second'})};
        }
        if (input.action === 'inspectSchedules') return {ok:true,json:async()=>({tasks:[
          {id:'schedule-weather',title:'广州天气',openId:null,deliveredAt:'2026-12-08T00:00:00Z'}]})};
        if (input.action === 'catalog') return {ok:true, json:async () => ({
          workspaces:[{id:'work', title:'项目', path:'/projects/demo'}],
          models:[{provider:'p', model:'m', label:'平台 / 模型'}]
        })};
        actions.push(input);
        if (input.action === 'desktopRecipient') desktopRecipient = input.openId;
        if (input.action === 'routing') return {ok:true, json:async () => ({harness:input})};
        return {ok: true, json: async () => ({})};
      }
      assert.equal(path, '/api/ai-companion/status');
      signal = options.signal;
      calls++;
      return {ok: !fail, json: async () => ({
        name:characterName, version:metadata.version, canEditName:true, images:imageConfig, voice:{...voiceConfig,character:characterName}, state: {mood: 0, energy: 81.3, trust: 0, bpm: 73},
        qq: {mode: 'official', appId: '123', harnessAvailable:true, hasSecret: true, allowedUsers: ['visitor'], connection: 'connected',
          scheduleAvailable:false, desktopRecipient, accounts,
          lastMessage:{receivedAt:Date.now(),status:'已发回 QQ',quoteStatus:'已匹配机器人答复'},
          pairingCode: 'test-code', pairedOpenId: 'visitor'}
      })};
    }
  };
  vm.runInNewContext(await readFile(new URL('../src/client.js', import.meta.url), 'utf8'), sandbox);
  let registration;
  let Page;
  const chosen = 'D:\\项目 目录';
  let outcome = chosen;
  const host = {pickDirectory: async () => '/host/path'};
  module.apply({get: () => host, slots: {
    inject(slot, callback) {assert.equal(slot, 'settings.section'); callback();},
    register(options, component) {registration = options; Page = component;}
  }});
  assert.equal(registration.label(), 'AI伙伴');
  assert.equal(registration.name, 'settings.section');
  assert.equal(await registration.inject().pickDirectory(), '/host/path');
  sandbox.window.__DSH_DIRECTORY_PICKER__ = {pick: async () => {
    if (outcome instanceof Error) throw outcome;
    return outcome;
  }};
  const root = createRoot(dom.window.document.getElementById('root'));
  try {
    await act(async () => root.render(React.createElement(Page, registration.inject())));
    const text = dom.window.document.body.textContent;
    const button = name => [...dom.window.document.querySelectorAll('button')].find(item => item.textContent === name);
    assert.match(dom.window.document.querySelector('h2').textContent, new RegExp(metadata.version));
    await act(async () => button('改名').click());
    assert.equal(dom.window.document.querySelector('input').value,'澜');
    await act(async () => button('取消').click());
    await act(async () => button('改名').click());
    const nameInput = dom.window.document.querySelector('input');
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value').set.call(nameInput,'小葵');
      nameInput.dispatchEvent(new dom.window.Event('input', {bubbles:true}));
      for (const update of timers) await update();
    });
    assert.equal(nameInput.value,'小葵');
    await act(async () => button('保存名字').click());
    assert.equal(characterName,'小葵');
    assert.equal(dom.window.document.querySelector('.ac-profile-name h3').textContent,'小葵');
    await act(async () => button('生图').click());
    const key = dom.window.document.querySelector('input[type=password]');
    await act(async () => {
      dom.window.document.querySelector('input[type=checkbox]').click();
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value').set.call(key,'new-image-key');
      key.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
    });
    await act(async () => button('保存生图设置').click());
    assert.equal(imageConfig.enabled,true);
    assert.equal(key.value,'');
    await act(async () => button('语音').click());
    assert.match(dom.window.document.body.textContent,/小葵的声音/);
    const mode = dom.window.document.querySelector('select');
    assert.equal(mode.value,'follow');
    const speechKey = dom.window.document.querySelector('input[type=password]');
    const provider = dom.window.document.querySelectorAll('select')[1];
    assert.equal(provider.value,'openai');
    await act(async () => {
      provider.value = 'fish';
      provider.dispatchEvent(new dom.window.Event('change',{bubbles:true}));
    });
    assert.match(dom.window.document.body.textContent,/女性角色音色 reference_id/);
    assert.equal(dom.window.document.querySelector('input[type=url]').value,voiceConfig.endpoint);
    await act(async () => {
      mode.value = 'both';
      mode.dispatchEvent(new dom.window.Event('change',{bubbles:true}));
    });
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value').set.call(speechKey,'new-speech-key');
      speechKey.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
    });
    await act(async () => button('保存语音设置').click());
    assert.equal(voiceConfig.mode,'both');
    assert.equal(voiceConfig.provider,'fish');
    assert.equal(speechKey.value,'');
    await act(async () => button('保存并试听').click());
    assert.equal(previews,1);
    assert.equal(dom.window.document.querySelector('audio').src,'data:audio/wav;base64,test');
    await act(async () => button('保存并试听').click());
    assert.equal(previews,2);
    assert.equal(dom.window.document.querySelector('audio'),null);
    assert.match(dom.window.document.body.textContent,/HTTP 402/);
    await act(async () => button('角色状态').click());
    assert.ok(!text.includes('QQ Bot 接入'));
    assert.equal(dom.window.document.querySelector('form'), null);
    await act(async () => button('QQ Bot').click());
    assert.match(dom.window.document.querySelector('[aria-label="私聊收发"]').textContent,/已匹配机器人答复 · 已发回 QQ/);
    const desktop = dom.window.document.querySelector('[aria-label="接管 DSH 消息"] select');
    assert.equal(desktop.value,'');
    for (const id of ['visitor','']) {
      await act(async () => {desktop.value=id;desktop.dispatchEvent(new dom.window.Event('change',{bubbles:true}));});
      assert.deepEqual(actions.shift(),{action:'desktopRecipient',appId:'123',openId:id});
      assert.equal(desktop.value,id);
    }
    const pushPanel = dom.window.document.querySelector('[aria-label="QQ 主动推送"]');
    assert.match(pushPanel.textContent,/尚无推送记录/);
    await act(async () => button('检查已有任务').click());
    assert.match(pushPanel.textContent,/广州天气/);
    assert.match(pushPanel.textContent,/此任务尚未绑定/);
    const recipientField = pushPanel.querySelectorAll('select')[1];
    await act(async () => {recipientField.value='visitor';recipientField.dispatchEvent(new dom.window.Event('change',{bubbles:true}));});
    await act(async () => button('绑定此任务').click());
    assert.deepEqual(actions.shift(),{action:'repairSchedule',appId:'123',id:'schedule-weather',openId:'visitor'});
    assert.match(pushPanel.textContent,/已绑定 QQ 收件人/);
    assert.ok(!dom.window.document.body.textContent.includes('模拟心率'));
    assert.ok(button('扫码接入'));
    const routingForm = dom.window.document.querySelector('form[aria-label="QQ 会话设置"]');
    async function select(index, value) {
      const field = routingForm.querySelectorAll('select')[index];
      await act(async () => {field.value = value; field.dispatchEvent(new dom.window.Event('change', {bubbles:true}));});
    }
    await select(0, 'dsh');
    await select(1, '@directory');
    await act(async () => button('浏览目录').click());
    const path = routingForm.querySelector('input');
    assert.equal(path.value,chosen);
    outcome = null;
    await act(async () => button('浏览目录').click());
    assert.equal(path.value,chosen);
    outcome = new Error();
    await act(async () => button('浏览目录').click());
    assert.match(routingForm.textContent,/目录选择器未能打开/);
    assert.equal(path.value,chosen);
    await select(1, 'work');
    await select(2, '["p","m"]');
    await act(async () => routingForm.dispatchEvent(new dom.window.Event('submit', {bubbles:true,cancelable:true})));
    assert.deepEqual(actions.shift(), {action:'routing', appId:'123', mode:'dsh', workspaceId:'work', path:'', model:{provider:'p',model:'m'}, preset:''});
    await act(async () => button('手动接入').click());
    const secret = dom.window.document.querySelector('input[type=password]');
    assert.equal(secret.value, '');
    assert.equal(secret.required, false);
    assert.ok(dom.window.document.body.textContent.includes('/pair test-code'));
    for (const label of ['澜', '心情', '精力', '81.3', '信任度', '模拟心率', '73']) assert.ok(text.includes(label));
    const beforeRefresh = calls;
    await act(async () => dom.window.document.querySelector('button').click());
    assert.equal(calls, beforeRefresh + 1);
    await act(async () => secret.form.dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true})));
    await act(async () => dom.window.document.querySelector('input[type=checkbox]').click());
    const authorize = [...dom.window.document.querySelectorAll('button')].find(el => el.textContent === '授权此账号');
    await act(async () => authorize.click());
    assert.deepEqual(actions, [
      {action: 'connect', appId: '123', appSecret: ''},
      {action: 'authorize', openId: 'visitor', shareOwner: true}
    ]);
    assert.match(dom.window.document.querySelector('[aria-label="QQ 主动推送"]').textContent,/在 QQ 私聊创建定时任务/);
    assert.equal(button('加载定时任务'),undefined);
    accounts = [{accountId:'primary',label:'原机器人',appId:'123',mode:'official',connection:'connected',
      role:{name:characterName,gender:'female',state:{mood:0,energy:81,trust:0,bpm:73}},
      allowedUsers:['visitor'],pairedOpenId:'visitor',images:imageConfig,voice:{...voiceConfig,character:characterName}}];
    await act(async () => { for (const update of timers) await update(); });
    await act(async () => button('添加机器人').click());
    const selector = () => dom.window.document.querySelector('[aria-label="机器人管理"] select');
    assert.equal(selector().value,'second');
    await act(async () => button('扫码接入').click());
    assert.deepEqual(actions.at(-1),{action:'scan',accountId:'second'});
    await act(async () => button('生图').click());
    assert.ok([...dom.window.document.querySelectorAll('input')].some(input=>input.value === 'second-image'));
    await act(async () => {selector().value='primary';selector().dispatchEvent(new dom.window.Event('change',{bubbles:true}));});
    assert.ok(![...dom.window.document.querySelectorAll('input')].some(input=>input.value === 'second-image'));
    await act(async () => button('角色状态').click());
    assert.equal(dom.window.document.querySelector('form'), null);
    await act(async () => {selector().value='second';selector().dispatchEvent(new dom.window.Event('change',{bubbles:true}));});
    assert.equal(dom.window.document.querySelector('.ac-profile-name h3').textContent,'小杉');
    await act(async () => button('改名').click());
    const otherName = dom.window.document.querySelector('.ac-profile-name input');
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value').set.call(otherName,'小岚');
      otherName.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
    });
    await act(async () => button('保存名字').click());
    assert.equal(dom.window.document.querySelector('.ac-profile-name h3').textContent,'小岚');
    assert.equal(accounts[0].role.name,'小葵');
    await act(async () => button('调整模拟状态').click());
    const stateForm = dom.window.document.querySelector('form[aria-label="调整模拟状态"]');
    const trust = stateForm.querySelectorAll('input')[2];
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value').set.call(trust,'45');
      trust.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
    });
    await act(async () => button('保存状态').click());
    assert.equal(accounts[0].role.state.trust,0);
    assert.equal(accounts[1].role.state.trust,45);
    fail = true;
    await act(async () => { for (const update of timers) await update(); });
    assert.match(dom.window.document.querySelector('[role="alert"]').textContent, /无法读取/);
    assert.match(dom.window.document.body.textContent, /上次读取/);
  } finally {
    await act(async () => root.unmount());
    assert.equal(timers.size, 0);
    assert.ok(signal.aborted);
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    dom.window.close();
  }
});
