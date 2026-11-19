import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { QQBot } from '@tencent-connect/qqbot-nodejs';
import { startOfficialQQ } from '../src/qq-official.js';
import { createQQSettings, loadScheduleRoutes, managedQQ } from '../src/qq-settings.js';
import { startServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { ImageGeneration, imagePrompt } from '../src/image-generation.js';
import { VoiceSettings } from '../src/voice.js';
import { observeScheduleReplies } from '../src/qq-schedule.js';
import { decode, getDuration, isSilk } from 'silk-wasm';

test('draw commands and direct requests are distinguished from ordinary chat', () => {
  for (const text of ['你会画图吗？','不想画一只猫','生成一张表格','/drawer']) assert.equal(imagePrompt(text),null);
  assert.equal(imagePrompt('/draw'), '');
  assert.equal(imagePrompt('生图：月光下的白猫'), '月光下的白猫');
  assert.equal(imagePrompt('请帮我画一只猫'), '猫');
  assert.equal(imagePrompt('生成一张图片：白猫'), '白猫');
  assert.equal(imagePrompt('生成一张白猫的插画'), '白猫的插画');
});

test('companion selfie requests use the selected character while discussion stays in chat', () => {
  const character = {characterName:'小葵',gender:'female'};
  for (const request of ['自拍','给我自拍一张','发张自拍给我看看','小葵，能不能给我发一张你的自拍照？',
    '我想看看你的照片','/draw 自拍','拍张照给我','自拍，背景是海边']) {
    const prompt = imagePrompt(request,character);
    assert.match(prompt,/小葵/,request);
    assert.match(prompt,/女性/,request);
  }
  assert.match(imagePrompt('自拍，背景是海边',character),/海边/);
  for (const request of ['不要发自拍','你会自拍吗？','自拍怎么拍才好看','你的自拍很好看','发张自拍教程给我',
    '自拍，怎么拍好看？','给我看看别人的自拍','我昨天拍了自拍']) assert.equal(imagePrompt(request,character),null,request);
  assert.equal(imagePrompt('/draw 宇航员在月球自拍',character),'宇航员在月球自拍');
});

test('QQ configuration accepts pairing without an allowlist entry and validates channel credentials', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'qq-config-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const example = JSON.parse(await readFile(new URL('../config.example.json', import.meta.url), 'utf8'));
  const path = join(dir, 'config.json');
  const envKey = 'COMPANION_TEST_QQ_CONFIG_' + process.pid;
  process.env[envKey] = 'isolated-test-token-0123456789';
  t.after(() => { delete process.env[envKey]; });
  const config = {...example, dataDir: dir, tokenEnv: envKey};
  async function check(qq) {
    await writeFile(path, JSON.stringify({...config, qq}));
    return loadConfig(path);
  }
  const official = {...example.qq, enabled: true, appId: '123', appSecretEnv: envKey};
  assert.equal((await check(official)).qq.mode, 'official');
  await assert.rejects(check({...official, appSecretEnv: ''}), /AppSecret/);
  await assert.rejects(check({...official, ownerOpenId: 'unlisted'}), /ownerOpenId/);
  await assert.rejects(check({...official, allowedUsers: ['*']}), /allowedUsers/);
  await assert.rejects(check({...official, mode: 'invalid'}), /Unknown QQ/);
  const legacy = {enabled: true, baseUrl: 'http://localhost:3000', allowedUsers: ['123'], tokenEnv: envKey, secretEnv: envKey};
  assert.deepEqual((await check(legacy)).qq, legacy);
});

async function until(predicate) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for local gateway');
    await delay(10);
  }
}

