import { QQInputError } from './qq-settings.js';
import { readFile } from 'node:fs/promises';
import metadata from '../package.json' with {type: 'json'};
import { InvalidCharacterName, InvalidSimulatedState } from './engine.js';
import { ImageError } from './image-generation.js';
import { VoiceError } from './voice.js';

export const STATUS_PATH = '/api/ai-companion/status';

function json(status, value) {
  return {status, body: JSON.stringify(value),
    headers: {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'}};
}

function registerRoutes(register, engine, qq) {
  for (const filename of ['character.webp', 'character-male.webp']) {
    register('/api/ai-companion/' + filename, 'GET', async () => {
      try {
        const body = await readFile(new URL('./' + filename, import.meta.url));
        return {status: 200, body, headers: {'content-type': 'image/webp', 'cache-control': 'private, max-age=3600'}};
      } catch { return json(500, {error: '角色图像读取失败'}); }
    });
  }
  function registerAction(path, update) {
    register(path, 'POST', async ({owner, contentType, body}) => {
      if (!owner) return json(403, {error: '需要 DSH 主人权限。'});
      if (!/^application\/json(?:;|$)/i.test(contentType ?? '')) return json(415, {error: '需要 JSON 请求。'});
      let input;
      try {
        const chunks = [];
        let bytes = 0;
        for await (const chunk of body) {
          bytes += Buffer.byteLength(chunk);
          if (bytes > 8192) return json(413, {error: '请求过大。'});
          chunks.push(Buffer.from(chunk));
        }
        input = JSON.parse(Buffer.concat(chunks).toString());
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error();
      } catch { return json(400, {error: '请求格式无效。'}); }
      try { return json(200, await update(input)); }
      catch (error) {
        const known = error instanceof QQInputError || error instanceof InvalidCharacterName ||
          error instanceof InvalidSimulatedState || error instanceof ImageError || error instanceof VoiceError;
        return json(400, {error: known ? error.message : '无法保存设置，请稍后重试。'});
      }
    });
  }
  if (qq) registerAction('/api/ai-companion/qq', input => qq.update(input));
  const worker = input => qq?.media ? qq.media(input.accountId) : engine;
  if (engine.images) registerAction('/api/ai-companion/images', input => worker(input).images.update(input));
  if (engine.voice) registerAction('/api/ai-companion/voice', input => worker(input).voice.update(input, worker(input).characterName));
  if (engine.voice) registerAction('/api/ai-companion/voice/test', input => worker(input).voice.preview(worker(input)));
  registerAction('/api/ai-companion/gender', async input => ({gender: await engine.setGender(input.gender,input.accountId)}));
  registerAction('/api/ai-companion/name', async input => ({name: await engine.setCharacterName(input.name,input.accountId)}));
  registerAction('/api/ai-companion/state', async input => ({state: await engine.setSimulatedState(input.changes,input.accountId)}));
  register(STATUS_PATH, 'GET', ({owner}) => {
    const body = {version: metadata.version, name: engine.characterName, gender: engine.gender,
      canEditGender: owner, canEditName: owner, state: engine.snapshot()};
    if (owner && qq) body.qq = qq.status();
    if (owner && engine.images) body.images = engine.images.status();
    if (owner && engine.voice) body.voice = engine.voice.status(engine.characterName);
    return json(200, body);
  });
}

export function registerSettings(ctx, engine, qq) {
  ctx.inject(['connection'], child => {
    const {connection} = child;
    // DSH 0.3 routes exact Fetch handlers through its owner-only /api dispatcher.
    // On older hosts retain the existing read-only status view for admitted guests.
    if (typeof connection.requestRejection !== 'function' && typeof connection.fetch?.register === 'function') {
      registerRoutes((path, method, handle) => {
        connection.fetch.register({
          path, methods: [method], requestBody: method === 'POST' ? 'streaming' : 'buffered',
          async fetch(request) {
            const {status, headers, body} = await handle({
              owner: true, contentType: request.headers.get('content-type'), body: request.body
            });
            return new Response(body, {status, headers});
          }
        });
      }, engine, qq);
      return;
    }
    child.inject(['webServer'], web => {
      registerRoutes((path, method, handle) => {
        web.effect(() => web.webServer.register({
          kind: 'exact', path, auth: 'required',
          async handler(req, res, peer) {
            const send = ({status, headers, body}) => { res.writeHead(status, headers); res.end(body); };
            const legacy = typeof connection.requestRejection === 'function';
            const rejection = connection.requestRejection?.(req);
            if (rejection !== undefined) return send(json(rejection, {error: '无法访问角色设置'}));
            const principal = legacy ? connection.admit?.(req)?.peer?.principal : peer?.principal;
            if (!legacy && !principal) return send(json(403, {error: '无法验证 DSH 身份。'}));
            if (req.method !== method) return send(json(405, {error: 'Method not allowed'}));
            send(await handle({owner: principal?.kind === 'owner', contentType: req.headers?.['content-type'], body: req}));
          }
        }), 'ai-companion: ' + path);
      }, engine, qq);
    });
  });
}
