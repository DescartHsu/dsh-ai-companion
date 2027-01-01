# AI伙伴（DSH AI Companion）

原生 Cordis 插件 + 共用角色引擎。原创实现，仅参考 Constellation 的本地持久记忆、连续角色状态方向，没有复制其代码、提示词或素材。角色心跳与情绪都是数值模拟。

## DSH 兼容性（0.1.36）

- 官方 QQ Bot 支持引用单项任务的提醒或确认消息修改原任务。明确的修改直接走 DSH 原生编辑接口，聊天模型不可用时也能操作。

- 官方 QQ Bot 私聊支持引用定时报告发送「补跑一下」。需要 DSH 提供定时任务列表和手动运行接口。

- 在 QQ 私聊中长按机器人曾经发来的答复，选择「回复」后直接追问。AI伙伴会把选中的消息与本次问题一起交给当前模型。

- 定时任务在主会话启动后台子代理后，AI伙伴会等待相关子代理完成，再推送主会话的汇总。详见下方「在 QQ 私聊创建定时任务」。

- 修复 DSH 0.3.0-rc.1 移除 `requestRejection()` 后无法加载设置和角色图像的问题。插件按宿主提供的接口选择路由，使用新版 DSH 的主人专用 Fetch 通道，保留旧版已授权访客的只读视图。
- 在 DSH 0.2.2-rc.5、0.3.0-rc.1 和 0.4.1-alpha.1 的隔离组件中验证了加载、工具注册、角色状态读取、任务推送、引用编辑、补跑和卸载。QQ 收件使用模拟通道。未在目标桌面和真实手机上复测。

- Node 自动化测试覆盖模型协议、HTTP 服务、QQ 鉴权及去重、用户隔离、持久化恢复、并发和生命周期。
- 不接管 DSH 默认对话，不假设内部模型/界面 API。DSH 通过 `companion_chat`、`companion_state` 调用角色。

## 已实现

1. `package.json` 的 `dsh.bundle.patch`、`cordis.patch.yml`、`apply` 和返回式生命周期清理。
2. OpenAI 兼容 `/chat/completions`：自定义 URL、模型、环境变量密钥、超时、响应校验、停止时取消请求。
3. 人格、边界、共享角色状态（心情、精力、信任、模拟 bpm）、定时恢复。状态规则在 `src/engine.js`，是透明启发式，不是情感识别模型。
4. 每个身份独立保存最近 40 条对话、最多 500 条显式记忆；提示中使用最近 20 条对话和最近 20 条记忆。明确添加/删除记忆，不自动提取长期事实。原子文件替换、单进程数据锁。
5. QQ 支持腾讯官方机器人 WebSocket 和 OneBot 11 HTTP 服务，两种通道都按白名单处理私聊文字和语音。语音和文字共用角色、记忆及同一段对话。
6. QQ 私聊可通过独立的生图和语音服务生成图片、识别语音和朗读回复。管理 API 仅监听 127.0.0.1。
7. DSH 设置左侧的「AI伙伴」角色状态页展示本地打包的原创 3D 风格全身立绘，主人可选择男或女，选择随角色数据保存，并在下一轮对话中生效，并显示角色心情、精力、信任度和模拟心率，每 5 秒自动刷新，也可点击「刷新」手动读取。

## 先独立运行

需要 Node.js >=22。在源码目录的 PowerShell 中安装依赖并准备配置：

```powershell
npm ci
Copy-Item config.example.json config.local.json
$env:COMPANION_API_TOKEN = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$env:COMPANION_LLM_KEY = '你的模型服务密钥'
# 修改 config.local.json：llm.baseUrl、llm.model；baseUrl 通常以 /v1 结尾。
npm test
npm start -- "$PWD\config.local.json"
```