test('QR login rotates and cancels attempts, then saves only confirmed credentials on the host', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'qq-scan-'));
  t.after(() => rm(dataDir, {recursive: true, force: true}));
  const sessions = [];
  const config = {dataDir, ownerId: 'owner'};
  const manager = createQQSettings(config, {}, () => ({status: () => ({connection:'connected'}), close() {}}),
    (callbacks, options) => sessions.push({callbacks, options}));
  t.after(() => manager.close());
  await manager.update({action: 'scan'});
  const first = sessions[0];
  await first.callbacks.onQrDisplayed('https://example.test/first');
  assert.match(manager.status().scan.image, /^data:image\/png;base64,/);
  first.callbacks.onQrExpired();
  assert.equal(manager.status().scan.phase, 'loading');
  await manager.update({action: 'cancelScan'});
  assert.ok(first.options.signal.aborted);
  first.callbacks.onSuccess([{appId: '1', appSecret: 'stale'}]);
  assert.equal(await managedQQ(dataDir), null);
  await manager.update({action: 'scan'});
  sessions[1].callbacks.onSuccess([{appId:'123', appSecret:'test-credential', userOpenid:'scanner'}]);
  await until(() => manager.status().connection === 'connected');
  assert.equal(manager.status().scan, null);
  assert.ok(!JSON.stringify(manager.status()).includes('test-credential'));
  assert.equal((await managedQQ(dataDir)).appId, '123');
  assert.deepEqual(manager.status().allowedUsers, []);
  assert.equal(manager.status().pairedOpenId, 'scanner');
  await manager.update({action:'authorize', openId:'scanner'});
  assert.deepEqual(manager.status().allowedUsers, ['scanner']);
});

