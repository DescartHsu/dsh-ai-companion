import { createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { isAbsolute } from 'node:path';
import { boundedBytes, downloadQQAudio, VoiceError } from './voice.js';
import { QQImageConversations } from './qq-image-conversation.js';
import { QQQuotes, missingQuote } from './qq-quotes.js';

export function verifySignature(raw, signature, secret) {
  const expected = 'sha1=' + createHmac('sha1', secret).update(raw).digest('hex');
  return typeof signature === 'string' && Buffer.byteLength(signature) === expected.length && timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}
export class OneBot {
  conversations = new QQImageConversations();
  quotes = new QQQuotes();
  constructor(config, engine, request = fetch) { this.config = config; this.engine = engine; this.request = request; this.seen = new Map(); }
  async receive(event) {
    const c = this.config;
    if (event.post_type !== 'message' || event.message_type !== 'private' || event.user_id === event.self_id || !c.allowedUsers.map(String).includes(String(event.user_id))) return {ignored:true};
    if (!Number.isSafeInteger(event.user_id) || !Number.isSafeInteger(event.message_id) || !Number.isFinite(event.time) || Math.abs(Date.now()/1000-event.time) > 300) return {ignored:true};
    if (!Array.isArray(event.message)) return {ignored:true};
    const reference = event.message[0]?.type === 'reply' ? event.message[0] : null;
    const parts = reference ? event.message.slice(1) : event.message;
    if (reference && parts[0]?.type === 'at' && String(parts[0].data?.qq) === String(event.self_id)) parts.shift();
    const record = parts.length === 1 && parts[0]?.type === 'record' ? parts[0].data : null;
    if (!record && parts.some(s => s?.type !== 'text')) return {ignored:true};
    const text = parts.map(s => s.data?.text ?? '').join('');
    if (!record && (!text.trim() || text.length > 8000)) return {ignored:true};
    const key = `${event.self_id}:${event.user_id}:${event.message_id}`;
    if (this.seen.has(key)) return {duplicate:true};
    this.seen.set(key, Date.now());
    for (const [k, t] of this.seen) if (Date.now()-t > 600000) this.seen.delete(k);
    if (this.seen.size > 2000) this.seen.delete(this.seen.keys().next().value);
    const id = String(event.user_id) === String(c.ownerQQ) ? this.engine.config.ownerId : `qq:${event.user_id}`;
    const peer = event.self_id + ':' + event.user_id;
    return this.conversations.run(peer, async () => {
      const quote = reference && this.quotes.lookup(peer,reference.data?.id);
      if (reference && !quote) return this.send(event.user_id, {type:'text', data:{text:missingQuote}},peer);
      let input = text;
      if (record) {
        try { input = await this.engine.voice.recognize(null, signal => this.loadRecord(record, signal), this.engine.abort.signal); }
        catch (error) {
          if (!(error instanceof VoiceError)) throw error;
          return this.send(event.user_id, {type:'text', data:{text:error.message}},peer);
        }
      }
      const result = await this.conversations.reply(peer, input, this.engine, this.engine.abort.signal,
        note => this.engine.chat(id, input, undefined, note), undefined, quote);
      if (result.speak && this.engine.voice) {
        await this.engine.voice.deliver(this.engine, result.text, Boolean(record), this.engine.abort.signal,
          value => this.send(event.user_id, {type:'text', data:{text:value}},peer),
          buffer => this.send(event.user_id, {type:'record', data:{file:'base64://' + buffer.toString('base64')}},peer,result.text));
        return {sent:true};
      }
      const segment = result.image ? {type:'image', data:{file:result.image.url ?? 'base64://' + result.image.buffer.toString('base64')}}
        : {type:'text', data:{text:result.text}};
      return this.send(event.user_id, segment, peer, result.prompt);
    });
  }
  async loadRecord(record, signal) {
    if (record.url) {
      try { return await downloadQQAudio(record.url, signal); }
      catch (error) { signal.throwIfAborted(); if (!record.file) throw error; }
    }
    const file = record.file;
    if (typeof file !== 'string') throw new VoiceError('无法读取 QQ 语音，请重新发送。');
    if (file.startsWith('base64://') && file.length <= 16 * 1024 * 1024) return Buffer.from(file.slice(9),'base64');
    if (!/^[\w.-]{1,256}$/.test(file) || file === '.' || file === '..') throw new VoiceError('无法读取 QQ 语音附件。');
    const c = this.config;
    const response = await this.request(c.baseUrl.replace(/\/$/,'') + '/get_record', {
      method:'POST', signal, redirect:'error', headers:{Authorization:'Bearer ' + process.env[c.tokenEnv], 'Content-Type':'application/json'},
      body:JSON.stringify({file, out_format:'wav'})});
    if (!response.ok) { await response.body?.cancel(); throw new VoiceError('OneBot 无法读取这条语音。'); }
    const result = JSON.parse((await boundedBytes(response.body, 17 * 1024 * 1024)).toString());
    if (result.retcode !== 0) throw new VoiceError('OneBot 无法读取这条语音。');
    const data = result.data;
    if (typeof data?.base64 === 'string' && data.base64.length <= 16 * 1024 * 1024) return Buffer.from(data.base64, 'base64');
    if (data?.url) return downloadQQAudio(data.url, signal);
    if (typeof data?.file === 'string' && isAbsolute(data.file) && /\.wav$/i.test(data.file)) {
      return boundedBytes(createReadStream(data.file, {signal}));
    }
    throw new VoiceError('OneBot 没有返回可读取的语音。');
  }
  async send(userId, segment, peer, description) {
    const c = this.config;
    const r = await this.request(`${c.baseUrl.replace(/\/$/,'')}/send_private_msg`, {
      method:'POST', headers:{Authorization:`Bearer ${process.env[c.tokenEnv]}`, 'Content-Type':'application/json'},
      body:JSON.stringify({user_id:userId, message:[segment]}),
      signal:AbortSignal.any([this.engine.abort.signal, AbortSignal.timeout(15000)])
    });
    if (!r.ok) throw new Error(`OneBot HTTP ${r.status}`);
    const result = await r.json(); if (result.status !== 'ok' || result.retcode !== 0) throw new Error('OneBot send rejected');
    const kind = {text:'文字',record:'语音',image:'图片描述'}[segment.type];
    this.quotes.remember(peer, {id:result.data?.message_id}, segment.data.text ?? description, kind);
    return {sent:true};
  }
}
