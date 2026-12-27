import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Companion } from '../src/engine.js';
import { OpenAICompatible } from '../src/llm.js';
import { OneBot, verifySignature } from '../src/qq.js';
import { VoiceSettings } from '../src/voice.js';
import { encode, isSilk, isWav } from 'silk-wasm';
import { pcmToWav } from '@tencent-connect/qqbot-nodejs/protocol';
import { startServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { apply } from '../src/plugin.js';

async function fixture(t, llm = {complete:async ()=>'你好'}) {
  const dir = await mkdtemp(join(tmpdir(),'companion-'));
  const config = {dataDir:dir,port:0,token:'a'.repeat(32),tokenEnv:'COMPANION_TEST_TOKEN',heartbeatMs:60000,ownerId:'owner',character:{name:'澜',persona:'友善'},llm:{baseUrl:'http://127.0.0.1:1/v1',model:'mock',apiKeyEnv:'COMPANION_TEST_KEY',timeoutMs:100,maxTokens:20},qq:{enabled:false}};
  const engine = await new Companion(config,llm).start();
  t.after(async()=>{await engine.stop();await rm(dir,{recursive:true,force:true});});
  return {config,engine};
}
test('memory survives restart; identities stay isolated; deletion persists', async t=>{
  const {config,engine} = await fixture(t); const m = await engine.remember('owner','喜欢茶');
  await engine.chat('owner','谢谢'); assert.equal(engine.user('qq:2').memories.length,0);
  await engine.stop(); const next = await new Companion(config,{complete:async()=> 'ok'}).start();
  try { assert.equal(next.user('owner').memories[0].text,'喜欢茶'); assert.equal(next.user('owner').history.length,2); await next.forget('owner',m.id); await next.clear('owner'); assert.equal(JSON.parse(await readFile(next.path)).users.owner,undefined); } finally {await next.stop();}
});
test('character gender persists across restart and is used in the next model prompt', async t => {
  const {config, engine} = await fixture(t);
  assert.equal(engine.gender, 'female');
  await assert.rejects(engine.setGender('invalid'));
  await engine.setGender('male');
  await engine.stop();
  const restored = await new Companion(config, {complete: async messages => {
    assert.match(messages[0].content, /角色性别：男/);
    return '你好';
  }}).start();
  try {
    assert.equal(restored.gender, 'male');
    await restored.chat('owner', '你好');
    await restored.setGender('female');
    assert.equal(restored.gender, 'female');
  } finally { await restored.stop(); }
});
test('renaming the character survives restart and updates its introduction without losing memories', async t => {
  const {engine, config} = await fixture(t);
  config.character.persona = '你是澜，温暖且友善。';
  assert.equal(engine.characterName, '澜');
  await engine.remember('owner','喜欢花');
  assert.equal(await engine.setCharacterName('  小葵  '), '小葵');
  for (const bad of [undefined, '', '  ', '分\n行', '长'.repeat(49)]) await assert.rejects(engine.setCharacterName(bad));
  await engine.stop();
  const restored = await new Companion(config, {complete: async ([prompt]) => {
    assert.match(prompt.content, /你是小葵，温暖且友善。/);
    assert.match(prompt.content, /当前角色名字：小葵/);
    assert.match(prompt.content, /喜欢花/);
    return '你好';
  }}).start();
  try { assert.equal(restored.characterName,'小葵'); await restored.chat('owner','你好'); }
  finally { await restored.stop(); }
});
test('account characters inherit once, tick independently and reject invalid or failed state edits', async t => {
  const {engine} = await fixture(t);
  await engine.setCharacterName('桌面');
  await engine.setSimulatedState({mood:0.5,energy:60,trust:20,bpm:100});
  await engine.ensureCharacter('secondary');
  const initial = engine.snapshot();
  assert.deepEqual(engine.snapshot('secondary'),initial);
  assert.equal(engine.nameFor('secondary'),'桌面');
  await engine.setSimulatedState({mood:-0.7,energy:10,trust:3,bpm:140},'secondary');
  await engine.chat('owner','喜欢',undefined,'','secondary');
  assert.deepEqual(engine.snapshot(),initial);
  assert.equal(engine.snapshot('secondary').trust,3.1);
  await engine.ensureCharacter('secondary');
  await engine.tick(Date.now()+60000);
  assert.ok(engine.snapshot().energy > 60);
  assert.ok(engine.snapshot('secondary').energy < 11);
  assert.ok(engine.snapshot('secondary').bpm >= 137);
  const before = engine.snapshot('secondary');
  for (const bad of [{mood:2},{bpm:44.5},{lastTick:1},{energy:null},{trust:-1},{},null]) {
    await assert.rejects(engine.setSimulatedState(bad,'secondary'));
  }
  t.mock.method(engine,'save',async()=>{throw new Error('disk full');});
  await assert.rejects(engine.setSimulatedState({trust:5},'secondary'),/disk full/);
  assert.deepEqual(engine.snapshot('secondary'),before);
});
test('paginated memories remain isolated and failed writes roll back', async t => {
  const {engine} = await fixture(t);
  await engine.remember('qq:42', 'private');
  for (let i = 0; i < 21; i++) await engine.remember('owner', String(i));
  const first = await engine.listMemories('owner');
  assert.equal(first.total, 21);
  assert.equal(first.nextOffset, 20);
  assert.equal(first.items[0].text, '20');
  const last = await engine.listMemories('owner', first.nextOffset);
  assert.deepEqual(last.items.map(m => m.text), ['0']);
  assert.equal(last.nextOffset, null);
  t.mock.method(engine, 'save', async () => { throw new Error('disk full'); });
  await assert.rejects(engine.remember('owner', 'unsaved'), /disk full/);
  await assert.rejects(engine.forget('owner', first.items[0].id), /disk full/);
  assert.deepEqual(await engine.listMemories('owner'), first);
});
test('failed model turn does not append history; serial turns see prior response',async t=>{
  let n=0; const lengths=[];
  const {engine}=await fixture(t,{complete:async messages=>{lengths.push(messages.length); if (++n===1) throw new Error('offline');return 'ok';}});
  await assert.rejects(engine.chat('owner','first')); assert.equal(engine.user('owner').history.length,0);
  await Promise.all([engine.chat('owner','second'),engine.chat('owner','third')]); assert.deepEqual(lengths,[2,2,4]);
});
test('exclusive data lock and malformed state fail safely',async t=>{
  const {config,engine}=await fixture(t); await assert.rejects(new Companion(config,{}).start(),{code:'EEXIST'});
  await engine.stop();await writeFile(join(config.dataDir,'state.json'),'broken'); await assert.rejects(new Companion(config,{}).start());
  assert.equal(await readFile(join(config.dataDir,'state.json'),'utf8'),'broken');
});
test('a killed engine leaves a recoverable legacy PID marker; only one competing process takes over', {timeout:20000}, async t => {
  const {config,engine} = await fixture(t);
  await engine.remember('owner','重启后保留');
  await engine.stop();
  const program = [
    'import {Companion} from ' + JSON.stringify(new URL('../src/engine.js', import.meta.url).href) + ';',
    'const engine = new Companion(JSON.parse(process.argv[1]), {});',
    'try { await engine.start(); } catch(e) { process.send({error:e.message, code:e.code}); process.disconnect(); }',
    'if (engine.ownsLock) {',
    '  process.once("message",async()=>{await engine.stop(); process.disconnect();});',
    '  process.send({memory:engine.user("owner").memories[0].text});',
    '}'
  ].join('\n');
  const children = [];
  function launch() {
    const child = spawn(process.execPath,['--input-type=module','-e',program,JSON.stringify(config)],
      {stdio:['ignore','ignore','inherit','ipc'],windowsHide:true});
    children.push(child);
    return {child, message:once(child,'message').then(([m])=>m), exit:once(child,'exit')};
  }
  t.after(()=>{for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill();});
  const original = launch();
  assert.equal((await original.message).memory,'重启后保留');
  original.child.kill('SIGKILL');
  await original.exit;
  const marker = join(config.dataDir,'engine.lock');
  assert.equal(await readFile(marker,'utf8'),String(original.child.pid));
  const attempts = Array.from({length:5},launch);
  const outcomes = await Promise.all(attempts.map(a=>a.message));
  assert.equal(outcomes.filter(m=>m.memory === '重启后保留').length,1);
  const winner = attempts[outcomes.findIndex(m=>m.memory)];
  assert.equal(await readFile(marker,'utf8'),String(winner.child.pid));
  for (const result of outcomes.filter(m=>!m.memory)) {
    assert.equal(result.code,'EEXIST');
    assert.ok(result.error.includes(String(winner.child.pid)));
  }
  winner.child.send('stop');
  await Promise.all(attempts.map(a=>a.exit));
  await assert.rejects(readFile(marker),{code:'ENOENT'});
});

test('reload waits for disposal; an unreadable owner identity is preserved',async t=>{
  const {engine,config} = await fixture(t);
  const next = new Companion(config,{});
  const start = next.start();
  await new Promise(resolve=>setTimeout(resolve,200));
  await Promise.all([engine.stop(),engine.stop()]);
  await start;
  await engine.stop();
  const marker = join(config.dataDir,'engine.lock');
  assert.equal(await readFile(marker,'utf8'),String(process.pid));
  await next.stop();
  await writeFile(marker,'');
  await assert.rejects(new Companion(config,{}).start(),/缺少有效进程号/);
  assert.equal(await readFile(marker,'utf8'),'');
});
test('heartbeat recovers and clamps after idle time; input validation',async t=>{
  const {engine}=await fixture(t); engine.data.state.mood=-1; engine.data.state.energy=0;
  await engine.tick(Date.now()+86400000); assert.ok(engine.snapshot().mood > -.01); assert.equal(engine.snapshot().energy,100);
  await assert.rejects(engine.chat('__proto__','hi')); await assert.rejects(engine.chat('owner','')); await assert.rejects(engine.remember('owner','x'.repeat(1001)));
});
test('OpenAI HTTP request shape, status handling, response validation',async()=>{
  process.env.COMPANION_TEST_KEY='fake'; const abort=new AbortController();
  const c={baseUrl:'http://localhost/v1/',apiKeyEnv:'COMPANION_TEST_KEY',model:'mock',timeoutMs:100,maxTokens:20};
  const llm=new OpenAICompatible(c,async (url,opts)=>{assert.equal(url,'http://localhost/v1/chat/completions'); assert.equal(opts.headers.Authorization,'Bearer fake');assert.equal(JSON.parse(opts.body).stream,false);return Response.json({choices:[{message:{content:'hello'}}]});});
  assert.equal(await llm.complete([],abort.signal),'hello');
  await assert.rejects(new OpenAICompatible(c,async()=>new Response('secret',{status:401})).complete([],abort.signal),/LLM HTTP 401/);
  await assert.rejects(new OpenAICompatible(c,async()=>Response.json({})).complete([],abort.signal),/Invalid LLM/);
});
test('real HTTP model transport and timeout cancellation',async t=>{
  process.env.COMPANION_TEST_KEY='fake';
  const server=createServer((req,res)=>{
    if(req.url==='/slow/chat/completions') return;
    assert.equal(req.url,'/v1/chat/completions');
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:'wire reply'}}]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const base=`http://127.0.0.1:${server.address().port}`;
  const config={baseUrl:base+'/v1',model:'mock',apiKeyEnv:'COMPANION_TEST_KEY',maxTokens:20,timeoutMs:1000};
  assert.equal(await new OpenAICompatible(config).complete([],new AbortController().signal),'wire reply');
  await assert.rejects(new OpenAICompatible({...config,baseUrl:base+'/slow',timeoutMs:20}).complete([],new AbortController().signal),{name:'TimeoutError'});
});
test('OneBot signature, allowlist, shared owner identity, literal text and dedupe',async t=>{
  const {engine}=await fixture(t); const raw=Buffer.from('{}'); const sig='sha1='+createHmac('sha1','secret').update(raw).digest('hex');
  assert.equal(verifySignature(raw,sig,'secret'),true); assert.equal(verifySignature(raw,'bad','secret'),false);
  let sends=0;const q=new OneBot({baseUrl:'http://localhost:3000',allowedUsers:['123'],ownerQQ:'123',tokenEnv:'QQ_TEST'},engine,async (_url,opts)=>{sends++; assert.equal(JSON.parse(opts.body).message[0].type,'text');return Response.json({status:'ok',retcode:0});});
  const event={post_type:'message',message_type:'private',self_id:999,user_id:123,message_id:1,time:Date.now()/1000,message:[{type:'text',data:{text:'hello'}}]};
  assert.deepEqual(await q.receive({...event,user_id:456}),{ignored:true});
  assert.deepEqual(await q.receive({...event,message_type:'group'}),{ignored:true});
  assert.deepEqual(await q.receive(event),{sent:true});assert.deepEqual(await q.receive(event),{duplicate:true}); assert.equal(sends,1);assert.equal(engine.user('owner').history.length,2);
});
test('OneBot private replies use the referenced bot message and isolate the sender',async t=>{
  const calls = [], outgoing = [];
  const {engine} = await fixture(t,{complete:async messages=>{
    calls.push(messages);
    return '机器人答复第'+calls.length+'条';
  }});
  const bot = new OneBot({baseUrl:'http://localhost',allowedUsers:['123','456'],ownerQQ:'123'},engine,async (_url,opts)=>{
    outgoing.push(JSON.parse(opts.body));
    return Response.json({status:'ok',retcode:0,data:{message_id:outgoing.length}});
  });
  const send = (user_id, text, ref) => bot.receive({
    post_type:'message',message_type:'private',self_id:999,user_id,time:Date.now()/1000,message_id:100+outgoing.length,
    message:[...(ref ? [{type:'reply',data:{id:ref}},{type:'at',data:{qq:'999'}}] : []),{type:'text',data:{text}}]
  });
  await send(123,'甲');
  await send(123,'乙');
  await send(123,'这个怎么做？','1');
  const question = calls.at(-1).at(-1);
  assert.equal(question.role,'user');
  assert.match(question.content,/机器人答复第1条/);
  assert.match(question.content,/这个怎么做？/);
  assert.doesNotMatch(question.content,/答复第2条/);
  assert.equal(engine.user('owner').history.at(-2).content,'这个怎么做？');
  await send(456,'这条说了什么？','1');
  assert.equal(calls.length,3);
  assert.match(outgoing.at(-1).message[0].data.text,/没能读取/);
});

