import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export class ImageError extends Error {}

function companionSelfie(request, character) {
  let value = request.trim();
  const name = character?.characterName;
  if (name && value.startsWith(name) && /^[，,、：:\s]/u.test(value.slice(name.length))) {
    value = value.slice(name.length).replace(/^[，,、：:\s]+/u,'');
  }
  // Match the request, not a mention in e.g. “自拍怎么拍” or “不要发自拍”.
  if (/(?:别|不用|不要)(?:再|给我)?(?:发|拍|生成|画|自拍)/u.test(value)) return null;
  const [first, detail = ''] = value.split(/[，,：:\n]/u);
  if (/^(?:是什么|是什么意思|怎么|如何|为什么|有哪些)/u.test(detail.trim())) return null;
  let action = first.trim().replace(/[。！!？?~～]+$/u,'');
  action = action.replace(/^(?:请(?:你)?|麻烦(?:你)?)/u,'')
    .replace(/^(?:你)?(?:能不能|可不可以|可以|能)(?=给|帮|发|拍|来|自拍)/u,'')
    .replace(/(?:可以吗|好不好|好吗|行吗|嘛|吗|吧|呗|呀|啦)$/u,'')
    .replace(/(?:(?:发给我|给我|发我)(?:看看|看一眼|看一下|看下|看)?|(?:让我|我|来)(?:看看|看一眼|看一下|看下|看)|看看)$/u,'');
  const subject = action.replace(/^(?:你)?(?:帮我|给我|为我)?(?:发来|发|拍|来|生成|画|传)(?:一?[张个幅])?/u,'')
    .replace(/^(?:我想|想|给我|让我)?(?:看看|看一眼|看下|看)(?:一张)?/u,'')
    .replace(/^(?:你)?(?:给我|帮我|去)(?=自拍)/u,'');
  const selfie = /^(?:你(?:自己|现在)?的|你自己|自己的|你)?(?:在[^，。！？]{1,40}的)?自拍(?:照|照片)?(?:一张|一下|张)?$/u;
  const portrait = /^你(?:自己)?的(?:照片|相片|近照)$/u;
  if (!selfie.test(subject) && !(subject !== action && portrait.test(subject)) &&
      !/^(?:拍(?:一张|张)照|拍照)(?:片)?$/u.test(action)) return null;
  const appearance = character?.gender === 'male'
    ? '男性，深色短发，米色短外套、深青色上衣和长裤'
    : '女性，深色短发，米色短外套、深青色连衣裙';
  return `生成一张虚拟角色${name ? '「' + name + '」' : ''}自己的手机自拍。角色立绘特征：${appearance}。自然的手持自拍视角，主体是角色本人。根据本次请求调整场景、穿搭和表情：${request}`;
}

// Commands and direct requests are handled before chat. Questions about drawing
// and requests to generate unrelated things should still reach the chat model.
export function imagePrompt(text, character) {
  const value = text.trim();
  const command = /^(?:\/draw|\/image|生图|画图)(?=$|[\s:：])\s*[:：]?\s*/iu.exec(value);
  if (command) {
    const prompt = value.slice(command[0].length).trim();
    return companionSelfie(prompt, character) ?? prompt;
  }
  const selfie = companionSelfie(value, character);
  if (selfie) return selfie;
  const draw = /^(?:请(?:你)?|麻烦你)?(?:帮我|给我|为我)?(?:绘制|画)(?:一下|一幅|一张|一个|一只|一条|一座|一朵|幅|张|个|只)\s*/u.exec(value);
  if (draw) return value.slice(draw[0].length).trim();
  const request = /^(?:请(?:你)?(?:帮我|给我|为我)?|麻烦你|帮我|给我|为我)(?:绘制|画)\s*(.+)$/su.exec(value);
  if (request) return request[1].trim();
  const generate = /^(?:请(?:你)?|麻烦你)?(?:帮我|给我|为我)?生成(?:一张|一幅|个|张|幅)?(.*?)(图片|图像|插画|插图|海报|图)(?:[：:,，\s]+(.*))?$/su.exec(value);
  if (generate) {
    const [, subject, kind, description] = generate;
    return (description ?? (subject ? subject + kind : '')).trim();
  }
  return null;
}