从源码运行时使用 `npm start`。在已安装此 npm 包的项目中，可以运行 `npm exec -- dsh-ai-companion "配置文件的绝对路径"`，或用 `npm exec -- dsh-ai-companion --help` 查看用法。示例配置随包提供，位于 `node_modules/dsh-ai-companion/config.example.json`。

这个 PowerShell 环境只对它启动的进程生效；不要把真实密钥写进项目或提交记录。关闭进程后临时令牌会丢失，需要重新配置客户端。

另开 PowerShell，设置同一 API 令牌：

```powershell
$headers = @{Authorization="Bearer $env:COMPANION_API_TOKEN"}
Invoke-RestMethod http://127.0.0.1:17861/state -Headers $headers
$body = @{text='你好，澜'} | ConvertTo-Json
Invoke-RestMethod http://127.0.0.1:17861/chat -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body))
```

## 安装为 DSH 原生插件

在源码目录中执行下方命令。已有压缩包时，在压缩包所在目录直接执行第二行。升级时保留原有配置和数据目录。同一 dataDir 同时只能启动一个实例，切换到桌面前请先停止独立运行实例。

```powershell
npm pack
dsh plugin --profile desktop add (Resolve-Path ".\dsh-ai-companion-0.1.36.tgz").Path
```

1. 检查 `%USERPROFILE%\.dsh\profiles\desktop\package.json`，在 `dsh.profile.bundles` 数组添加 `"dsh-ai-companion"`（如已有则不重复）。本机其他原生插件也使用此机制。
2. 首次启用会在 `~/.dsh/ai-companion/` 创建 `config.json` 和随机管理令牌 `api.token`，可直接使用 `companion_state`。如需聊天，在该配置中填写 `llm.baseUrl`、`llm.model`，并为启动 DSH 的进程设置 `COMPANION_LLM_KEY`。如需调用本机管理 API，可在 PowerShell 中运行 `$env:COMPANION_API_TOKEN = (Get-Content -Raw "$HOME/.dsh/ai-companion/api.token").Trim()`。自定义配置仍按 `configPath`、`COMPANION_CONFIG` 的顺序优先使用。
3. 重新启动 DSH，使新环境和插件生效。插件依赖真实的 `tools` 服务。如果启动失败会明确报错，不伪造工具或悄悄退化。
4. 打开 DSH 设置，在左侧选择「AI伙伴」。右侧标题显示当前运行的插件版本。在「角色状态」点击角色名旁的「改名」，输入新名字并保存，下一次聊天就会使用这个名字。也可在聊天中请求：“调用 companion_state 查看角色状态”。
5. 卸载：从 bundles 数组去掉本插件，再运行 `dsh plugin --profile desktop remove dsh-ai-companion` 并重启。数据独立保存，不随包卸载删除。

默认角色数据在 `%USERPROFILE%\.dsh\ai-companion\state.json`。每个数据目录同时只允许一个 AI伙伴实例运行。插件重启时会自动回收已退出进程留下的 `engine.lock`，包括旧版本留下的进程号锁。如果提示某个进程正在使用目录，请先关闭对应的独立实例或 DSH，再启用插件。如果明确提示锁缺少有效进程号，请完全退出使用此目录的实例，再将锁文件改名备份。角色数据与锁文件分开保存。

## QQ 私聊语音

在 **设置 → AI伙伴 → 语音** 保留默认的 **跟随来信**。你打字，她回文字；你发语音，她听完后用角色音色发一条 QQ 语音。两种输入使用同一个 QQ 身份、工作区或聊天模型。语音里提出画图请求也可以收到图片。

