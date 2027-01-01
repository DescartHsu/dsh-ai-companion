// Published mainland China holiday periods, inclusive. A make-up working day
// is not a holiday and does not override a task's existing weekday exclusions.
// https://www.beijing.gov.cn/zhengce/zhengcefagui/202511/t20251104_4258873.html
// https://chinajob.mohrss.gov.cn/c/2026-11-09/635850.shtml
const holidays = {
  2026: [[101,103],[215,223],[404,406],[501,505],[619,621],[925,927],[1001,1007]],
  2027: [[101,103],[205,213],[403,405],[501,505],[609,609],[915,915],[1001,1007]]
};
const days = ['周日','周一','周二','周三','周四','周五','周六'];
const holiday = '中国大陆节假日';
const rule = day => '\n\n【AI伙伴提醒规则】按北京时间，遇' + day + '不发送本次提醒。其他日期沿用原有规则。';

// Parse only a complete, new instruction. The quote and the model's output
// never provide the task id, a replacement prompt, or a target session.
export function parseTaskEdit(text) {
  const value = text.normalize('NFKC').replace(/\s+/gu,'').replace(/[。!]+$/u,'')
    .replace(/^(?:请|麻烦)?你?(?:帮我|给我)?(?:以后|今后)?/u,'')
    .replace(/星期|礼拜/gu,'周').replace(/周天/gu,'周日');
  const when = /^(?:中国大陆|中国|国内)?(?:法定|国家法定)?(节假日|节日|假期|假日|周末|周[一二三四五六日])(?:期间|的时候)?(?:也|都|也都)?(不用|不要|不必|别|取消|停止|不再|不|恢复|照常|正常|要|继续)(?:再)?(?:给我)?(?:提醒|推送|通知)(?:我)?(?:了|吧)?$/u.exec(value);
  if (when) {
    const exclude = !['恢复','照常','正常','要','继续'].includes(when[2]);
    const selected = when[1] === '周末' ? ['周六','周日'] : [days.includes(when[1]) ? when[1] : holiday];
    return {kind:'exclusion', selected, exclude};
  }
  const state = /^(暂停|恢复)(?:这个|这条|该)?(?:定时)?(?:任务|提醒|推送)$/u.exec(value);
  if (state) return {kind:'active', active:state[1] === '恢复'};
  const time = value.replace(/^(?:把)?(?:这个|这条|该)?(?:任务|提醒)?(?:时间|频率|间隔)?(?:改到|改成|改为|调整到|调整为|换到)/u,'');
  if (time === value) return null;
  const interval = /^每(?:隔)?(\d{1,5})(分钟|小时)(?:提醒|推送)?(?:我)?(?:一次)?$/u.exec(time);
  if (interval) return {kind:'interval',seconds:Number(interval[1]) * (interval[2] === '小时' ? 3600 : 60)};
  const clock = /^(上午|早上|下午|晚上)?(\d{1,2})(?::(\d{2})|点(?:(半)|(\d{1,2})分?)?)(?:再)?(?:提醒|推送)?(?:我)?$/u.exec(time);
  if (clock) {
    let hour = Number(clock[2]);
    const minute = Number(clock[3] ?? clock[5] ?? (clock[4] ? 30 : 0));
    if (hour > 23 || minute > 59 || (clock[1] && (hour === 0 || hour >= 12))) return {kind:'invalidTime'};
    if (['下午','晚上'].includes(clock[1])) hour += 12;
    return {kind:'time',time:[hour,minute].map(n=>String(n).padStart(2,'0')).join(':')};
  }
  return null;
}

// DSH provides the exact prompt and UTC occurrence in the native reminder.
// Evaluate that date even if a subagent finishes on the next calendar day.
export function quietReason(prompt, occurrence) {
  if (typeof prompt !== 'string' || !prompt.includes('【AI伙伴提醒规则】')) return;
  const instant = Date.parse(occurrence);
  if (!Number.isFinite(instant)) return;
  const date = new Date(instant + 8 * 3600000);
  const weekday = days[date.getUTCDay()];
  if (prompt.includes(rule(weekday))) return weekday;
  const day = (date.getUTCMonth()+1)*100 + date.getUTCDate();
  if (prompt.includes(rule(holiday)) && holidays[date.getUTCFullYear()]?.some(([lo,hi])=>lo <= day && day <= hi)) {
    return holiday;
  }
}

function plan(task, change) {
  if (task.status === 'ended') return {error:'任务已结束，未修改。请在 DSH 查看原任务。'};
  if (change.kind === 'exclusion') {
    if (!task.prompt?.trim()) return {error:'读不到原任务内容，未修改。'};
    let prompt = task.prompt;
    for (const day of change.selected) {
      const line = rule(day);
      if (!change.exclude) prompt = prompt.replaceAll(line,'');
      else if (!prompt.includes(line)) prompt += line;
    }
    const label = change.selected.join('、');
    if (prompt === task.prompt) return {error:change.exclude ? '已设置' + label + '免提醒，无需重复修改。'
      : '没有可移除的' + label + '免提醒规则，原任务保持不变。'};
    return {patch:{prompt}, summary:change.exclude ? label + '不再提醒（北京时间），保留其他规则。'
      : '已移除' + label + '免提醒规则，其他规则不变。', matches:row=>row.prompt === prompt};
  }
  if (change.kind === 'active') {
    const status = change.active ? 'active' : 'paused';
    const label = change.active ? '恢复' : '暂停';
    if (task.status === status) return {error:'已处于' + (change.active ? '启用' : '暂停') + '状态。'};
    return {patch:{active:change.active}, summary:'已' + label + '任务。', matches:row=>row.status === status};
  }
  if (change.kind === 'interval') {
    if (task.kind !== 'every') return {error:'只支持直接调整固定间隔任务的频率，未修改。'};
    if (!change.seconds) return {error:'提醒间隔至少为 1 分钟，未修改。'};
    return {patch:{timing:{kind:'every',every_seconds:change.seconds}}, summary:'提醒间隔已改为 ' + change.seconds/60 + ' 分钟。',
      matches:row=>row.kind === 'every' && row.everySeconds === change.seconds};
  }
  if (change.kind === 'time') {
    const kind = task.kind;
    if (!['daily','weekly'].includes(kind) || !task.timeZone) return {error:'只支持直接调整每日或每周任务的时间，未修改。'};
    const spec = {time:change.time + ':00',time_zone:task.timeZone};
    if (kind === 'weekly') spec.weekdays = task.weekdays;
    return {patch:{timing:{kind,[kind]:spec}}, summary:'时间已改为 ' + change.time + '（' + task.timeZone + '）。',
      matches:row=>row.kind === kind && row.time?.slice(0,5) === change.time && row.timeZone === task.timeZone};
  }
  return {error:'时间无效，未修改。请使用 24 小时制，例如「改到 15:30」。'};
}

export async function editTask(task, change, edit, signal, onSuccess) {
  const name = '「' + (task.title?.trim().slice(0,100) || task.id) + '」';
  const {patch,summary,matches,error} = plan(task,change);
  if (error) return name + error;
  const request = {id:task.id, action:'update', expectedUpdatedAt:task.updatedAt ?? null, patch};
  const result = await edit(request, signal);
  if (result?.code === 'schedule_not_found') return '原任务已不存在，未修改。';
  if (result?.code === 'schedule_conflict') return name + '刚刚被改动，未覆盖。请核对最新设置后再试。';
  if (result?.id !== task.id || result.code || !matches(result)) return '未能确认修改结果，请在 DSH 核对原任务。';
  onSuccess();
  return '已更新' + name + '，' + summary;
}