function endpointOf(value) {
  let url;
  try { url = new URL(value); } catch { throw new ImageError('请输入完整的生图 API 地址。'); }
  const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash) {
    throw new ImageError('请填写 HTTPS 接口地址，密钥填入 API Key 栏。本机服务也支持 HTTP。');
  }
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = !path ? '/v1/images/generations' : path.endsWith('/v1') ? path + '/images/generations' : path;
  return url.href;
}

async function readImageResult(response) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    bytes += chunk.length;
    if (bytes > 24 * 1024 * 1024) throw new ImageError('生图结果过大，请降低输出尺寸。');
    chunks.push(chunk);
  }
  const item = JSON.parse(Buffer.concat(chunks).toString('utf8')).data?.[0];
  if (typeof item?.b64_json === 'string' && item.b64_json) {
    const buffer = Buffer.from(item.b64_json, 'base64');
    if (buffer.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) ||
        buffer.subarray(0,3).equals(Buffer.from([255,216,255])) ||
        (buffer.toString('ascii',0,4) === 'RIFF' && buffer.toString('ascii',8,12) === 'WEBP')) return {buffer};
  } else if (typeof item?.url === 'string') {
    let url;
    try { url = new URL(item.url); } catch {}
    if (url && url.protocol === 'https:' && !url.username && !url.password) return {url:url.href};
  }
  throw new ImageError('接口未返回可发送的图片，请检查接口和模型是否支持图片生成。');
}

export class ImageGeneration {
  static async open(dataDir) {
    const path = join(dataDir, 'image-api.private.json');
    let config = {enabled:false, endpoint:'', model:'', apiKey:''};
    try { config = JSON.parse(await readFile(path,'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    return new ImageGeneration(path, config);
  }
  constructor(path, config) { this.path = path; this.config = config; this.writes = Promise.resolve(); }
  status() {
    const {enabled, endpoint, model, apiKey} = this.config;
    return {enabled, endpoint, model, hasKey:Boolean(apiKey)};
  }
  update(input) {
    const work = this.writes.then(async () => {
      const {enabled, apiKey = ''} = input;
      if (typeof enabled !== 'boolean' || typeof input.endpoint !== 'string' || typeof input.model !== 'string' ||
          typeof apiKey !== 'string' || /[\r\n]/.test(apiKey)) throw new ImageError('生图配置格式无效。');
      const endpoint = input.endpoint.trim() ? endpointOf(input.endpoint.trim()) : '';
      const model = input.model.trim();
      if (enabled && (!endpoint || !model)) throw new ImageError('请填写生图 API 地址和模型名称。');
      const key = apiKey.trim() || (endpoint && endpoint === this.config.endpoint ? this.config.apiKey : '');
      const next = {enabled, endpoint, model, apiKey:key};
      const temp = this.path + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temp, JSON.stringify(next), {flag:'wx', mode:0o600});
        await rename(temp, this.path);
      } finally { await rm(temp, {force:true}); }
      this.config = next;
      return this.status();
    });
    this.writes = work.catch(() => {});
    return work;
  }
  async generate(prompt, signal) {
    const {enabled, endpoint, model, apiKey} = this.config;
    if (!enabled) throw new ImageError('生图尚未启用，请先在 DSH「设置 → AI伙伴 → 生图」配置接口。');
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
    try {
      const res = await fetch(endpoint, {method:'POST', redirect:'error', signal:deadline,
        headers:{'Content-Type':'application/json', ...(apiKey && {Authorization:'Bearer ' + apiKey})},
        body:JSON.stringify({model, prompt, n:1})});
      if (!res.ok) {
        await res.body?.cancel();
        throw new ImageError('生图接口请求失败（HTTP ' + res.status + '），请检查密钥、模型或额度。');
      }
      return await readImageResult(res);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ImageError) throw error;
      if (deadline.aborted) throw new ImageError('生图请求超时，可稍后重新发送。');
      throw new ImageError('生图接口未返回有效结果，请检查接口地址和网络。');
    }
  }
}

export async function generateQQImage(images, prompt, signal) {
  if (!prompt) return {text:'请描述想画的内容，例如「/draw 月光下的白猫」。'};
  try { return {image:await images.generate(prompt, signal)}; }
  catch (error) {
    signal.throwIfAborted();
    return {text:error instanceof ImageError ? error.message : '这次生图失败，请在 DSH 检查生图设置。', failed:true};
  }
}