1. 在「语音合成」填写完整的 TTS 请求地址、模型和该服务的 API Key。地址按输入保存和调用，支持自定义路径、末尾斜杠与查询参数。例如标准地址 `https://服务地址/v1/audio/speech`，或本机服务的 `http://127.0.0.1:8880/tts`。已有地址可直接在设置中修改，修改地址时需重新填写对应的 API Key。本机免密服务可留空 Key。服务接收兼容 OpenAI Audio Speech 的 JSON 请求，并返回 24 kHz 单声道 16 位小端 PCM 或 WAV。插件内置 QQ SILK 编码。
2. 在角色名下填写服务商提供的音色 ID。配置按角色名保存，切换性别会使用该角色对应的音色。「随角色心情调整语速」将朗读速度调整到 0.85～1.15 倍。
3. 官方 QQ 语音若自带转写，会直接用于对话。若希望处理没有转写的语音，或使用 OneBot，再填写兼容 `POST /audio/transcriptions` 的识别服务地址、模型和独立密钥。它接收音频文件并返回含 `text` 字段的 JSON。本机识别服务也支持回环 HTTP。
4. 点击「保存语音设置」，下一条私聊即生效。需要固定输出时可选「仅文字」「仅语音」或「文字＋语音」。识别失败时会请你重发，合成或语音发送失败时会发回原回复文字。文字已经发出时不会因朗读失败再发一次。

使用 Fish Audio 时，在「TTS 服务类型」选择「Fish Audio」，地址填写 `https://api.fish.audio/v1/tts`，也可使用兼容该接口的完整自定义地址。TTS 模型填写账号可用的模型 ID，例如 `s2-pro`。API Key 填 Fish Audio 的密钥，角色音色填声音详情页的 `reference_id`，男女两栏可以先填同一个声音 ID。模型 ID 和音色 ID 分别用于选择语音引擎和声音。

Fish Audio 模式将模型放入 `model` 请求头，发送 `text`、`reference_id` 和 `prosody.speed`。从 0.1.22 起请求 24 kHz、16 位单声道 PCM，直接转换成 QQ SILK 语音。返回 WAV 的兼容服务仍可使用，并支持流式 WAV 未知长度文件头。旧版 OpenAI 配置升级后需手动选择 Fish Audio 并保存。接口参数依据 [Fish Audio 官方文档](https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech)。

遇到只回文字时，在语音页点击「保存并试听」。它会保存当前设置，用当前角色音色合成一小段测试语音，经过 QQ SILK 转换后供页面播放。测试会调用已配置的 TTS 服务，费用按服务商规则计算。试听成功后，再发一条 QQ 语音，查看同页的「语音处理状态」和「最近私聊」。页面会显示来信类型、实际使用的服务和模型，以及合成、转换、QQ 发送或文字回退的结果。HTTP 状态码、QQ 错误码和常见网络错误码会显示在此处。

语音设置保存在数据目录的 `tts.private.json`。API Key 保存在这台机器上，设置页面只显示是否已保存。处理状态仅保存在当前运行实例内，不包含聊天原文和密钥。QQ 已提供转写时不会向识别服务传音频。合成服务仅接收当次要朗读的回复及朗读参数。

## QQ 私聊生图

打开 **设置 → AI伙伴 → 生图**，勾选「启用 QQ 生图」。填写生图 API 地址、服务商提供的生图模型 ID 和 API Key，再点「保存生图设置」。支持 OpenAI Images 兼容的同步接口，可填写完整生成地址或以 `/v1` 结尾的基础地址。本机免密服务可留空密钥。配置即时生效，重启后保留。

用已授权账号私聊机器人，发送 `/draw 月光下的一只白猫，水彩风格`，或直接说「帮我画一张雪山日出」。成功后，官方 QQ Bot 和 OneBot 都会把图片发回原私聊。接口应在 `data[0].b64_json` 中返回 PNG、JPEG 或 WebP，或在 `data[0].url` 中返回 QQ 可访问的 HTTPS 图片链接。普通聊天继续使用已有的工作区或聊天模型。

角色自拍可以直接发「自拍」「给我发张自拍」或「自拍，背景是海边」。插件将当前角色名、所选性别与对应立绘的外观描述加入生图提示词。具体画面由配置的生图模型生成。

