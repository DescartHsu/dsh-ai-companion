import { generateQQImage, imagePrompt } from './image-generation.js';
import { qqChatInstruction } from './qq-schedule.js';
import { quoteContext } from './qq-quotes.js';

const whereabouts = /^(?:(?:我|这|那|刚才|刚刚|上次|上一张|你说|说好|你画)(?:的)?)*(?:图|图片|照片|自拍|画)(?:呢|在哪里|在哪儿?|怎么还没发|没收到|没看到)$/u;
const notReceived = /^(?:我)?(?:还)?(?:没收到|没看到)(?:图|图片|照片)$/u;
const resend = /^(?:把)?(?:刚才的|那张|上一张|这张)?(?:图|图片|照片)(?:再发|重发)(?:一下|一次|给我)?$|^(?:再发|重发)(?:一下|一次)?(?:刚才的|那张|上一张)?(?:图|图片|照片)$/u;
const another = /^(?:再来|再画|重新画|再生成)一?张(?:吧|看看)?$/u;
const revision = /^(?:把(?:这张|上张|刚才的)(?:图|照片)?|这张图|上一张图)?(?:背景|颜色|风格|衣服|光线)?(?:换成|改成|换为|改为)(.+)$/su;
const clarify = '你想看哪张图？告诉我画面内容，或说「自拍」，我就给你画。';
const routingNote = qqChatInstruction + '用户要看图、同意你此前的绘图提议、或要求修改图时，' +
  '仅输出 JSON {"qq_image":"完整画面描述"}，由插件实际生成和发送。要补发上一张时仅输出 {"qq_resend":true}。角色自拍的描述以“自拍，”开头。' +
  '描述只包含画面需要的主体、场景、风格等，不包含聊天记录或账号信息。普通聊天和讨论画图技巧时正常文字回复。';

function modelImageAction(reply) {
  try {
    const parsed = JSON.parse(reply.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi,''));
    if (parsed?.qq_resend === true) return {resend:true};
    if (typeof parsed?.qq_image === 'string' && parsed.qq_image.trim()) return {prompt:parsed.qq_image.trim().slice(0,8000)};
  } catch { /* Ordinary chat replies are plain text. */ }
  return null;
}

// Some chat models describe a proposed drawing in ordinary prose. Keep the
// proposed subject separate from an already rendered image until it is requested.
function offeredDrawing(reply, engine) {
  const offer = /(?:^|[，。！\n])\s*(?:要不要|那|好[的啊呀]?[，,]?\s*)?我(?:可以|会|马上|这就|等下|来)?(?:再)?(?:给你|帮你|为你)(?:画|拍|生成|发)(?:一张|一幅|张|幅)([^，。！？?！\n]{1,180})/u.exec(reply);
  if (!offer) return null;
  const subject = offer[1].replace(/(?:好不好|好[吗呀]|吗|吧|给你看看)$/u,'').trim();
  if (!subject || /^(?:图|图片|照片)$/u.test(subject)) return null;
  return imagePrompt(subject, engine) ?? subject;
}

// Conversation keys belong to a single adapter, independent of shared desktop memory.
export class QQImageConversations {
  entries = new Map();
  queues = new Map();
  // Keep model turns, submissions and sends in receive order for each private chat.
  run(key, respond) {
    const task = (this.queues.get(key) ?? Promise.resolve()).catch(() => {}).then(respond);
    this.queues.set(key, task);
    return task.finally(() => { if (this.queues.get(key) === task) this.queues.delete(key); });
  }
  remember(key, entry) {
    this.entries.delete(key);
    this.entries.set(key, {...entry, time:Date.now()});
    let bytes = 0;
    let count = 0;
    for (const [id, value] of [...this.entries].reverse()) {
      bytes += value.image?.buffer?.length ?? 0;
      if (++count > 64 || bytes > 64 * 1024 * 1024 || Date.now() - value.time > 30 * 60_000) this.entries.delete(id);
    }
  }
  async reply(key, text, engine, signal, chat, onGenerate = () => {}, quote = null) {
    signal.throwIfAborted();
    // A specific quote outranks the most recent, possibly unrelated drawing.
    const record = quote ? null : this.entries.get(key);
    const last = record && Date.now() - record.time <= 30 * 60_000 ? record : null;
    const phrase = text.trim().replace(/[。！!？?～~\s]+$/u,'');
    const explicitlyResend = resend.test(phrase) || notReceived.test(phrase);
    const asking = whereabouts.test(phrase) || explicitlyResend;
    let prompt = imagePrompt(text, engine);
    if (quote?.kind === '图片描述' && prompt === null && revision.test(phrase)) {
      prompt = quote.text.slice(0,6000) + '\n本次调整：' + text;
    }
    if (explicitlyResend && last?.image) return {image:last.image, prompt:last.prompt};
    if (asking && last?.offer) {
      prompt = last.offer;
    } else if (asking && last?.prompt && !last.discussed) {
      if (last.image) return {image:last.image, prompt:last.prompt};
      prompt = last.prompt;
    } else if (prompt === null && last?.prompt && another.test(phrase)) {
      prompt = last.prompt;
    } else if (prompt === null && last?.prompt && !last.discussed && revision.test(phrase)) {
      prompt = last.prompt.slice(0,6000) + '\n本次调整：' + text;
    }

    if (prompt === null) {
      let instruction = routingNote;
      if (last?.prompt) instruction += '\n此私聊最近一次请求的画面：' + JSON.stringify(last.prompt);
      if (last?.waiting) instruction += '\n刚才你问对方想画什么。如果这一条是画面描述，请用 qq_image 生成；若换了话题或取消则正常聊天。';
      if (asking) instruction += '\n用户正在追问图片。请从对话提取最近谈妥的画面并用 qq_image 返回；' +
        '若指的是最近一次生图，返回 {"qq_resend":true}。若没有明确主体，询问要画什么。';
      let reply;
      try { ({reply} = await chat(quoteContext(instruction,quote))); }
      catch (error) {
        signal.throwIfAborted();
        if (asking && last?.image) return {image:last.image, prompt:last.prompt};
        throw error;
      }
      const action = modelImageAction(reply);
      if (action?.prompt) prompt = imagePrompt(action.prompt, engine) ?? action.prompt;
      else if ((action?.resend || asking) && last?.prompt) {
        if (last.image) return {image:last.image, prompt:last.prompt};
        prompt = last.prompt;
      } else {
        const waiting = asking || Boolean(action?.resend);
        const offer = !waiting && offeredDrawing(reply, engine);
        if (last || waiting || offer) this.remember(key, {...last, discussed:true, waiting, offer});
        return {text:waiting ? clarify : reply, speak:true};
      }
    }
    onGenerate();
    const result = await generateQQImage(engine.images, prompt, signal);
    this.remember(key, {prompt, image:result.image, discussed:false, waiting:!prompt});
    return {...result, prompt};
  }
}