test('OneBot recognizes signed-in peer audio, replies in kind and retains the same conversation', async t => {
  const {engine, config} = await fixture(t);
  engine.voice = await VoiceSettings.open(config.dataDir);
  const heard = [], spoken = [], sent = [];
  const http = createServer(async (req,res) => {
    if (req.url === '/v1/audio/transcriptions') {
      const form = await new Response(req, {headers:req.headers}).formData();
      heard.push({auth:req.headers.authorization, model:form.get('model'), file:Buffer.from(await form.get('file').arrayBuffer())});
      res.setHeader('content-type','application/json');
      return res.end(JSON.stringify({text:heard.length === 1 ? '今天开心' : ''}));
    }
    assert.equal(req.url,'/custom/tts/?version=2&voice=custom%2Fname');
    const speech = await new Response(req).json();
    spoken.push(speech);
    res.setHeader('content-type','audio/pcm');
    res.end(Buffer.alloc(4800));
  });
  await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));
  t.after(()=>{http.closeAllConnections();return new Promise(resolve=>http.close(resolve));});
  const base = 'http://127.0.0.1:' + http.address().port;
  const current = engine.voice.status('澜');
  assert.equal(current.mode,'follow');
  const endpoint = base + '/custom/tts/?version=2&voice=custom%2Fname';
  await engine.voice.update({...current,endpoint,model:'speaker',female:'voice-one',emotion:false,
    asrEndpoint:base,asrModel:'listener',asrKey:'listen-key'},'澜');
  engine.voice = await VoiceSettings.open(config.dataDir);
  assert.equal(engine.voice.status('澜').endpoint,endpoint);
  const silk = await encode(Buffer.alloc(4800),24000);
  const bot = new OneBot({baseUrl:base,allowedUsers:['123'],ownerQQ:'123'},engine,async (url,opts)=>{
    if (url.endsWith('/get_record')) {
      assert.deepEqual(JSON.parse(opts.body),{file:'voice.amr',out_format:'wav'});
      return Response.json({retcode:0,data:{base64:Buffer.concat([Buffer.from('#!AMR\n'), silk.data]).toString('base64')}});
    }
    sent.push(JSON.parse(opts.body).message[0]);
    return Response.json({status:'ok',retcode:0});
  });
  const event = {post_type:'message',message_type:'private',self_id:999,user_id:123,message_id:40,time:Date.now()/1000,
    message:[{type:'record',data:{file:'voice.amr'}}]};
  await bot.receive({...event,user_id:321});
  await bot.receive(event);
  await bot.receive(event);
  await bot.receive({...event,message_id:41,message:[{type:'text',data:{text:'你呢'}}]});
  assert.deepEqual(heard.map(x=>[x.auth,x.model]),[['Bearer listen-key','listener']]);
  assert.equal(heard[0].file.toString('ascii',8,12),'WAVE');
  assert.equal(heard[0].file.readUInt32LE(24),24000);
  assert.deepEqual(spoken,[{model:'speaker',input:'你好',voice:'voice-one',speed:1,response_format:'pcm'}]);
  assert.deepEqual(sent.map(s=>s.type),['record','text']);
  assert.ok(isSilk(Buffer.from(sent[0].data.file.slice(9),'base64')));
  assert.deepEqual(engine.user('owner').history.map(m=>m.content),['今天开心','你好','你呢','你好']);
  await bot.receive({...event,message_id:42});
  assert.match(sent[2].data.text,/没能听清/);
  assert.equal(engine.user('owner').history.length,4);
  assert.equal(spoken.length,1);
});