test('official SDK routes allowed C2C text, images and voice, and resumes after disconnection', async t => {
  const requests = [];
  const replies = [];
  const draws = [];
  const uploads = [];
  const speech = [];
  const recognized = [];
  const fishRequests = [];
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const http = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push({path: req.url, authorization: req.headers.authorization});
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/app/getAppAccessToken') return res.end(JSON.stringify({access_token: 'local-token', expires_in: 3600}));
    if (req.url === '/gateway') return res.end(JSON.stringify({url: 'ws://127.0.0.1:' + http.address().port}));
    if (req.url === '/custom/fish/tts?region=test') {
      fishRequests.push({body:JSON.parse(raw), model:req.headers.model, authorization:req.headers.authorization});
      if (req.headers.model === 'no-credit') { res.statusCode = 402; return res.end('private-fish-details'); }
      res.setHeader('Content-Type','audio/pcm');
      const pcm = Buffer.alloc(9600);
      for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(9000 * Math.sin(i / 10)),2*i);
      res.write(pcm.subarray(0,13));
      return res.end(pcm.subarray(13));
    }
    if (req.url === '/v1/audio/transcriptions') {
      recognized.push(raw);
      return res.end(JSON.stringify({text:'上一句你说什么？'}));
    }
    if (req.url === '/v1/audio/speech') {
      speech.push(JSON.parse(raw));
      if (speech.at(-1).model === 'unavailable') { res.statusCode = 503; return res.end('private-provider-body'); }
      res.setHeader('Content-Type','audio/pcm');
      const pcm = Buffer.alloc(9600);
      for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(7000 * Math.sin(i / 13)), 2*i);
      return res.end(pcm);
    }
    if (req.url === '/v1/images/generations') {
      const input = JSON.parse(raw);
      draws.push(input);
      if (input.prompt === '拒绝') {res.statusCode = 429; return res.end('secret-provider-body');}
      return res.end(JSON.stringify({data:[input.prompt === '风景' ? {url:'https://images.example/landscape.png'} : {b64_json:png}]}));
    }
    if (req.url.endsWith('/files')) {
      uploads.push({path:req.url, body:JSON.parse(raw)});
      return res.end(JSON.stringify({file_info:'test-image-info',file_uuid:'test-uuid',ttl:3600}));
    }
    replies.push({path: req.url, body: JSON.parse(raw)});
    if (replies.at(-1).body.msg_id === '11' || (replies.at(-1).body.msg_id === '27' && replies.at(-1).body.msg_type === 7)) {
      res.statusCode = 403;
      return res.end(JSON.stringify({code:123456, message:'private-send-detail'}));
    }
    res.end(JSON.stringify({id: 'response-id'}));
  });
  const gateway = new WebSocketServer({server: http});
  const opcodes = [];
  let socket;
  gateway.on('connection', client => {
    socket = client;
    client.on('message', raw => {
      const packet = JSON.parse(raw);
      opcodes.push(packet.op);
      if (packet.op === 2) client.send(JSON.stringify({op: 0, t: 'READY', s: 1, d: {session_id: 'local-session', user: {id: 'bot'}}}));
      if (packet.op === 6) client.send(JSON.stringify({op: 0, t: 'RESUMED', s: 10, d: {}}));
      if (packet.op === 1) client.send(JSON.stringify({op: 11}));
    });
    client.send(JSON.stringify({op: 10, d: {heartbeat_interval: 30000}}));
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const base = 'http://127.0.0.1:' + http.address().port;
  const qq = {enabled: true, mode: 'official', appId: '1234', appSecretEnv: 'COMPANION_QQ_TEST_SECRET',
    ownerOpenId: 'owner-openid', allowedUsers: ['owner-openid', 'friend']};
  const turns = [];
  const engine = {config: {ownerId: 'owner'}, async chat(id, text, adapter) {
    turns.push({id, text});
    return {reply: adapter ? await adapter.complete() : '回信'};
  }};
  const dir = await mkdtemp(join(tmpdir(), 'qq-settings-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const config = {qq: {...qq, enabled: false}, dataDir: dir, ownerId: 'owner'};
  const official = createQQSettings(config, engine, (settings, activeEngine, bindSchedule) =>
    startOfficialQQ(settings, activeEngine, options => new QQBot({...options,
      baseUrl: base, tokenBaseUrl: base, reconnect: {delays: [20]}}), bindSchedule));
  assert.equal(official.status().mode, 'disabled');
  await official.update({action: 'connect', appId: qq.appId, appSecret: 'local-secret'});
  assert.ok(!JSON.stringify(official.status()).includes('local-secret'));
  const local = await startServer({qq, port: 0, token: 'local-api-token'}, engine, official);
  t.after(async () => {
    await official.close();
    await local.close();
    gateway.close();
    http.closeAllConnections();
    await new Promise(resolve => http.close(resolve));
  });
  const statusUrl = 'http://127.0.0.1:' + local.port + '/qq/status';
  assert.equal((await fetch(statusUrl)).status, 401);
  await until(() => official.status().connection === 'connected');
  let seq = 1;
  function dispatch(user, id, extra = {}, type = 'C2C_MESSAGE_CREATE') {
    socket.send(JSON.stringify({op: 0, t: type, s: ++seq, d: {author: {user_openid: user, member_openid: user},
      id, content: '你好', timestamp: new Date().toISOString(), ...extra}}));
  }
  const pairingCode = official.status().pairingCode;
  dispatch('visitor', 'p', {content: '/pair ' + pairingCode});
  dispatch('outsider', '1', {content: '/pair ' + pairingCode});
  dispatch('owner-openid', '2', {attachments: [{url: 'ignored'}]});
  dispatch('owner-openid', '3', {group_openid: 'group'}, 'GROUP_AT_MESSAGE_CREATE');
  dispatch('owner-openid', '4');
  dispatch('owner-openid', '4');
  await until(() => replies.length === 1);
  assert.deepEqual(turns, [{id: 'owner', text: '你好'}]);
  assert.equal(replies[0].path, '/v2/users/owner-openid/messages');
  assert.equal(replies[0].body.msg_id, '4');
  assert.equal(replies[0].body.content, '回信');
  assert.equal(replies[0].body.msg_type, 0);
  const status = await (await fetch(statusUrl, {headers: {Authorization: 'Bearer local-api-token'}})).json();
  assert.equal(status.pairedOpenId, 'visitor');
  assert.notEqual(status.pairingCode, pairingCode);
  await assert.rejects(official.update({action: 'authorize', openId: 'wrong'}), /配对/);
  await official.update({action: 'authorize', openId: 'visitor', shareOwner: true});
  assert.equal((await managedQQ(dir)).ownerOpenId, 'visitor');
  const configFile = join(dir, 'config.json');
  const restartConfig = JSON.parse(await readFile(new URL('../config.example.json', import.meta.url)));
  const envKey = 'COMPANION_RESTART_TEST_TOKEN_' + process.pid;
  process.env[envKey] = 'local-test-token-0123456789';
  t.after(() => { delete process.env[envKey]; });
  await writeFile(configFile, JSON.stringify({...restartConfig, dataDir: dir, tokenEnv: envKey}));
  const restored = await loadConfig(configFile);
  assert.equal(restored.qq.appSecret, 'local-secret');
  assert.equal(restored.qq.ownerOpenId, 'visitor');
  socket.terminate();
  await until(() => opcodes.includes(6) && official.status().connection === 'connected');
  dispatch('owner-openid', '4');
  dispatch('friend', '5');
  await until(() => replies.length === 2);
  assert.equal(turns.length, 2);
  assert.match(turns[1].id, /^qqbot:[a-f0-9]{64}$/);
  assert.equal(replies[1].path, '/v2/users/friend/messages');
  dispatch('visitor', '6');
  await until(() => replies.length === 3);
  assert.equal(turns[2].id, 'owner');
  const route = {workspaceId:'workspace-1', model:{provider:'p',model:'m'}, preset:''};
  engine.harnessRouting = {select: async () => route, conversation(actual, app, sender) {
    assert.deepEqual(actual, route);
    assert.equal(app, qq.appId);
    assert.equal(sender, 'visitor');
    return {complete:async () => '来自选定模型'};
  }};
  await official.update({action:'routing', appId:qq.appId, mode:'dsh', ...route});
  assert.deepEqual((await loadConfig(configFile)).qq.harness, route);
  dispatch('visitor', '7');
  await until(() => replies.length === 4);
  assert.equal(replies[3].body.content, '来自选定模型');
  dispatch('visitor', '8', {content:'/ping'});
  await until(() => official.status().lastMessage?.status === '已发回 QQ' && replies.length === 5);
  assert.equal(replies[4].body.msg_id, '8');
  assert.equal(replies[4].body.content, 'QQ 收发正常。');
  const turnCount = turns.length;
  engine.harnessRouting.conversation = () => { throw new Error('private-provider-detail'); };
  dispatch('visitor', '9');
  dispatch('visitor', '9');
  await until(() => official.status().lastMessage.status === '已将失败提示发回 QQ');
  assert.equal(replies.length, 6);
  assert.equal(replies[5].body.msg_id, '9');
  assert.match(official.status().lastError, /DSH/);
  assert.equal(official.status().connection, 'connected');
  assert.ok(!JSON.stringify([official.status(), replies[5]]).includes('private-provider-detail'));
  dispatch('outsider', '10', {content:'/ping'});
  await until(() => official.status().lastMessage.status.includes('尚未授权'));
  assert.equal(replies.length, 6);
  assert.equal(turns.length, turnCount);
  dispatch('visitor', '11', {content:'/ping'});
  await until(() => official.status().lastMessage.status === '发回 QQ 失败');
  assert.match(official.status().lastError, /HTTP 403.*123456/);
  assert.ok(!JSON.stringify(official.status()).includes('private-send-detail'));
  const images = await ImageGeneration.open(dir);
  const settings = {enabled:true, endpoint:base + '/v1', model:'test-image-model', apiKey:'test-image-key'};
  await images.update(settings);
  const saved = await images.update({...settings, apiKey:''});
  assert.equal(saved.endpoint, base + '/v1/images/generations');
  assert.equal(saved.hasKey,true);
  assert.ok(!JSON.stringify(saved).includes('test-image-key'));
  engine.images = await ImageGeneration.open(dir);
  dispatch('outsider','12',{content:'/draw ignored'});
  dispatch('visitor','13',{content:'帮我画一只猫'});
  dispatch('visitor','13',{content:'帮我画一只猫'});
  await until(() => official.status().lastMessage.status === '图片已发回 QQ');
  assert.deepEqual(draws,[{prompt:'猫',model:'test-image-model',n:1}]);
  assert.ok(requests.some(req=>req.path==='/v1/images/generations' && req.authorization==='Bearer test-image-key'));
  assert.equal(uploads[0].path,'/v2/users/visitor/files');
  assert.equal(uploads[0].body.file_data,png);
  assert.equal(replies.at(-1).body.msg_id,'13');
  assert.equal(replies.at(-1).body.msg_type,7);
  assert.deepEqual(replies.at(-1).body.media,{file_info:'test-image-info'});
  dispatch('visitor','14',{content:'/draw 风景'});
  await until(()=>replies.at(-1).body.msg_id === '14');
  assert.equal(uploads[1].body.url,'https://images.example/landscape.png');
  dispatch('visitor','15',{content:'/draw 拒绝'});
  await until(()=>replies.at(-1).body.msg_id === '15');
  assert.match(replies.at(-1).body.content,/HTTP 429/);
  assert.ok(!replies.at(-1).body.content.includes('secret-provider-body'));
  engine.characterName = '阿澈';
  engine.gender = 'male';
  dispatch('outsider','16',{content:'自拍'});
  dispatch('visitor','17',{content:'给我发张自拍，背景是雪山'});
  dispatch('visitor','17',{content:'给我发张自拍，背景是雪山'});
  await until(()=>replies.at(-1).body.msg_id === '17');
  assert.equal(draws.length,4);
  assert.match(draws.at(-1).prompt,/阿澈.*男性.*雪山/s);
  assert.equal(replies.at(-1).path,'/v2/users/visitor/messages');
  assert.equal(replies.at(-1).body.msg_type,7);
  assert.equal(turns.length,turnCount);
  dispatch('visitor','18',{content:'图呢？'});
  await until(()=>replies.at(-1).body.msg_id === '18');
  assert.equal(draws.length,4);
  assert.equal(turns.length,turnCount);
  assert.equal(replies.at(-1).body.msg_type,7);
  assert.equal(replies.at(-1).path,'/v2/users/visitor/messages');
  dispatch('visitor','19',{content:'/draw 风景'});
  dispatch('visitor','20',{content:'没收到图'});
  await until(()=>replies.at(-1).body.msg_id === '20');
  assert.equal(draws.length,5);
  assert.equal(replies.at(-2).body.msg_id,'19');
  assert.equal(replies.at(-1).body.msg_type,7);
  assert.equal(uploads.at(-1).body.url,'https://images.example/landscape.png');
  await assert.rejects(engine.images.update({...settings, endpoint:'http://outside.example/v1'}));
  const changed = await engine.images.update({...settings,endpoint:'https://other.example/v1',apiKey:''});
  assert.equal(changed.hasKey,false);
  engine.voice = await VoiceSettings.open(dir);
  engine.snapshot = () => ({mood:1});
  const voiceConfig = {...engine.voice.status('阿澈'), endpoint:base + '/v1/audio/speech', model:'speaker', male:'custom-voice', apiKey:'speech-key'};
  await engine.voice.update(voiceConfig, '阿澈');
  engine.harnessRouting.conversation = () => ({complete:async () => '我听到了。'});
  const voice = {content:'',attachments:[{content_type:'voice',filename:'a.silk',asr_refer_text:'你还记得我吗？'}]};
  const beforeVoice = turns.length;
  dispatch('outsider','21',voice);
  dispatch('visitor','22',voice);
  dispatch('visitor','22',voice);
  dispatch('visitor','23',{content:'谢谢'});
  await until(()=>replies.at(-1).body.msg_id === '23');
  assert.deepEqual(turns.slice(beforeVoice).map(t=>t.text),['你还记得我吗？','谢谢']);
  assert.equal(turns.at(-1).id,turns.at(-2).id);
  assert.deepEqual(speech,[{model:'speaker',voice:'custom-voice',input:'我听到了。',speed:1.15,response_format:'pcm'}]);
  assert.ok(requests.some(r=>r.path === '/v1/audio/speech' && r.authorization === 'Bearer speech-key'));
  const audio = Buffer.from(uploads.at(-1).body.file_data,'base64');
  assert.ok(isSilk(audio));
  assert.equal(getDuration(audio),200);
  assert.ok((await decode(audio,24000)).data.length >= 9600);
  assert.equal(uploads.at(-1).body.file_type,3);
  assert.equal(replies.at(-2).body.msg_type,7);
  assert.equal(replies.at(-2).body.media.file_info,'test-image-info');
  assert.equal(replies.at(-1).body.content,'我听到了。');
  dispatch('visitor','24',{content:'',attachments:[{content_type:'audio/silk',url:'unused'}]});
  await until(()=>replies.at(-1).body.msg_id === '24');
  assert.match(replies.at(-1).body.content,/配置语音识别/);
  assert.equal(turns.length,beforeVoice+2);
  await engine.voice.update({...voiceConfig,mode:'both'},'阿澈');
  dispatch('visitor','25');
  await until(()=>replies.filter(r=>r.body.msg_id === '25').length === 2);
  const both = replies.slice(-2).map(r=>r.body);
  assert.equal(both[0].content,'我听到了。');
  assert.equal(both[1].msg_type,7);
  assert.notEqual(both[0].msg_seq,both[1].msg_seq);
  await engine.voice.update({...voiceConfig,mode:'both',model:'unavailable'},'阿澈');
  dispatch('visitor','26');
  await until(()=>official.status().lastMessage.status === '语音失败，已发回原文');
  assert.equal(replies.filter(r=>r.body.msg_id === '26').length,1);
  assert.match(official.status().lastError,/503/);
  await engine.voice.update({...voiceConfig,mode:'voice'},'阿澈');
  dispatch('visitor','27');
  await until(()=>replies.at(-1).body.msg_id === '27' && replies.at(-1).body.content === '我听到了。');
  assert.equal(replies.at(-2).body.msg_type,7);
  assert.equal(turns.length,beforeVoice+5);
  assert.match(engine.voice.status('阿澈').lastDelivery.error,/QQ 错误码 123456/);
  const originalFetch = globalThis.fetch;
  const cdn = 'https://multimedia.nt.qq.com.cn/test-voice';
  let downloads = 0;
  t.mock.method(globalThis,'fetch',(url,options) => {
    if (String(url) !== cdn) return originalFetch(url,options);
    downloads++;
    assert.equal(options.headers,undefined);
    return new Response(audio);
  });
  await engine.voice.update({...voiceConfig,asrEndpoint:base,asrModel:'listener',asrKey:'listen-key'},'阿澈');
  dispatch('visitor','28',{content:'',attachments:[{content_type:'audio/silk',url:cdn}]});
  await until(()=>replies.at(-1).body.msg_id === '28');
  assert.equal(replies.at(-1).body.msg_type,7);
  assert.equal(turns.at(-1).text,'上一句你说什么？');
  assert.equal(recognized.length,1);
  assert.match(recognized[0],/voice.wav/);
  assert.equal(downloads,1);
  assert.ok(requests.some(r=>r.path === '/v1/audio/transcriptions' && r.authorization === 'Bearer listen-key'));
  const fishConfig = {...engine.voice.status('阿澈'), provider:'fish', endpoint:base + '/custom/fish/tts?region=test',
    model:'s2-pro', male:'male-reference-id', female:'female-reference-id', apiKey:'fish-secret'};
  await engine.voice.update(fishConfig,'阿澈');
  engine.voice = await VoiceSettings.open(dir);
  assert.equal(engine.voice.status('阿澈').provider,'fish');
  dispatch('visitor','29',voice);
  await until(()=>replies.at(-1).body.msg_id === '29');
  assert.deepEqual(fishRequests[0],{model:'s2-pro',authorization:'Bearer fish-secret',
    body:{text:'我听到了。',reference_id:'male-reference-id',format:'pcm',sample_rate:24000,prosody:{speed:1.15}}});
  assert.equal(replies.at(-1).body.msg_type,7);
  assert.equal(uploads.at(-1).body.file_type,3);
  assert.ok(isSilk(Buffer.from(uploads.at(-1).body.file_data,'base64')));
  engine.gender = 'female';
  await engine.voice.update({...fishConfig,emotion:false,apiKey:''},'阿澈');
  dispatch('visitor','30',voice);
  await until(()=>replies.at(-1).body.msg_id === '30');
  assert.equal(fishRequests[1].body.reference_id,'female-reference-id');
  assert.equal(fishRequests[1].body.prosody.speed,1);
  assert.equal(fishRequests[1].authorization,'Bearer fish-secret');
  dispatch('visitor','31',{content:'我用文字说话'});
  await until(()=>replies.at(-1).body.msg_id === '31');
  assert.equal(replies.at(-1).body.content,'我听到了。');
  assert.equal(fishRequests.length,2);
  assert.match(engine.voice.status('阿澈').lastDelivery.status,/按文字来信回复/);
  assert.equal(official.status().lastMessage.inputType,'文字');
  engine.abort = new AbortController();
  const preview = await engine.voice.preview(engine);
  const previewWav = Buffer.from(preview.audio.split(',')[1],'base64');
  assert.equal(previewWav.toString('ascii',8,12),'WAVE');
  assert.equal(previewWav.readUInt32LE(24),24000);
  assert.equal(fishRequests.at(-1).body.reference_id,'female-reference-id');
  assert.equal(fishRequests.at(-1).body.text,'你好，这是一条语音测试。');
  await engine.voice.update({...fishConfig,model:'no-credit'},'阿澈');
  dispatch('visitor','32',voice);
  await until(()=>official.status().lastMessage.status === '语音失败，已发回原文');
  assert.equal(replies.at(-1).body.msg_id,'32');
  assert.equal(replies.at(-1).body.content,'我听到了。');
  assert.match(official.status().lastError,/Fish Audio.*402.*额度/);
  assert.ok(!JSON.stringify(official.status()).includes('private-fish-details'));
  assert.equal(official.status().lastMessage.inputType,'语音');
  assert.match(engine.voice.status('阿澈').lastDelivery.error,/402/);
  await assert.rejects(engine.voice.preview(engine),/HTTP 402/);
  assert.equal(engine.voice.status('阿澈').lastDelivery.status,'试听失败');
  engine.scheduleCatalog = async () => [
    {id:'schedule-weather',title:'每日天气',status:'active',prompt:'private prompt'},
    {id:'schedule-personal',title:'私人任务',status:'active'}
  ];
  const pushConfig = {action:'schedulePush', appId:qq.appId, openId:'visitor', taskIds:['schedule-weather']};
  assert.deepEqual((await official.update({action:'scheduleCatalog'}))[0],
    {id:'schedule-weather',title:'每日天气',status:'active'});
  await assert.rejects(official.update({...pushConfig, openId:'outsider'}),/已授权/);
  await assert.rejects(official.update({...pushConfig, taskIds:['deleted']}),/已删除/);
  await official.update(pushConfig);
  assert.deepEqual((await managedQQ(dir)).schedulePush,{openId:'visitor',taskIds:['schedule-weather']});
  let onEvent;
  observeScheduleReplies({on(name,callback) {assert.equal(name,'session/event'); onEvent=callback;}},official);
  const session = {id:'schedule-session'};
  const singleReminder = '[SCHEDULE REMINDER]\nframing\nschedule_id_json: "schedule-weather"\nreminder_prompt_json: "今日天气"';
  const batch = '[SCHEDULE REMINDER BATCH]\nframing\nreminders_json: ' +
    JSON.stringify([{schedule_id:'schedule-weather'},{schedule_id:'schedule-personal'}]);
  let turnNumber = 0;
  function completeScheduledTurn({prompt = singleReminder, mixed = false, kind = 'schedule', reason = 'completed'} = {}) {
    const turn = ++turnNumber;
    const event = (type,data) => onEvent(session,{type,data});
    event('turn/start',{turn});
    event('user/message',{source:{kind},content:[{type:'text',text:prompt}]});
    event('user/message',{source:{kind:'runtime-context'},content:[]});
    if (mixed) event('user/message',{source:{kind:'user'},content:[{type:'text',text:'私人聊天'}]});
    event('assistant/message',{turn,message:{content:[{type:'text',text:'准备调用工具'},{type:'tool-call'}]}});
    event('assistant/message',{turn,message:{content:[{type:'text',text:'今天晴，18 到 24 度。'}]}});
    event('turn/end',{turn,reason:{kind:reason}});
    event('turn/end',{turn,reason:{kind:reason}});
  }
  const beforePush = replies.length;
  completeScheduledTurn({kind:'user'});
  completeScheduledTurn({mixed:true});
  completeScheduledTurn({prompt:batch});
  completeScheduledTurn({reason:'error'});
  completeScheduledTurn();
  await until(()=>official.status().lastPush?.status === 'QQ 接口已接受推送');
  assert.deepEqual(replies.slice(beforePush),[{
    path:'/v2/users/visitor/messages',body:{content:'今天晴，18 到 24 度。',msg_type:0}
  }]);
  await official.update({...pushConfig,taskIds:[]});
  completeScheduledTurn();
  engine.harnessRouting.conversation = (_route,_appId,sender,_signal,bindSchedule) => ({complete:async () => {
    await bindSchedule([sender === 'visitor' ? 'schedule-weather' : 'schedule-friend']);
    return '已创建定时任务。';
  }});
  dispatch('outsider','33',{content:'每天推送'});
  dispatch('visitor','34',{content:'每天推送天气'});
  dispatch('friend','35',{content:'每天推送日程'});
  await until(()=>replies.some(r=>r.body.msg_id === '34') && replies.some(r=>r.body.msg_id === '35'));
  const bindings = await loadScheduleRoutes(dir);
  assert.deepEqual(bindings,{'1234':{'schedule-weather':'visitor','schedule-friend':'friend'}});
  const restarted = createQQSettings({dataDir:dir,qq:await managedQQ(dir)},engine,
    () => ({status:()=>({}),close(){}}),undefined,bindings);
  assert.equal(restarted.scheduleTarget(['schedule-weather']).openId,'visitor');
  assert.equal(restarted.scheduleTarget(['schedule-friend']).openId,'friend');
  assert.equal(restarted.scheduleTarget(['schedule-weather','schedule-friend']),null);
  await restarted.close();
  const beforeAutomatic = replies.length;
  completeScheduledTurn();
  await until(()=>replies.length === beforeAutomatic + 1);
  assert.deepEqual(replies.at(-1),{
    path:'/v2/users/visitor/messages',body:{content:'今天晴，18 到 24 度。',msg_type:0}
  });
  await official.update({action: 'disconnect'});
  assert.equal(replies.length,beforePush+4);
  assert.equal(official.status().mode, 'disabled');
  assert.equal((await managedQQ(dir)).enabled, false);
  assert.equal((await loadConfig(configFile)).qq.enabled, false);
  assert.ok(requests.some(req => req.path === '/gateway' && req.authorization === 'QQBot local-token'));
});
