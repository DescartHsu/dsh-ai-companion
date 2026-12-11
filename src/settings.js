import { QQInputError } from './qq-settings.js';
import { readFile } from 'node:fs/promises';
import metadata from '../package.json' with {type: 'json'};
import { InvalidCharacterName, InvalidSimulatedState } from './engine.js';
import { ImageError } from './image-generation.js';
import { VoiceError } from './voice.js';

export const STATUS_PATH = '/api/ai-companion/status';

function reply(res, code, body) {
  res.writeHead(code, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'});
  res.end(JSON.stringify(body));
}

export function registerSettings(ctx, engine, qq) {
  // The standalone engine and minimal Cordis hosts may have no desktop server.
  ctx.inject(['webServer', 'connection'], child => {
    for (const filename of ['character.webp', 'character-male.webp']) child.effect(() => child.webServer.register({
      kind: 'exact', path: '/api/ai-companion/' + filename,
      async handler(req, res) {
        const rejection = child.connection.requestRejection(req);
        if (rejection !== undefined) return reply(res, rejection, {error: '无法访问角色图像'});
        if (req.method !== 'GET') return reply(res, 405, {error: 'Method not allowed'});
        try {
          const image = await readFile(new URL('./' + filename, import.meta.url));
          res.writeHead(200, {'content-type': 'image/webp', 'cache-control': 'private, max-age=3600'});
          res.end(image);
        } catch { reply(res, 500, {error: '角色图像读取失败'}); }
      }
    }), 'ai-companion: character portrait');
    const isOwner = req => child.connection.admit?.(req)?.peer?.principal?.kind === 'owner';
    function registerAction(path, update) {
      child.effect(() => child.webServer.register({
      kind: 'exact', path,
      async handler(req, res) {
        if (!isOwner(req)) return reply(res, 403, {error: '需要 DSH 主人权限。'});
        if (req.method !== 'POST') return reply(res, 405, {error: 'Method not allowed'});
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) return reply(res, 415, {error: '需要 JSON 请求。'});
        let input;
        try {
          const chunks = [];
          let bytes = 0;
          for await (const chunk of req) {
            bytes += Buffer.byteLength(chunk);
            if (bytes > 8192) return reply(res, 413, {error: '请求过大。'});
            chunks.push(Buffer.from(chunk));
          }
          input = JSON.parse(Buffer.concat(chunks).toString());
          if (!input || typeof input !== 'object') throw new Error();
        } catch { return reply(res, 400, {error: '请求格式无效。'}); }
        try { return reply(res, 200, await update(input)); }
        catch (error) { return reply(res, 400, {error: error instanceof QQInputError || error instanceof InvalidCharacterName || error instanceof InvalidSimulatedState || error instanceof ImageError || error instanceof VoiceError ? error.message : '无法保存设置，请稍后重试。'}); }
      }
      }), 'ai-companion: ' + path);
    }
    if (qq) registerAction('/api/ai-companion/qq', input => qq.update(input));
    const worker = input => qq?.media ? qq.media(input.accountId) : engine;
    if (engine.images) registerAction('/api/ai-companion/images', input => worker(input).images.update(input));
    if (engine.voice) registerAction('/api/ai-companion/voice', input => worker(input).voice.update(input, worker(input).characterName));
    if (engine.voice) registerAction('/api/ai-companion/voice/test', input => worker(input).voice.preview(worker(input)));
    registerAction('/api/ai-companion/gender', async input => ({gender: await engine.setGender(input.gender,input.accountId)}));
    registerAction('/api/ai-companion/name', async input => ({name: await engine.setCharacterName(input.name,input.accountId)}));
    registerAction('/api/ai-companion/state', async input => ({state: await engine.setSimulatedState(input.changes,input.accountId)}));
    child.effect(() => child.webServer.register({
      kind: 'exact',
      path: STATUS_PATH,
      handler(req, res) {
        const rejection = child.connection.requestRejection(req);
        if (rejection !== undefined) return reply(res, rejection, {error: '无法访问角色状态'});
        if (req.method !== 'GET') return reply(res, 405, {error: 'Method not allowed'});
        const owner = isOwner(req);
        const body = {version: metadata.version, name: engine.characterName, gender: engine.gender,
          canEditGender: owner, canEditName: owner, state: engine.snapshot()};
        if (qq && isOwner(req)) body.qq = qq.status();
        if (owner && engine.images) body.images = engine.images.status();
        if (owner && engine.voice) body.voice = engine.voice.status(engine.characterName);
        return reply(res, 200, body);
      }
    }), 'ai-companion: settings status');
  });
}
