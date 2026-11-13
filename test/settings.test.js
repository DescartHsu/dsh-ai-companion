import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { Readable } from 'node:stream';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, {act} from 'react';
import { createRoot } from 'react-dom/client';
import { registerSettings } from '../src/settings.js';

test('settings status enforces host access and returns only name and simulated state', () => {
  let route;
  let reject;
  let released = false;
  const state = {mood: 0, energy: 81.3, trust: 0, bpm: 73, lastTick: 1};
  const ctx = {
    inject(dependencies, callback) {
      assert.deepEqual(dependencies, ['webServer', 'connection']);
      callback({
        effect: callback => { this.dispose = callback(); },
        connection: {requestRejection: () => reject},
        webServer: {register(value) {route = value; return () => { released = true; };}}
      });
    }
  };
  registerSettings(ctx, {config: {character: {name: '澜'}, token: 'secret'}, gender:'female', snapshot: () => state});
  const response = {writeHead(code) {this.status = code;}, end(body) {this.body = JSON.parse(body);}};
  reject = 401;
  route.handler({method: 'GET'}, response);
  assert.equal(response.status, 401);
  reject = undefined;
  route.handler({method: 'POST'}, response);
  assert.equal(response.status, 405);
  route.handler({method: 'GET'}, response);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {name: '澜', gender:'female', canEditGender:false, state});
  ctx.dispose();
  assert.ok(released);
});

test('desktop QQ settings accept only owner JSON actions and hide pairing details from other peers', async () => {
  const routes = new Map();
  const updates = [];
  let kind = 'guest';
  registerSettings({inject(_deps, apply) {apply({
    connection: {requestRejection: () => undefined, admit: () => ({peer: {principal: {kind}}})},
    effect: fn => fn(), webServer: {register: route => routes.set(route.path, route)}
  });}}, {config: {character: {name: '澜'}}, snapshot: () => ({})}, {
    status: () => ({pairingCode: 'owner-only'}), update: async input => {updates.push(input); return {mode: 'official'};}
  });
  const res = {writeHead(code) {this.code = code;}, end(body) {this.body = JSON.parse(body);}};
  const post = async (body, type = 'application/json') => {
    const req = Object.assign(Readable.from([body]), {method: 'POST', headers: {'content-type': type}});
    await routes.get('/api/ai-companion/qq').handler(req, res);
    return res.code;
  };
  routes.get('/api/ai-companion/status').handler({method: 'GET'}, res);
  assert.equal(res.body.qq, undefined);
  assert.equal(await post('{}'), 403);
  kind = 'owner';
  assert.equal(await post('{}', 'text/plain'), 415);
  assert.equal(await post('invalid'), 400);
  assert.equal(await post('x'.repeat(9000)), 413);
  assert.equal(await post('{"action":"disconnect"}'), 200);
  assert.deepEqual(updates, [{action: 'disconnect'}]);
});

test('settings navigation mounts a live state page with refresh, error feedback and cleanup', async () => {
  let module;
  const dom = new JSDOM('<div id="root"></div>', {url: 'http://localhost'});
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const timers = new Set();
  let calls = 0;
  let fail = false;
  let signal;
  const actions = [];
  const sandbox = {
    window: {__ModuleLoader__: {load(value) { module = value.factory(() => React); }}},
    AbortController, AbortSignal,
    setInterval(callback) { timers.add(callback); return callback; },
    clearInterval(callback) { timers.delete(callback); },
    async fetch(path, options) {
      if (path === '/api/ai-companion/qq') {
        const input = JSON.parse(options.body);
        if (input.action === 'catalog') return {ok:true, json:async () => ({
          workspaces:[{id:'work', title:'项目', path:'/projects/demo'}],
          models:[{provider:'p', model:'m', label:'平台 / 模型'}]
        })};
        actions.push(input);
        if (input.action === 'routing') return {ok:true, json:async () => ({harness:input})};
        return {ok: true, json: async () => ({})};
      }
      assert.equal(path, '/api/ai-companion/status');
      signal = options.signal;
      calls++;
      return {ok: !fail, json: async () => ({
        name: '澜', state: {mood: 0, energy: 81.3, trust: 0, bpm: 73},
        qq: {mode: 'official', appId: '123', harnessAvailable:true, hasSecret: true, allowedUsers: [], connection: 'connected',
          pairingCode: 'test-code', pairedOpenId: 'visitor'}
      })};
    }
  };
  vm.runInNewContext(await readFile(new URL('../src/client.js', import.meta.url), 'utf8'), sandbox);
  let registration;
  let Page;
  module.apply({slots: {
    inject(slot, callback) {assert.equal(slot, 'settings.section'); callback();},
    register(options, component) {registration = options; Page = component;}
  }});
  assert.equal(registration.label(), 'AI伙伴');
  assert.equal(registration.name, 'settings.section');
  const root = createRoot(dom.window.document.getElementById('root'));
  try {
    await act(async () => root.render(React.createElement(Page)));
    const text = dom.window.document.body.textContent;
    const button = name => [...dom.window.document.querySelectorAll('button')].find(item => item.textContent === name);
    assert.ok(!text.includes('QQ Bot 接入'));
    assert.equal(dom.window.document.querySelector('form'), null);
    await act(async () => button('QQ Bot').click());
    assert.ok(!dom.window.document.body.textContent.includes('模拟心率'));
    assert.ok(button('扫码接入'));
    const routingForm = dom.window.document.querySelector('form[aria-label="QQ 会话设置"]');
    async function select(index, value) {
      const field = routingForm.querySelectorAll('select')[index];
      await act(async () => {field.value = value; field.dispatchEvent(new dom.window.Event('change', {bubbles:true}));});
    }
    await select(0, 'dsh');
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
    await act(async () => dom.window.document.querySelector('button').click());
    assert.equal(calls, 3);
    await act(async () => secret.form.dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true})));
    await act(async () => dom.window.document.querySelector('input[type=checkbox]').click());
    const authorize = [...dom.window.document.querySelectorAll('button')].find(el => el.textContent === '授权此账号');
    await act(async () => authorize.click());
    assert.deepEqual(actions, [
      {action: 'connect', appId: '123', appSecret: ''},
      {action: 'authorize', openId: 'visitor', shareOwner: true}
    ]);
    await act(async () => button('角色状态').click());
    assert.equal(dom.window.document.querySelector('form'), null);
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
