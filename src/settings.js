import { QQInputError } from './qq-settings.js';
import { readFile } from 'node:fs/promises';

export const STATUS_PATH = '/api/ai-companion/status';

function reply(res, code, body) {
  res.writeHead(code, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'});
  res.end(JSON.stringify(body));
}

export function registerSettings(ctx, engine, qq) {
  // The standalone engine and minimal Cordis hosts may have no desktop server.
  ctx.inject(['webServer', 'connection'], child => {
    child.effect(() => child.webServer.register({
      kind: 'exact', path: '/api/ai-companion/character.webp',
      async handler(req, res) {
        const rejection = child.connection.requestRejection(req);
        if (rejection !== undefined) return reply(res, rejection, {error: '无法访问角色图像'});
        if (req.method !== 'GET') return reply(res, 405, {error: 'Method not allowed'});
        try {
          const image = await readFile(new URL('./character.webp', import.meta.url));
          res.writeHead(200, {'content-type': 'image/webp', 'cache-control': 'private, max-age=3600'});
          res.end(image);
        } catch { reply(res, 500, {error: '角色图像读取失败'}); }
      }
    }), 'ai-companion: character portrait');
    const isOwner = req => child.connection.admit?.(req)?.peer?.principal?.kind === 'owner';
    if (qq) child.effect(() => child.webServer.register({
      kind: 'exact', path: '/api/ai-companion/qq',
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
        try { return reply(res, 200, await qq.update(input)); }
        catch (error) { return reply(res, 400, {error: error instanceof QQInputError ? error.message : '无法更新机器人配置，请检查本地配置目录后重试。'}); }
      }
    }), 'ai-companion: QQ settings');
    child.effect(() => child.webServer.register({
      kind: 'exact',
      path: STATUS_PATH,
      handler(req, res) {
        const rejection = child.connection.requestRejection(req);
        if (rejection !== undefined) return reply(res, rejection, {error: '无法访问角色状态'});
        if (req.method !== 'GET') return reply(res, 405, {error: 'Method not allowed'});
        const body = {name: engine.config.character.name, state: engine.snapshot()};
        if (qq && isOwner(req)) body.qq = qq.status();
        return reply(res, 200, body);
      }
    }), 'ai-companion: settings status');
  });
}