可以接着问「图呢？」。如果刚生成过图，机器人会在同一私聊补发最近的原图；如果只讨论过要画的内容，会结合对话确定画面后生成。发「换成水彩风格」可以按上一张的描述再画一张。原图仅临时缓存在内存中，重启插件后清空；每个 QQ 私聊独立。

只有 DSH 主人可以管理接口。密钥保存在插件数据目录的 `image-api.private.json` 中；界面仅显示密钥是否已保存。请勿分享这个文件。更换接口地址时，应重新填写该接口的密钥。

## QQ 官方机器人私聊

**引用消息修改原任务**

长按官方 QQ Bot 主动发来的单项任务提醒，选择「回复」，用文字单独发送一条修改要求。v0.1.35 已记录且未过期的提醒可继续用。v0.1.36 起也可以引用创建、修改或补跑成功后的确认消息。插件只按该机器人和私聊收件人对应的消息编号查找任务，重新核对权限和任务版本。未匹配、一个报告有多个任务、绑定变化或编辑冲突时不会猜测目标或覆盖改动。

| 回复示例 | 对原任务的影响 |
| --- | --- |
| 法定节假日也不要提醒我 | 给原任务追加免提醒规则，已有的周日规则、任务时间和收件人不变 |
| 周末不提醒、周三也不要提醒 | 分别设置周末或指定星期免提醒 |
| 节假日恢复提醒 | 只移除 AI伙伴添加的节假日免提醒规则 |
| 改到 15:30 | 调整每日或每周任务的时间，保留原时区及星期 |
| 改成每30分钟提醒一次 | 调整固定间隔任务的频率 |
| 暂停提醒、恢复提醒 | 暂停或恢复整个任务 |