test('Fish requests PCM, tolerates streamed WAV, and reports invalid audio metadata without response text', async t => {
  const {engine,config} = await fixture(t);
  engine.voice = await VoiceSettings.open(config.dataDir);
  const pcm = Buffer.alloc(9600);
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(9000 * Math.sin(i / 10)),2*i);
  const wav = pcmToWav(pcm,24000);
  let responseAudio = pcm;
  let responseType = 'audio/pcm';
  const server = createServer(async (req,res) => {
    const body = await new Response(req).json();
    assert.equal(body.format,'pcm');
    assert.equal(body.sample_rate,24000);
    res.setHeader('Content-Type',responseType);
    res.write(responseAudio.subarray(0,13));
    res.end(responseAudio.subarray(13));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections(); return new Promise(resolve=>server.close(resolve));});
  await engine.voice.update({...engine.voice.status('澜'),provider:'fish',model:'s2.1-pro-free',
    endpoint:'http://127.0.0.1:' + server.address().port + '/v1/tts'},'澜');
  const expected = await engine.voice.preview(engine);
  const decoded = Buffer.from(expected.audio.split(',')[1],'base64');
  assert.ok(isWav(decoded));
  assert.ok(decoded.subarray(44).some(value=>value !== 0));
  responseAudio = wav;
  responseType = 'audio/wav';
  assert.deepEqual(await engine.voice.preview(engine),expected);
  // Fish's current stream header and its former zero-length header.
  for (const [riffSize,dataSize] of [[0xffffffff,0xffffffff],[36,0],[0,0],[0xffffffff,9600]]) {
    responseAudio = Buffer.from(wav);
    responseAudio.writeUInt32LE(riffSize,4);
    responseAudio.writeUInt32LE(dataSize,40);
    assert.equal(isWav(responseAudio),false);
    assert.deepEqual(await engine.voice.preview(engine),expected);
  }
  // Optional, odd-sized metadata chunks must be walked with their padding.
  const junk = Buffer.alloc(12);
  junk.write('JUNK'); junk.writeUInt32LE(3,4);
  responseAudio = Buffer.concat([wav.subarray(0,36),junk,wav.subarray(36)]);
  responseAudio.writeUInt32LE(0xffffffff,4);
  responseAudio.writeUInt32LE(0xffffffff,52);
  assert.deepEqual(await engine.voice.preview(engine),expected);
  for (const invalid of [wav.subarray(0,100), wav.subarray(0,44), Buffer.alloc(0), Buffer.from('not audio')]) {
    responseAudio = invalid;
    await assert.rejects(engine.voice.preview(engine),/音频数据无效/);
  }
  responseAudio = Buffer.from(wav.subarray(0,wav.length - 1));
  responseAudio.writeUInt32LE(0xffffffff,4);
  responseAudio.writeUInt32LE(0xffffffff,40);
  await assert.rejects(engine.voice.preview(engine),/音频数据无效/);
  responseType = 'audio/pcm';
  responseAudio = pcm.subarray(0,101);
  await assert.rejects(engine.voice.preview(engine),/audio\/pcm，101 字节/);
  responseAudio = Buffer.alloc(0);
  await assert.rejects(engine.voice.preview(engine),/0 字节/);
  responseType = 'application/octet-stream';
  responseAudio = Buffer.from('{"error":"private-upstream-response"}');
  await assert.rejects(engine.voice.preview(engine),error=>{
    assert.match(error.message,/疑似 JSON/);
    assert.ok(!error.message.includes('private-upstream-response'));
    return true;
  });
  responseType = 'audio/mpeg';
  await assert.rejects(engine.voice.preview(engine),/响应类型 audio\/mpeg/);
});

