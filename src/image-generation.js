import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export class ImageError extends Error {}

// Commands and direct requests are handled before chat. Questions about drawing
// and requests to generate unrelated things should still reach the chat model.
export function imagePrompt(text) {
  const value = text.trim();
  const command = /^(?:\/draw|\/image|生图|画图)(?=$|[\s:：])\s*[:：]?\s*/iu.exec(value);
  if (command) return value.slice(command[0].length).trim();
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
