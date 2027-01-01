import { createHash, randomBytes } from 'node:crypto';
import { QQBot } from '@tencent-connect/qqbot-nodejs';
import { isVoiceAttachment } from '@tencent-connect/qqbot-nodejs/protocol';
import { downloadQQAudio, VoiceError } from './voice.js';
import { QQSessionError } from './qq-harness.js';
import { QQImageConversations } from './qq-image-conversation.js';
import { QQQuotes, missingQuote } from './qq-quotes.js';
import { isReportRerun } from './qq-report-links.js';
import { parseTaskEdit } from './qq-task-edit.js';

function replyProblem(error, harness) {
  if (error instanceof QQSessionError) return error.message;
  if (error?.name === 'TimeoutError') return '生成回复超时，请稍后再试。';
  if (error?.message === 'Engine busy') return 'AI伙伴正在处理其他消息，请稍后再试。';
  if (harness) return 'DSH 未能处理本条消息，请检查所选工作区、模型和预设。';
  if (error?.message?.startsWith('Missing environment variable:')) return 'AI伙伴未配置模型密钥。';
  const http = /^LLM HTTP ([45]\d\d)$/.exec(error?.message);
  if (http) return 'AI伙伴模型请求失败（HTTP ' + http[1] + '）。';
  return 'AI伙伴未能生成回复，请检查模型配置。';
}