免提醒按北京时间判断 DSH 给出的触发日期。中国大陆假期日历依据国务院办公厅公布的[2026 年安排](https://www.beijing.gov.cn/zhengce/zhengcefagui/202511/t20251104_4258873.html)和[2027 年安排](https://chinajob.mohrss.gov.cn/c/2026-11-09/635850.shtml)，后续年份需要更新日历。补班日不自动解除原有的星期限制。DSH 仍会按原时间触发，插件会在 QQ 推送前拦截命中规则的提醒。多个任务合并输出时若包含免提醒任务，整份结果保留在桌面，可在「定时任务推送状态」查看原因。

**引用报告补跑任务**

在官方 QQ Bot 私聊中，长按升级后收到的单项定时报告，选「回复」，单独输入「补跑一下」或「重新执行一次」。长报告可引用其中任意一段。插件会核对当前机器人、已授权收件人及任务归属，直接调用 DSH 的「立即运行」。这会重新执行原任务的操作，包括可能涉及的文件写入或消息发送。QQ 返回提交状态，实际结果仍走原任务的推送流程。若提示无法确认，请先在 DSH 查看执行记录，避免重复操作。

每个机器人在数据目录的 `qq-report-links.private.json` 中保存最近 256 条报告及任务确认消息的关联，匹配有效期为 7 天，重启后仍可用。索引只保存组合标识的哈希、任务 ID、时间和接管标记。v0.1.35 以前的报告、普通聊天、混合多任务报告、没有可匹配编号的引用或已失效的授权都不能直接补跑。请在 DSH 中找到原任务，点击「立即运行」。

**引用答复**。例如机器人先列出三个备选方案，又回答了其他问题。长按最初的方案消息，选择「回复」，输入「按第二个来，具体怎么做？」即可。支持 AI伙伴独立模型和 DSH 工作区。可引用普通文字、主动推送、语音原稿和生成图片的画面描述。图片引用不会识别实际像素。

每个机器人按私聊账号在内存中记录最近发送成功的消息编号和摘要，最多 1,024 个索引键，最长可查询 24 小时，每条最多 8,000 个字符。重启或切换机器人连接后，官方 QQ 通道仍可读取平台随引用附带的原文或语音转写。若只收到无法匹配的编号，机器人会请你粘贴原文。设置中的「QQ Bot → 私聊收发 → 最近私聊」显示引用识别状态。OneBot 私聊支持以 `reply` 消息段引用本次运行期间的答复。

打开 **设置 → AI伙伴**，默认显示「角色状态」。点击横向排列的 **QQ Bot**，选择 **扫码接入** 并用手机 QQ 确认绑定，或点击 **手动接入** 输入 AppID 和 AppSecret 后保存连接。每个 AI伙伴实例连接一个官方 QQ 机器人。显示「已连接」后，用手机 QQ 私聊机器人发送页面上的完整 `/pair` 命令。回到设置，核对配对账号并点击 **授权此账号**；需要共享桌面记忆时先勾选对应选项。授权即时生效。使用 AI伙伴配置文件回复时，需要配置角色模型。使用沙箱时请在 QQ 开放平台添加测试账号。

在 **QQ Bot → 会话设置** 中可以选择 DSH 已登记的工作区、模型供应商和模型，或跟随 DSH 当前默认模型。选择其他目录时可以使用宿主目录选择器或输入绝对路径。宿主提供智能体预设时也可选择预设。点击 **保存会话设置** 后从下一条 QQ 消息生效，重启后保留。DSH 模式复用宿主已配置的模型凭据；已有机器人的默认回复方式是 AI伙伴配置文件。

如果显示「已连接」却没有回复，用已授权的 QQ 私聊发送 `/ping`。这个命令直接测试 QQ 收发，无需模型，也不会写入角色记忆。打开 **QQ Bot → 私聊收发** 查看最近私聊的接收时间和处理结果。时间没有更新时，核对正在私聊的机器人、开放平台的私聊权限及沙箱测试账号；显示「账号尚未授权」时，使用页面上的配对码重新配对并授权。收到「QQ 收发正常」后再发一句普通文字，可进一步检查 DSH 会话和模型。

DSH 模式下，白名单账号可与该工作区中的 DSH 智能体交互，工具权限取决于实际宿主和预设。会话按机器人、QQ 用户、工作区、实际模型和预设分别保存。切换回相同设置和账号后会续接原有会话。角色状态及显式记忆仍由 AI伙伴管理。

桌面打开同一条 QQ 会话时，可以继续私聊。插件会等待桌面当前轮次结束，复用已打开的会话，并按 QQ 消息所属轮次取回文字。若桌面追加的输入与 QQ 消息合并到同一轮，该轮结果会留在工作区，QQ 会收到提示。

桌面保存的凭据与授权名单位于数据目录的 `qq-official.private.json`，其中包含本地明文密钥，请勿分享该文件。此文件优先于主配置中的官方 QQ 设置。可在页面断开连接，重启后保留选择。已有 OneBot 11 配置继续由主配置管理。

独立运行时也可通过配置文件和管理 API 完成绑定：

1. 在 QQ 机器人开放平台创建支持私聊的机器人，取得 AppID 和 AppSecret。使用沙箱时，将测试账号加入平台允许的测试范围。
2. 在 `config.local.json` 将 `qq.enabled` 设为 `true`、`qq.mode` 设为 `"official"`，把 AppID 作为字符串填入 `qq.appId`。在启动 Companion 或 DSH 的环境中设置 `QQBOT_APP_SECRET`。首次绑定可将 `allowedUsers` 留作空数组。
3. 启动后，在已设置同一管理令牌的 PowerShell 中执行下方命令。`connection` 显示 `connected` 时，用自己的手机 QQ 私聊该机器人，发送输出中的完整 `/pair` 命令。

```powershell
$headers = @{Authorization="Bearer $env:COMPANION_API_TOKEN"}
$status = Invoke-RestMethod http://127.0.0.1:17861/qq/status -Headers $headers
$status.connection
"/pair $($status.pairingCode)"
```

4. 再次查询 `/qq/status`，将 `pairedOpenId` 填入 `qq.allowedUsers` 数组。需要与桌面共享主人记忆时，将同一个值填入 `qq.ownerOpenId`。重启 Companion 后，此账号即可与角色对话。每位其他用户可分别配对，使用各自独立的记忆。配对码每次成功使用后都会更新，配对只确认 OpenID，授权由本地白名单控制。
5. 私聊文字触发模型并通过原消息 ID 回复。SDK 管理令牌刷新、心跳和断线重连；状态可查看 `connecting`、`connected`、`reconnecting` 或错误信息。首次凭据获取失败或网关终止连接时，检查配置和平台权限后重启。官方通道只需出站网络连接。

实现参考了 dsh-im 对腾讯 SDK 的使用方式。[dsh-im 的 QQ 通道](https://github.com/xmanrui/dsh-im/blob/fc2ceab217309f8973afa03c58cdd8ff3e900130/src/channels/qq/qq-runtime.mjs) · [腾讯 SDK](https://github.com/tencent-connect/qqbot-nodejs)

## 多个官方 QQ 机器人

在「设置 → AI伙伴 → QQ Bot」点「添加机器人」，扫码或填写新机器人的 AppID 与 AppSecret。使用新机器人自己的配对码授权 QQ 账号。在「当前机器人」中切换即可编辑备注、工作区、模型、预设、授权账号和桌面推送收件人。「生图」和「语音」页也有同一选择器，可为每个机器人配置不同的服务、密钥与音色。

在「设置 → AI伙伴 → 角色状态」选择当前机器人。「改名」和性别选择会应用到该机器人的聊天和自拍。「调整模拟状态」可以修改心情、精力、信任度和模拟心率。各机器人的状态分别随自己的聊天和心跳更新。主机器人沿用原桌面角色，升级已有的其他机器人或新增机器人时，会复制一次主机器人的角色和当前数值，之后分别保存。

切换设置时其他机器人继续在线。重启会恢复已启用的连接，单独断开的机器人保持停用。普通 QQ 私聊记忆按机器人和用户区分，只有显式授权共享主人记忆的账号使用主人身份。

同一桌面任务会通过每个已开启桌面接管的机器人发送一次。已绑定的定时任务只由绑定它的机器人发送。

## 接管 DSH 桌面任务消息

在「设置 → AI伙伴 → QQ Bot → 接管 DSH 消息」选择自己已授权的 QQ 账号，设置立即生效。默认关闭。保持 DSH 运行，并在手机 QQ 的机器人资料页开启「允许主动发送」。

桌面主人在任一工作区发起的任务完成后，手机会收到最终文字。过长的答复会附上到 DSH 查看全文的提示。设置页显示最近一次桌面推送的时间和结果。可以先在桌面让 DSH 回复一句「桌面推送测试」，然后查看手机。

已有天气等定时任务继续使用原收件人。插件能从任务目录确认来自桌面的未绑定任务，也会推送到所选账号。QQ 私聊的常规回复、子代理的中间结果和已取消的桌面任务不会重复转发。选择「关闭推送」可停用桌面转发。

## 在 QQ 私聊创建定时任务

1. 在「设置 → AI伙伴 → QQ Bot」使用官方 QQ 机器人，并将回复方式设为「DSH 工作区与模型」。工作区或预设需提供 DSH 原生定时任务工具。
2. 给已配对并授权的机器人发私聊，例如「每天北京时间早上 8 点查广州天气，然后在 QQ 发给我」。机器人用 DSH 原生工具创建任务时，会把任务自动绑定到发起请求的 QQ 私聊。
3. 在手机 QQ 的机器人资料页开启「允许主动发送」。任务仍可在 DSH 定时任务页面查看、暂停或删除，也可使用「立即运行」试推。QQ Bot 设置页会显示最近的推送结果。

保持 DSH 运行。任务产生最终答复后，插件通过官方主动单聊接口发送结果。QQ 接口受理后，设置页显示「QQ 接口已接受推送」；平台拒收时显示返回的错误码。[QQ 主动消息规则](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html)

**后台子代理汇总**（0.1.33）。定时任务分组执行时，推送记录会显示等待中的子代理数量。AI伙伴根据主会话登记的子代理 ID 和 DSH 回报来源关联每次执行。进度和子代理原文留在桌面。所有相关子代理结束后，插件只推送主会话该轮的最终文字。超长汇总按顺序分段发送，每段都受 QQ 主动消息额度限制。若发送失败，可在推送记录查看进度和错误。

请在任务开始前绑定收件人，执行期间保持主会话和插件运行。关联只保存在当前会话内存中，最长等待 6 小时。重启、插件重载或超过时限后不会自动补发。若汇总轮混入其他任务、用户输入或未知来源，或发送时原绑定与授权不再有效，汇总会留在桌面。

旧任务也可点击「立即运行」验证。收件人缺失时，常规定时回复会按当前机器人、已授权账号、原工作区、模型与预设核对 QQ 私聊里的任务创建记录，核对成功后自动保存收件人并投递本次结果。原会话记录已清理或路由已更换时，插件可能无法恢复归属。多个任务共用一条答复时，收件人须一致。0.1.23 手动绑定的任务可继续使用。

在已授权的 QQ 私聊发送 `/push-test`，机器人会通过主动消息接口发送一条测试消息，无需等待任务。接口拒绝时，机器人会在当前私聊回复失败提示和可用的错误码。

0.1.27 修复了 DSH 自动附加时间快照等上下文时被误判为混合输入、最终跳过推送的问题。升级后可对原任务点「立即运行」；已保存的 QQ 收件人会继续使用。若同轮还有用户插话或未知来源的输入，推送记录会显示来源类型。

若主动测试成功但天气未到，打开「设置 → AI伙伴 → QQ Bot → 定时任务推送状态」，点「检查已有任务」并选中天气任务。可查看 DSH 最近触发时间、绑定的收件人和该任务的最近记录。若显示未绑定，可以选择已授权账号并点击「绑定此任务」，然后在 DSH 对原任务点「立即运行」。插件保留最近 40 条状态记录，按机器人账号显示，重启后仍可查看。没有任务目录时，仍可检查本版观察到的任务。

## 已有 OneBot 11 服务

已有配置省略 `qq.mode` 时继续使用 OneBot。新配置可将整个 `qq` 对象替换为以下内容，再填入自己的白名单。

```json
{"enabled": true, "mode": "onebot", "baseUrl": "http://127.0.0.1:3000", "tokenEnv": "ONEBOT_ACCESS_TOKEN", "secretEnv": "ONEBOT_WEBHOOK_SECRET", "allowedUsers": ["你的QQ号"], "ownerQQ": ""}
```

1. 配置 `qq.enabled=true`、`baseUrl`（仅允许本机 HTTP(S)）、`allowedUsers`（QQ 号字符串数组）。
2. 如需 DSH 与自己 QQ 共享记忆，设置 `qq.ownerQQ` 为自己的 QQ 号。其他白名单账号使用独立的 `qq:<QQ号>` 身份。
3. 在启动环境设置 `ONEBOT_ACCESS_TOKEN` 与 `ONEBOT_WEBHOOK_SECRET`，与 Bot 配置一致。Bot HTTP 上报地址为 `http://127.0.0.1:17861/onebot`，启用 secret 签名。
4. Bot 以消息段数组上报文字或单个 `record` 语音段。插件可读取 QQ 音频链接，或通过本地 OneBot 的 `get_record` 获取 WAV。只有通过签名及白名单检查的私聊才会进入对话。
5. 只在收到合法私聊后调用 `send_private_msg`。默认无主动发送、重试或广播。

去重只保存在进程内 10 分钟；重启后可能重复处理。发送失败不会自动重发，避免重复消息；模型回复可能已经保存但未送达 QQ。此版本不保证跨进程 exactly-once。

## 在 DSH 对话中管理长期记忆

可以说「请 AI伙伴记住，我喜欢乌龙茶」「列出 AI伙伴记住的事」或「让 AI伙伴忘记我喜欢乌龙茶这条记忆」。三个工具分别是 `companion_remember`、`companion_memories`、`companion_forget`。列表每次显示最多 20 条，提供下一页的偏移量。删除使用记忆 ID。它们处理桌面主人的显式记忆，QQ 用户按绑定身份共享或隔离。记忆操作本身无需配置角色模型。删除单条记忆后，旧对话仍可含有原文。

## 本机管理 API

除 `/onebot` 使用事件签名外，所有接口要求 `Authorization: Bearer <COMPANION_API_TOKEN>`，拒绝浏览器 Origin 请求。接口只操作配置的 ownerId，不能通过传入身份读取其他用户记忆。

| 方法/路径 | 请求体 / 结果 |
|---|---|
| GET /state | 模拟状态 |
| GET /qq/status | QQ 通道模式，官方模式还返回网关连接状态和本机配对信息 |
| POST /chat | `{ "text": "你好" }` → `{reply,state}` |
| GET /memories | 显式记忆列表 |
| POST /memories | `{ "text": "我喜欢茶" }` → 带 id 的记忆 |
| POST /forget | `{ "id": "记忆ID" }` |
| POST /clear | `{}`，清除主人对话及记忆；共享角色数值不重置 |

历史对话仍会影响回答：删除单条记忆不会擦除包含同一内容的历史，要彻底清除该身份信息请使用 `/clear`。存储为本机明文 JSON；不要让不可信用户访问数据目录。聊天内容与选入的记忆会发给配置的模型服务。单角色所有聊天串行执行，等待队列最多 32 项。

## 测试与下一步

```powershell
npm test
npm run check
npm run test:package
```

在源码仓库运行以上命令。QQ 官方通道测试使用真实 SDK 与本机模拟网关，覆盖私聊回复、白名单和断线恢复。`test:package` 会创建真实的 npm 压缩包，在临时项目中安装并解析依赖，检查命令行入口、插件注册和卸载。GitHub Actions 在 Windows 和 Linux 上使用 Node.js 22、24 执行这些检查。发布前可用 `npm pack --dry-run` 检查文件清单。

可在临时目录安装待验证的 DSH 版本，运行宿主兼容性测试。需要 Node.js 24。更换以下版本号即可测试其他宿主版本。

```powershell
$sdkDir = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
npm install --prefix $sdkDir --ignore-scripts --no-audit --no-fund @deepseek-ai/dsh@0.3.0-rc.1
$env:DSH_SDK_ROOT = Join-Path $sdkDir 'node_modules\@deepseek-ai'
node test/host-smoke.cjs
```

也可使用本机 Electron 内置组件，按提示输入 DSH 安装目录。

```powershell
$env:ELECTRON_RUN_AS_NODE='1'
$dshDir = Read-Host 'DSH 安装目录'
$env:DSH_SDK_ROOT = Join-Path $dshDir 'resources\app.asar\dsh\node_modules\@deepseek-ai'
$env:COMPANION_SMOKE_OUTPUT="$PWD\host-smoke.json"
& (Join-Path $dshDir 'DeepSeek Harness.exe') "$PWD\test\host-smoke.cjs"
Get-Content host-smoke.json
Remove-Item Env:ELECTRON_RUN_AS_NODE
```

`src/extensions.d.ts` 定义了可选扩展契约。后续方向包括图谱记忆检索、主动消息授权和静默时段、Live2D 视图与视频生成。

接口证据、边界和原始 0.1.0 测试报告见源码仓库中的 `docs/verification.md`。
