import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pcmToWav, stripAmrHeader } from '@tencent-connect/qqbot-nodejs/protocol';

export class VoiceError extends Error {}

const defaultVoices = {female:'alloy', male:'onyx'};
const defaults = {mode:'follow', endpoint:'', model:'', apiKey:'', asrEndpoint:'', asrModel:'', asrKey:'', emotion:true, profiles:[]};

function audioEndpoint(value, method) {
  if (!value.trim()) return '';
  let url;
  try { url = new URL(value); } catch { throw new VoiceError('请输入完整的语音服务地址。'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password ||
      (method !== 'speech' && url.search) || url.hash) {
    throw new VoiceError('远程语音服务需要 HTTPS。本机服务可使用 HTTP，密钥请填入 API Key 栏。');
  }
  if (method === 'speech') return value.trim();
  const path = url.pathname.replace(/\/+$/, '');
  const suffix = '/audio/' + method;
  url.pathname = path.endsWith(suffix) ? path : (path || '/v1') + suffix;
  return url.href;
}

function voiceProblem(error, stage) {
  if (error instanceof VoiceError) return error.message;
  if (error?.name === 'TimeoutError') return '语音服务请求超时，请稍后再试。';
  const codes = [];
  if (Number.isInteger(error?.httpStatus)) codes.push('HTTP ' + error.httpStatus);
  if (Number.isInteger(error?.bizCode)) codes.push('QQ 错误码 ' + error.bizCode);
  const network = error?.cause?.code ?? error?.code;
  if (['ENOTFOUND','ECONNREFUSED','ECONNRESET','ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT',
    'CERT_HAS_EXPIRED','UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(network)) codes.push(network);
  return stage + '失败' + (codes.length ? '（' + codes.join('，') + '）' : '') + '。';
}

function finishWavStream(audio) {
  if (audio.length < 44 || audio.toString('ascii',0,4) !== 'RIFF' ||
      audio.toString('ascii',8,12) !== 'WAVE') return;
  const riffSize = audio.readUInt32LE(4);
  let offset = 12;
  while (offset + 8 <= audio.length) {
    const id = audio.toString('ascii',offset,offset + 4);
    const size = audio.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (id === 'data' && (size === 0 || size === 0xffffffff)) {
      // Fish streams use unknown lengths, and older servers use an empty
      // WAV header. Once the response has ended, the remaining bytes are PCM.
      if (riffSize === 0 || riffSize === 0xffffffff || riffSize === start - 8) {
        audio.writeUInt32LE(audio.length - start,offset + 4);
        audio.writeUInt32LE(audio.length - 8,4);
      }
      return;
    }
    if (start + size > audio.length) return;
    offset = start + size + size % 2;
  }
  if (offset === audio.length && (riffSize === 0 || riffSize === 0xffffffff)) {
    audio.writeUInt32LE(audio.length - 8,4);
  }
}

function audioDetails(audio, type) {
  let format = '无文件头';
  const head = audio.toString('ascii',0,12);
  if (head.startsWith('RIFF') && head.slice(8) === 'WAVE') {
    format = 'WAV，声明长度 ' + (audio.readUInt32LE(4) + 8);
  } else if (head.startsWith('RF64')) format = 'RF64';
  else if (head.startsWith('ID3') || (audio[0] === 255 && (audio[1] & 224) === 224)) format = 'MP3/AAC';
  else if (head.startsWith('OggS')) format = 'Ogg';
  else if (head.startsWith('fLaC')) format = 'FLAC';
  else if (/^\s*[\[{]/.test(head)) format = '疑似 JSON';
  else if (/^\s*</.test(head)) format = '疑似网页';
  return '（响应类型 ' + (type || '未提供') + '，' + audio.length + ' 字节，' + format + '）';
}

async function synthesize(config, text, voice, speed, signal, onStage = () => {}) {
  if (!config.endpoint || !config.model || !voice) throw new VoiceError('请填写语音服务地址、模型和当前角色音色并保存。');
  onStage('正在请求语音服务');
  const headers = {'Content-Type':'application/json'};
  if (config.apiKey) headers.Authorization = 'Bearer ' + config.apiKey;
  let body = {model:config.model, voice, input:text, speed, response_format:'pcm'};
  if (config.provider === 'fish') {
    headers.model = config.model;
    body = {text, reference_id:voice, format:'pcm', sample_rate:24000, prosody:{speed}};
  }
  const response = await fetch(config.endpoint, {method:'POST', headers, redirect:'error',
    body:JSON.stringify(body),
    signal:AbortSignal.any([signal, AbortSignal.timeout(60000)])});
  if (!response.ok) {
    await response.body?.cancel();
    if (config.provider === 'fish') {
      const hints = {401:'请检查 Fish Audio API Key。',402:'请检查 Fish Audio 额度或模型访问权限。',
        404:'请检查 Fish Audio 完整接口地址。',422:'请检查 Fish Audio 模型名称和音色 reference_id。',
        429:'Fish Audio 请求过于频繁，请稍后再试。',503:'Fish Audio 暂时不可用，请稍后再试。'};
      throw new VoiceError('Fish Audio 合成失败（HTTP ' + response.status + '）。' + (hints[response.status] || '请检查服务配置。'));
    }
    throw new VoiceError('语音合成失败（HTTP ' + response.status + '）。');
  }
  const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!['application/octet-stream','audio/pcm','audio/x-pcm','audio/wav','audio/wave','audio/x-wav'].includes(type)) {
    await response.body?.cancel();
    const reported = /^[a-z0-9.+-]+\/[a-z0-9.+-]{1,48}$/.test(type) ? type : '未提供或无法识别';
    throw new VoiceError('TTS 返回的格式与 PCM 或 WAV 不符（响应类型 ' + reported + '）。');
  }
  const audio = await boundedBytes(response.body);
  const details = audioDetails(audio,type);
  onStage('正在转换 QQ 语音');
  const {encode, isWav, isSilk} = await import('silk-wasm');
  finishWavStream(audio);
  const wav = isWav(audio);
  let textResponse = /^\s*(?:<!doctype|<html)/i.test(audio.toString('ascii',0,32));
  if (audio.length <= 65536 && /^\s*[\[{]/.test(audio.toString('ascii',0,16))) {
    try { JSON.parse(audio.toString('utf8')); textResponse = true; } catch { /* PCM may start with any byte. */ }
  }
  if (audio.length < 2 || textResponse || (!wav && (audio.length % 2 || type.includes('wav') ||
      /^(?:RIFF|RF64|ID3|OggS|fLaC)/.test(audio.toString('ascii',0,4))))) {
    throw new VoiceError('TTS 返回的音频数据无效' + details + '。');
  }
  signal.throwIfAborted();
  let encoded;
  try { encoded = await encode(audio, wav ? 0 : 24000); }
  catch { throw new VoiceError('QQ 语音编码失败' + details + '。'); }
  if (!(encoded.duration > 0) || !isSilk(encoded.data)) throw new VoiceError('无法将音频转换为 QQ 语音。');
  return Buffer.from(encoded.data);
}

export async function boundedBytes(stream, limit = 12 * 1024 * 1024) {
  const chunks = [];
  let count = 0;
  for await (const chunk of stream) {
    count += chunk.length;
    if (count > limit) throw new VoiceError('语音数据过大，请缩短语音后重试。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function validTranscript(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 8000) {
    throw new VoiceError('没能听清这条语音，请说短一些，或发文字给我。');
  }
  return value.trim();
}

export async function downloadQQAudio(address, signal) {
  if (typeof address !== 'string' || !address) throw new VoiceError('无法读取 QQ 语音附件，请重新发送。');
  const url = new URL('https://' + address.replace(/^(?:https?:)?\/\//i, ''));
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/(?:^|\.)(?:qq\.com(?:\.cn)?|qpic\.cn|gtimg\.(?:cn|com)|qlogo\.cn)$/i.test(url.hostname)) {
    throw new VoiceError('无法读取 QQ 语音附件，请重新发送。');
  }
  const response = await fetch(url, {signal, redirect:'error'});
  if (!response.ok) { await response.body?.cancel(); throw new VoiceError('QQ 语音下载失败，请重新发送。'); }
  return boundedBytes(response.body);
}

async function transcriptionFile(buffer) {
  const {decode, getDuration, isSilk, isWav} = await import('silk-wasm');
  const payload = stripAmrHeader(buffer);
  if (isSilk(payload)) {
    const duration = getDuration(payload);
    if (duration <= 0 || duration > 300000) throw new VoiceError('语音时长无效或超过 5 分钟，请分开说。');
    const {data} = await decode(payload, 24000);
    return {file:new Blob([pcmToWav(data, 24000)], {type:'audio/wav'}), extension:'wav'};
  }
  const head = buffer.toString('ascii',0,12);
  let extension, type;
  if (isWav(buffer)) [extension,type] = ['wav','audio/wav'];
  else if (head.startsWith('OggS')) [extension,type] = ['ogg','audio/ogg'];
  else if (head.includes('ftyp',4)) [extension,type] = ['m4a','audio/mp4'];
  else if (head.startsWith('ID3') || (buffer[0] === 255 && (buffer[1] & 224) === 224)) [extension,type] = ['mp3','audio/mpeg'];
  else if (head.startsWith('#!AMR')) [extension,type] = ['amr','audio/amr'];
  else throw new VoiceError('无法识别这条语音的音频格式，请重发或改发文字。');
  return {file:new Blob([buffer],{type}), extension};
}

export class VoiceSettings {
  static async open(dataDir) {
    const path = join(dataDir, 'tts.private.json');
    let config = defaults;
    try { config = JSON.parse(await readFile(path, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    return new VoiceSettings(path, config);
  }
  constructor(path, config) { this.path = path; this.config = config; this.writes = Promise.resolve(); }
  status(character) {
    const {mode, endpoint, model, apiKey, asrEndpoint, asrModel, asrKey, emotion, profiles} = this.config;
    // A newly renamed character initially keeps this bot's last saved voices.
    const {male, female} = profiles.find(p => p.character === character) ?? profiles.at(-1) ?? defaultVoices;
    return {character, provider:this.config.provider ?? 'openai', mode, endpoint, model, emotion, male, female, hasKey:Boolean(apiKey),
      asrEndpoint, asrModel, hasAsrKey:Boolean(asrKey), lastDelivery:this.lastDelivery ?? null};
  }
  update(input, character) {
    const work = this.writes.then(async () => {
      const {mode, emotion, apiKey = '', asrKey = ''} = input;
      const provider = input.provider ?? this.config.provider ?? 'openai';
      if (input.character !== character) throw new VoiceError('角色已切换，请刷新后设置当前角色的音色。');
      if (!['openai','fish'].includes(provider) || !['follow','text','voice','both'].includes(mode) || typeof emotion !== 'boolean' ||
          ['model','endpoint','male','female','asrModel','asrEndpoint'].some(k => typeof input[k] !== 'string') ||
          [apiKey, asrKey].some(key => typeof key !== 'string' || /[\r\n]/.test(key))) throw new VoiceError('语音配置格式无效。');
      const endpoint = audioEndpoint(input.endpoint, 'speech');
      const asrEndpoint = audioEndpoint(input.asrEndpoint, 'transcriptions');
      const asrModel = input.asrModel.trim();
      if (Boolean(asrEndpoint) !== Boolean(asrModel)) throw new VoiceError('语音识别的地址和模型需要一起填写。');
      const model = input.model.trim();
      if (provider === 'fish' && /[^\x20-\x7e]/.test(model)) throw new VoiceError('Fish Audio 模型名称应填写服务商的模型 ID，例如 s2-pro。');
      const male = input.male.trim(), female = input.female.trim();
      if (mode !== 'text' && !(endpoint && model && male && female)) throw new VoiceError('请填写 TTS 服务地址、模型和角色音色。');
      const key = apiKey.trim() || (endpoint && endpoint === this.config.endpoint ? this.config.apiKey : '');
      const recognitionKey = asrKey.trim() || (asrEndpoint && asrEndpoint === this.config.asrEndpoint ? this.config.asrKey : '');
      const profiles = this.config.profiles.filter(p => p.character !== character);
      profiles.push({character, male, female});
      const next = {provider, mode, endpoint, model, apiKey:key, asrEndpoint, asrModel, asrKey:recognitionKey, emotion, profiles};
      const temp = this.path + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temp, JSON.stringify(next), {flag:'wx', mode:0o600});
        await rename(temp, this.path);
        this.config = next;
      } finally { await rm(temp, {force:true}); }
      return this.status(character);
    });
    this.writes = work.catch(() => {});
    return work;
  }
  async recognize(transcript, loadAudio, signal) {
    const config = this.config;
    if (typeof transcript === 'string' && transcript.trim()) return validTranscript(transcript);
    if (!config.asrEndpoint) throw new VoiceError('这条语音没有附带转写。请在「AI伙伴 → 语音」配置语音识别，或发文字给我。');
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(60000)]);
    try {
      const bytes = await loadAudio(deadline);
      const {file, extension} = await transcriptionFile(bytes);
      const form = new FormData();
      form.set('model', config.asrModel);
      form.set('file', file, 'voice.' + extension);
      form.set('response_format','json');
      const response = await fetch(config.asrEndpoint, {method:'POST', body:form, signal:deadline,
        redirect:'error', headers:config.asrKey ? {Authorization:'Bearer ' + config.asrKey} : {}});
      if (!response.ok) {
        await response.body?.cancel();
        throw new VoiceError('语音识别失败（HTTP ' + response.status + '），请重发或改发文字。');
      }
      return validTranscript(JSON.parse((await boundedBytes(response.body, 256 * 1024)).toString()).text);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof VoiceError) throw error;
      throw new VoiceError('这条语音没能识别，请重发或改发文字。');
    }
  }
  async preview(engine) {
    if (this.previewing) throw new VoiceError('正在测试语音，请等待本次完成。');
    this.previewing = true;
    const config = this.config;
    const profile = this.status(engine.characterName);
    const voice = engine.gender === 'male' ? profile.male : profile.female;
    const activity = {time:Date.now(), source:'设置试听', provider:config.provider ?? 'openai',
      model:config.model, status:'正在请求语音服务', error:null};
    this.lastDelivery = activity;
    try {
      const silk = await synthesize(config,'你好，这是一条语音测试。',voice,1,engine.abort.signal,
        status => { activity.status = status; });
      const {decode} = await import('silk-wasm');
      const {data} = await decode(silk,24000);
      activity.status = '合成与 QQ 格式转换成功，请播放试听';
      return {audio:'data:audio/wav;base64,' + pcmToWav(data,24000).toString('base64')};
    } catch (error) {
      activity.error = voiceProblem(error,activity.status.replace(/^正在/,''));
      activity.status = '试听失败';
      throw new VoiceError(activity.error);
    } finally { this.previewing = false; }
  }
  async deliver(engine, text, incomingVoice, signal, sendText, sendVoice) {
    const config = this.config;
    const mode = config.mode === 'follow' ? (incomingVoice ? 'voice' : 'text') : config.mode;
    const activity = {time:Date.now(), source:incomingVoice ? 'QQ 语音来信' : 'QQ 文字来信',
      provider:config.provider ?? 'openai', model:config.model, mode:config.mode,
      status:'准备回复', error:null};
    this.lastDelivery = activity;
    signal.throwIfAborted();
    if (mode === 'text') {
      activity.status = config.mode === 'follow' ? '按文字来信回复，未调用语音服务' : '当前设置为仅文字，未调用语音服务';
      await sendText(text);
      return {};
    }
    const profile = this.status(engine.characterName);
    const voice = engine.gender === 'male' ? profile.male : profile.female;
    const mood = config.emotion ? engine.snapshot().mood : 0;
    const speed = Number((1 + 0.15 * Math.min(1, Math.max(-1, mood))).toFixed(2));
    let textSent = false;
    if (mode === 'both') {
      try { await sendText(text); textSent = true; }
      catch { signal.throwIfAborted(); }
    }
    try {
      const buffer = await synthesize(config, text, voice, speed, signal, status => { activity.status = status; });
      signal.throwIfAborted();
      activity.status = '正在发送 QQ 语音';
      await sendVoice(buffer);
      activity.status = '语音已发回 QQ';
      return {voice:true, textFailed:mode === 'both' && !textSent};
    } catch (error) {
      signal.throwIfAborted();
      activity.error = voiceProblem(error,activity.status.replace(/^正在/,''));
      activity.status = '语音失败，正在发回原文';
      try { if (!textSent) await sendText(text); }
      catch (fallbackError) {
        activity.error += ' ' + voiceProblem(fallbackError,'文字回退');
        activity.status = '语音与文字均未送达';
        throw fallbackError;
      }
      activity.status = '语音失败，已发回原文';
      return {fallback:activity.error};
    }
  }
}