export function startOfficialQQ(config, engine, createBot = options => new QQBot(options), bindSchedule, actOnReport) {
  const bot = createBot({
    appId: config.appId,
    appSecret: config.appSecret || process.env[config.appSecretEnv],
    transport: 'websocket',
    intents: 1 << 25, // QQ groups and C2C share one gateway intent.
    markdownSupport: false
  });
  const controller = new AbortController();
  const seen = new Map();
  const tasks = new Set();
  const conversations = new QQImageConversations();
  const quotes = new QQQuotes();
  async function sendText(target, text) {
    const receipt = await bot.sendText(target, text);
    quotes.remember(target.targetId, receipt, text);
    return receipt;
  }
  let connection = 'connecting';
  const newPairingCode = () => randomBytes(8).toString('hex');
  let pairingCode = newPairingCode();
  let pairedOpenId = null;
  let gatewayError = null;
  let lastMessage = null;
  function connected() { connection = 'connected'; gatewayError = null; }
  bot.on('ready', connected);
  bot.on('resumed', connected);
  bot.on('disconnected', ({willReconnect}) => { connection = willReconnect ? 'reconnecting' : 'disconnected'; });
  bot.on('error', () => { gatewayError = 'QQ 网关报告连接异常。'; });

  function receive(_ctx, message) {
    if (controller.signal.aborted || message.kind !== 'c2c' || message.senderIsBot) return;
    const {senderId, messageId, content} = message;
    if (typeof senderId !== 'string' || !/^[\w-]{1,128}$/.test(senderId)) return;
    if (typeof messageId !== 'string' || !messageId) return;
    const now = Date.now();
    const key = senderId + ':' + messageId;
    if (seen.get(key) > now) return;
    seen.delete(key);
    seen.set(key, now + 600000);
    if (seen.size > 2000) seen.delete(seen.keys().next().value);
    const activity = {receivedAt: now, status: '等待处理', error: null};
    lastMessage = activity;
    const attachments = message.attachments ?? [];
    const single = attachments.length === 1 ? attachments[0] : null;
    const audio = single && (isVoiceAttachment(single) || single.voice_wav_url || single.asr_refer_text) ? single : null;
    activity.inputType = audio ? '语音' : attachments.length ? '其他附件' : '文字';
    if (!attachments.length && typeof content === 'string' && /^\/pair(?:\s|$)/.test(content)) {
      activity.status = '配对码不匹配，请使用页面上的当前配对码';
      if (content.trim() === '/pair ' + pairingCode) {
        pairedOpenId = senderId;
        pairingCode = newPairingCode();
        activity.status = '收到配对命令，请在下方核对并授权账号';
      }
      return;
    }
    if (!config.allowedUsers.includes(senderId)) { activity.status = '账号尚未授权，请在下方配对并授权'; return; }
    if (!audio && (typeof content !== 'string' || !content.trim() || content.length > 8000 || attachments.length)) {
      activity.status = '已跳过，仅支持文字或单条语音私聊';
      return;
    }
    if (tasks.size >= 32) { activity.status = '消息过多，请稍后重新发送'; return; }

    // OpenIDs are scoped to a QQ app. Keep identities distinct if the app changes.
    const identity = senderId === config.ownerOpenId ? engine.config.ownerId
      : 'qqbot:' + createHash('sha256').update(config.appId + ':' + senderId).digest('hex');
    const ping = !audio && content.trim().toLowerCase() === '/ping';
    async function respond() {
      let text;
      let image;
      let imagePrompt;
      let speak = false;
      if (controller.signal.aborted) return;
      const target = {scope: 'c2c', targetId: senderId, msgId: messageId};
      const quote = quotes.resolve(message);
      const change = quote && !audio ? parseTaskEdit(content) : null;
      let recordConfirmation;
      async function rememberConfirmation(receipt) {
        if (!recordConfirmation) return;
        try { await recordConfirmation(receipt); }
        catch { activity.error = '消息已发送，但无法保存任务引用。请检查插件数据目录。'; }
      }
      const replyText = async value => rememberConfirmation(await sendText(target, value));
      if (quote) activity.quoteStatus = quote.missing ? '未取得引用原文'
        : quote.fromBot ? '已匹配机器人答复' : '已读取 QQ 附带引文';
      if (!audio && content.trim().toLowerCase() === '/push-test') {
        try {
          await sendText({scope:'c2c', targetId:senderId}, '主动推送测试成功。这条消息通过 QQ 主动单聊接口发出。');
          activity.status = 'QQ 接口已接受主动测试消息';
          return;
        } catch (error) {
          const codes = [Number.isInteger(error?.httpStatus) && 'HTTP ' + error.httpStatus,
            Number.isInteger(error?.bizCode) && 'QQ 错误码 ' + error.bizCode].filter(Boolean);
          activity.error = '主动推送测试失败' + (codes.length ? '（' + codes.join('，') + '）' : '') +
            '。请检查手机 QQ 的主动消息权限及机器人平台限制。';
          text = activity.error;
        }
      } else if (ping) {
        text = 'QQ 收发正常。';
      } else if (quote && !audio && (change || isReportRerun(content))) {
        activity.status = '正在核对引用的定时任务';
        try {
          text = actOnReport ? await actOnReport(config.appId, message, controller.signal, change,
            save => { recordConfirmation = save; }) : '当前连接不支持引用操作任务。';
        } catch {
          text = '无法确认操作结果，请先查看 DSH 的任务记录，避免重复执行。';
        }
        activity.quoteStatus = text;
      } else {
        const harness = config.harness;
        activity.status = harness ? '正在等待 DSH 回复' : '正在等待 AI伙伴回复';
        try {
          let input = content;
          if (audio) {
            activity.status = '正在识别 QQ 语音';
            input = await engine.voice.recognize(audio.asr_refer_text,
              signal => downloadQQAudio(audio.voice_wav_url || audio.url, signal), controller.signal);
          }
          if (quote && actOnReport) {
            activity.status = '正在核对原任务会话';
            text = await actOnReport(config.appId,message,controller.signal,{kind:'question',text:input,quote},
              save=>{recordConfirmation=save;});
          }
          if (text != null) {
            activity.quoteStatus = recordConfirmation ? '原任务会话已回复' : '任务会话未回复';
            speak = !!recordConfirmation;
            if (!recordConfirmation) activity.error = text;
          } else if (quote?.missing) {
            text = missingQuote;
          } else {
            const result = await conversations.reply(senderId, input, engine, controller.signal, instruction => {
              let llm;
              if (harness) {
                if (!engine.harnessRouting) throw new QQSessionError('DSH 会话服务尚未就绪。');
                const bind = bindSchedule
                  ? async ids => { recordConfirmation = await bindSchedule(config.appId, senderId, ids); } : undefined;
                llm = engine.harnessRouting.conversation(harness, config.appId, senderId, controller.signal, bind);
              }
              return engine.chat(identity, input, llm, instruction);
            }, () => { activity.status = '正在生成图片'; }, quote);
            image = result.image;
            imagePrompt = result.prompt;
            text = result.text;
            speak = result.speak;
            if (result.failed) activity.error = text;
          }
        } catch (error) {
          activity.error = error instanceof VoiceError ? error.message : replyProblem(error, harness);
          recordConfirmation = undefined;
          text = error instanceof VoiceError || quote ? activity.error : '收到你的消息了，这次没能完成回复。请稍后重试，详情可在 DSH 的「AI伙伴 → QQ Bot」查看。';
        }
      }
      if (controller.signal.aborted) return;
      activity.status = '正在发回 QQ';
      try {
        if (speak && engine.voice) {
          const result = await engine.voice.deliver(engine, text, Boolean(audio), controller.signal,
            replyText, async buffer => {
              const receipt = await bot.sendVoice(target, {buffer});
              quotes.remember(senderId, receipt, text, '语音');
              await rememberConfirmation(receipt);
            });
          activity.error = result.fallback || (result.textFailed ? 'QQ 文字发送失败。' : activity.error);
          activity.status = result.fallback ? '语音失败，已发回原文' : result.voice ? '语音已发回 QQ' : '已发回 QQ';
          return;
        }
        if (image) {
          const receipt = await bot.sendImage(target, image);
          quotes.remember(senderId, receipt, imagePrompt, '图片描述');
        } else await replyText(text);
        activity.status = image ? '图片已发回 QQ' : activity.error ? '已将失败提示发回 QQ' : '已发回 QQ';
      } catch (error) {
        const codes = [];
        if (Number.isInteger(error?.httpStatus)) codes.push('HTTP ' + error.httpStatus);
        if (Number.isInteger(error?.bizCode)) codes.push('QQ 错误码 ' + error.bizCode);
        activity.status = '发回 QQ 失败';
        activity.error = [activity.error, 'QQ 消息发送失败' + (codes.length ? '（' + codes.join('，') + '）' : '') + '。'].filter(Boolean).join(' ');
        if (image && !controller.signal.aborted) {
          await sendText(target, '图片已生成，但未能确认 QQ 送达。请在「AI伙伴 → QQ Bot」查看发送状态。').catch(() => {});
        }
      }
    }
    const task = ping ? respond() : conversations.run(senderId, respond);
    tasks.add(task);
    return task.finally(() => tasks.delete(task));
  }
  bot.on('message', receive);

  const run = bot.start(controller.signal).catch(() => {
    if (!controller.signal.aborted) {
      connection = 'failed';
      gatewayError = '连接失败，请检查 AppID、AppSecret 和开放平台权限。';
    }
  });
  return {
    sendProactive(openId, text) {
      controller.signal.throwIfAborted();
      return sendText({scope:'c2c', targetId:openId}, text);
    },
    status: () => ({mode: 'official', connection, lastMessage: lastMessage && {...lastMessage},
      lastError: lastMessage?.error || gatewayError, gatewayError, pairingCode, pairedOpenId}),
    async close() {
      controller.abort();
      bot.stop();
      await run;
      await Promise.all(tasks);
    }
  };
}