test('voice secrets stay scoped to each endpoint and character voices survive restart', async t => {
  const {config} = await fixture(t);
  let voice = await VoiceSettings.open(config.dataDir);
  const base = {...voice.status('澜'),endpoint:'https://speaker.example/v1',asrEndpoint:'https://listener.example/v1',
    model:'speech',asrModel:'listener',female:'voice-one',male:'voice-two',apiKey:'speaker-secret',asrKey:'listener-secret'};
  await voice.update(base,'澜');
  await voice.update({...base,character:'小树',female:'leaf'},'小树');
  const legacyPath = join(config.dataDir,'tts.private.json');
  const legacy = JSON.parse(await readFile(legacyPath,'utf8'));
  delete legacy.provider;
  await writeFile(legacyPath,JSON.stringify(legacy));
  voice = await VoiceSettings.open(config.dataDir);
  const status = voice.status('澜');
  assert.equal(status.provider,'openai');
  await assert.rejects(voice.update({...base,provider:'unknown'},'澜'),/配置格式/);
  assert.ok(!JSON.stringify(status).includes('secret'));
  assert.equal(status.hasKey,true); assert.equal(status.hasAsrKey,true);
  assert.equal(status.female,'voice-one'); assert.equal(voice.status('小树').female,'leaf');
  assert.equal(voice.status('新角色名字').female,'leaf');
  await assert.rejects(voice.update(base,'小树'),/已切换/);
  await assert.rejects(voice.update({...base,asrEndpoint:'http://outside.example/v1'},'澜'),/HTTPS/);
  const changed = await voice.update({...status,endpoint:'https://new.example/v1'},'澜');
  assert.equal(changed.hasKey,false); assert.equal(changed.hasAsrKey,true);
  assert.equal(changed.asrEndpoint,'https://listener.example/v1/audio/transcriptions');
  for (const endpoint of ['https://speaker.example','https://speaker.example/v1','https://speaker.example/tts/',
    'https://speaker.example/v1/audio/speech','http://127.0.0.1:8880/']) {
    await voice.update({...base,endpoint:'  ' + endpoint + '  '},'澜');
    voice = await VoiceSettings.open(config.dataDir);
    assert.equal(voice.status('澜').endpoint,endpoint);
  }
});

test('OneBot sends a generated image as an image segment once to the requesting QQ', async t => {
  const {engine} = await fixture(t);
  const generated = [];
  engine.images = {async generate(prompt) {generated.push(prompt);return {buffer:Buffer.from('test')};}};
  const outgoing = [];
  const bot = new OneBot({baseUrl:'http://localhost:3000',allowedUsers:['123']},engine,async (_url,opts) => {
    outgoing.push(JSON.parse(opts.body)); return Response.json({status:'ok',retcode:0});
  });
  const event = {post_type:'message',message_type:'private',self_id:999,user_id:123,message_id:12,time:Date.now()/1000,
    message:[{type:'text',data:{text:'生图：猫'}}]};
  await bot.receive({...event,user_id:456}); await bot.receive(event); await bot.receive(event);
  assert.deepEqual(generated,['猫']);
  assert.deepEqual(outgoing,[{user_id:123,message:[{type:'image',data:{file:'base64://dGVzdA=='}}]}]);
  await bot.receive({...event,message_id:13,message:[{type:'text',data:{text:'自拍'}}]});
  assert.match(generated[1],/澜.*手机自拍.*女性/s);
  assert.equal(outgoing[1].message[0].type,'image');
});
test('QQ follow-ups use chat context, the pending offer or the exact prior image for the same private chat',async t=>{
  const {engine} = await fixture(t, {async complete(messages) {
    const text = messages.at(-1).content;
    assert.match(messages[0].content,/qq_image/);
    if (text === '雪山上有一座灯塔') return '雪地里的灯塔很适合水彩。';
    if (text === '下一张呢') return '我可以给你画一张夜色里的海港。';
    if (messages.some(m=>m.content === '雪山上有一座灯塔')) return '{"qq_image":"雪山上的灯塔，水彩"}';
    return '想看什么图？';
  }});
  const prompts = [];
  engine.images = {async generate(prompt) { prompts.push(prompt); return {buffer:Buffer.from(prompt)}; }};
  const sent = [];
  const bot = new OneBot({baseUrl:'http://localhost:3000',allowedUsers:['123','456']},engine,async (_url,opts)=>{
    sent.push(JSON.parse(opts.body).message[0]); return Response.json({status:'ok',retcode:0});
  });
  let seq=0;
  function say(text, user = 123) {
    return bot.receive({post_type:'message',message_type:'private',self_id:999,user_id:user,message_id:++seq,
      time:Date.now()/1000,message:[{type:'text',data:{text}}]});
  }
  await Promise.all([say('雪山上有一座灯塔'),say('图呢？'),say('图片呢')]);
  assert.deepEqual(prompts,['雪山上的灯塔，水彩']);
  assert.deepEqual(sent.map(s=>s.type),['text','image','image']);
  assert.deepEqual(sent[1],sent[2]);
  await say('图呢？',456);
  assert.match(sent.at(-1).data.text,/想看哪张图/);
  assert.equal(prompts.length,1);
  await say('下一张呢');
  await say('图呢');
  assert.equal(prompts.at(-1),'夜色里的海港');
  await say('换成水彩风格');
  assert.match(prompts.at(-1),/夜色里的海港.*换成水彩风格/s);
});
test('authenticated local API, no browser origin, memory CRUD and QQ HMAC',async t=>{
  const {config,engine}=await fixture(t);process.env.COMPANION_QQ_SECRET='secret';config.qq={enabled:true,allowedUsers:['123'],secretEnv:'COMPANION_QQ_SECRET'};
  const server=await startServer(config,engine);t.after(()=>server.close());const url=`http://127.0.0.1:${server.port}`;
  const headers={Authorization:`Bearer ${config.token}`,'Content-Type':'application/json'};
  assert.equal((await fetch(url+'/state')).status,401);
  assert.equal((await fetch(url+'/state',{headers:{...headers,Origin:'http://evil'}})).status,403);
  assert.equal((await fetch(url+'/state',{headers})).status,200);
  assert.equal((await fetch(url+'/onebot',{method:'POST',body:'{}'})).status,401);
  const signature='sha1='+createHmac('sha1','secret').update('{}').digest('hex');
  assert.equal((await fetch(url+'/onebot',{method:'POST',headers:{'X-Signature':signature},body:'{}'})).status,200);
  const m=await (await fetch(url+'/memories',{method:'POST',headers,body:JSON.stringify({text:'tea'})})).json();assert.ok(m.id);
  assert.equal((await (await fetch(url+'/memories',{headers})).json()).length,1);
  await fetch(url+'/forget',{method:'POST',headers,body:JSON.stringify({id:m.id})});
  assert.equal((await (await fetch(url+'/memories',{headers})).json()).length,0);
  assert.equal((await fetch(url+'/chat',{method:'POST',headers,body:JSON.stringify({text:'hi'})})).status,200);
});
test('config validation and plugin tools/disposal on a host-shaped context',async t=>{
  const {config,engine}=await fixture(t);await engine.stop();process.env.COMPANION_TEST_TOKEN=config.token;
  const path=join(config.dataDir,'config.json');await writeFile(path,JSON.stringify(config));await loadConfig(path);
  const tools=[];
  const dispose=await apply({tools:{register:tool=>tools.push(tool)}},{configPath:path});
  const byName = new Map(tools.map(tool => [tool.name,tool.execute]));
  assert.ok(JSON.parse(await byName.get('companion_state')()).bpm);
  const saved = JSON.parse(await byName.get('companion_remember')({text:'喜欢乌龙茶'}));
  assert.deepEqual(JSON.parse(await byName.get('companion_memories')({})).items,[saved]);
  assert.equal(await byName.get('companion_forget')({id:saved.id}), '已删除这条记忆。');
  assert.equal(await byName.get('companion_forget')({id:saved.id}), '未找到这条记忆。');
  await dispose();await assert.rejects(readFile(join(config.dataDir,'engine.lock')),{code:'ENOENT'});
  await writeFile(path,JSON.stringify({...config,llm:{...config.llm,baseUrl:'http://remote.invalid'}}));await assert.rejects(loadConfig(path),/HTTPS/);
});
