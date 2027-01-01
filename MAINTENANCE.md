# App.vue 维护地图

本页用于后续功能修改、排查和评审。先按功能查主模块，再检查同一行的联动与回归；模块已拆开不代表这些联动已经消失。

下文的 `src/`、`scripts/`、`tmp-memcheck/` 均相对仓库内 `app/android/web-src/`。运行 Web 命令也在该目录执行。

**已有自动化可直接用。** 先看 [Harness 与 Avo 测试工具速查](../AGENTS.md#测试工具速查)，再按下表选择联动检查。套件筛选见[正式验证入口](#正式验证入口)，设备首装与复跑见 [Avo 验收](Avo_验收.md)。

## 真实入口与职责边界

- 主页面入口是 `src/main.ts` → `src/App.vue`。不要修改仓库根目录的旧 `App.vue`。
- 悬浮模型入口是 `src/float/main.ts` → `src/float/FloatApp.vue`；悬浮聊天入口是 `src/float/bubble.ts` → `src/float/BubbleApp.vue`。共享设置、聊天、模型、TTS 或记忆服务的变动要检查这两个入口。
- `components/` 负责展示和用户事件；`composables/` 负责对应功能的响应式状态与操作；`services/` 负责传输、存储、模型、音频和业务规则。组件通过 props/events 接线，不各自维护第二份业务状态。
- `App.vue` 保留页面组合、跨功能回调、watch/hook 注册位置，以及启动、前后台和卸载编排。保留这些接线是为了让顺序可见，不以进一步压低行数为目标。
- `vite.config.ts` 同时构建 main、float、bubble，输出到 `app/android/app/src/main/assets/web/`。这是生成目录，修改源文件后通过构建更新，不直接编辑生成包。
- Android 接口位于 `app/android/app/src/main/java/com/noridroid/`，重点是 `ChatBridge.kt`、`MainActivity.kt`、`FloatService.kt`、`PomodoroEngine.kt`。

## 按功能查影响范围

桌宠指向、图片说明接续、换机预检、电台和站点计价的使用边界与专项见[八项优化实施与验证](NoriDroid_八项优化实施与验证_20261227.md)。分屏框选由主窗口确认，`LookPointer.kt` 管理临时描边，`LookFrame.kt` 核对坐标，`FloatService.kt` 与 `FloatApp.vue` 负责避让和视线。悬浮聊天单独在气泡里请求整屏授权，裁剪和打码都只作用于本机预览。电台悬浮暂停由 `FloatRadioControl.kt` 转交 `useRadioPlayer.ts`，不得另存播放进度。用量站点 ID 由 `UsageLedger.kt` 从规范化主机与端口生成，旧记录不补猜站点。

主应用电台由竖屏侧栏和横屏 Dock 进入。首次从「逛逛」开始。`RadioPage.vue` 管栏目切换、原文外开校验与 Android 返回，`RadioFeed.vue` 管列表锚点，`RadioThread.vue` 管选段、对照和可见回复。`useRadio.ts` 持有显式兴趣与节目任务，首次打开列表才创建会话级 `useRadioFeed.ts`。后者处理逐栏目更新、等待用户确认的新列表和搜索取消。目录缓存见 `services/radio/catalog.ts`，追帖、回复版本与独立收藏见 `reading.ts`。

`services/radio/feed.ts` 校验各站条目、回复归属和原文链接，`feedTransport.ts` 负责取消、超时和请求回执。Android 只在 `MainActivity.kt` 注册 `NoriFeed`，`FeedBridge.kt` 隔离并发任务，`FeedTransport.kt` 处理固定目录和限流，用户选择的公开订阅由 `PublicFeed.kt` 校验地址、DNS 与跳转，支持系统 HTTP 代理，`FeedItems.kt` 解析 JSON 与 RSS。销毁时先停止任务，再经 `WebViewCleanup.kt` 移除接口。勿为电台放宽悬浮入口或共享导航范围。

`RadioSubscriptions.vue` 管理预览与用户确认，`useRadioSubscriptions.ts` 持有订阅清单、条目缓存、更新提醒和并发队列。`services/radio/subscriptions.ts` 处理播客和订阅条目、OPML 解析与导出。系统文件选择器沿用 `TransferBridge.kt` 的独立 OPML 入口。订阅顺序、分组和各自的更新间隔保存在订阅清单中。更新时机由 `useRadioFeed.ts` 统一编排。`RadioArticle.vue` 管理站内阅读、字号和进度，`FeedArticle.kt` 提取纯文字段落。`preferences.ts` 从当前列表挑选每日内容，`RadioPage.vue` 将临时选材交给原制作确认页。

`useRadioComment.ts` 持有本次对照的短评与临时音频。`useRadioPlayer.ts` 是短评和正式节目的唯一播放器，短评不改档案或续听进度。Fish/Cosy 和聊天语音共用串行传输。普通回复在播出时只显示文字，后台暂停。主舞台画布在「做节目」和正式播放时复用。电台独立操作不写主聊天、日记或用户记忆。「聊这一章」经确认附上单轮材料，后续用户消息和回复遵循聊天历史规则。定向回归用 `pnpm test:all --group=radio`，含三个电台 Node 专项、`test-chat-controls`、`test-data-transfer` 和 `test-app-resume`，联查 `test-chat-session`、BGM、番茄钟与 Android JVM 测试。手机验收见[电台直播间与资讯流](电台直播间与资讯流.md)。

悬浮窗轻点模型时，`FloatService.kt` 按原生身体矩形判定手势，`FloatGreeting.kt` 管理短句、聊天按钮和淡入淡出。动作复用 `FloatApp.vue` 的模型标记与回待机流程。只有按钮打开原有悬浮聊天。屏幕边缘定位见 `FloatingGeometryTest`，实际点按、拖动、缩放与动画流畅度需手机验证。

停留轻靠与屏幕坐标速度采样由 `FloatTouchGesture.kt` 管理。手指移动交回原生拖动，向边缘快推由 `FloatEdgeDock.kt` 收起至衣角；展开恢复拖动前的画布原点，收起态只保留衣角的触摸窗口。旋转、原生暂停、重置与退出联查 `FloatService.kt`。`FloatingGeometryTest` 区分边缘快推、慢拖与斜向移动。

记忆库打开时将共用弹层滚回顶部，露出数据海、列表、管理和搜索。数据海用统一星图展现所有日期的主题，`components/memorySeaView.ts` 从已过滤的摘要、生效记忆和记忆块派生主题，同名主题归到一颗星。`components/MemorySea.vue` 管理搜索、主题导航和详情。`components/MemoryGraph.vue` 共用在两层星图，沿用原有深海波纹、青色菱形和暖色圆点，处理拖动和星点交互。`components/memoryStarProjection.ts` 计算旋转、投影和曲线。外层按星点空间相邻关系装饰连接，内层曲线对应实际的总结与记忆所属关系。条目与列表共用 `components/MemoryEntry.vue` 和原有修订操作。验证入口是 `e2e-mem-menu`，覆盖入口滚动、统一星图、拖动曲线、返回后保持视角及详情。

接续留言不需要改设置。专注面板可暂存一句，替换既有留言前会确认。主聊天工具菜单与悬浮聊天都可「接着上次」取回草稿；也可输入 `给下次的自己留一句：先改第三段`、`接着上次` 或 `清除接续留言`。`services/chat/continuation.ts` 持有共享的 `continuation.json`；存取不发模型请求、不改计时、不写聊天或日记。两处发送入口及 `test-chat-session` 需联查。

电台章节的「留到下次」使用同一份接续记录。`services/radio/continuation.ts` 在取回及发送前从节目库复核稿件版本，仅恢复节目名和章号。补配音或改变进度不改稿件版本。同步提醒不能取得异步核对结果，跳过节目留言。传输队列中的接续和引用要复查，不得只在点击时读取一次。

表中测试名指对应 `.mjs` 文件。以 `test-` 开头的条目位于 `scripts/`，其余条目位于 `tmp-memcheck/`；正式统一入口见下一节。

| 要改的功能 | 主要位置 | 必须联查 | 重点回归 |
| --- | --- | --- | --- |
| 回应方式与接续 | `useChatControls.ts` 管单条、会话和草稿恢复，`services/chat/replyStyle.ts` 管自然语言规则，`continuation.ts` 持有留言及版本 | `useChatSession.ts` 和 `BubbleApp.vue` 各自持有输入和队列，共用出队复核与全局安静。检查引用、改口、重答、日记、记忆和电台材料隔离 | `test-chat-controls`、`test-chat-session`、`test-app-resume`、`probe-pomodoro` |
| 选图、单应用共享与视线 | `LookPanel.vue` 持有本轮预览、打码和确认，`services/look.ts` 处理画布与请求，`LookBridge.kt` 接收分享，`LookService.kt` 持有授权和临时帧 | 悬浮入口由 `FloatGreeting.kt` 和 `BubbleReplyMenu.vue` 触发。`BubbleApp.vue` 切换面板，`BubbleLook.vue` 持有临时会话和请求预算，`BubbleLookPreview.vue` 管理画布和跟随。`FloatBubbleActivity.kt` 临时隐藏气泡及模型，原生按窗口隔离授权。联查 `useStageInteraction.ts`、`ChatBridge.kt` 发送前复核、系统停止、隐私和锁屏。勿把图像写入聊天或长期记忆 | `test-usage-look`、`test-chat-session`、`test-app-resume`、`test-stage-interaction`、`LookFrameTest`。授权及撤销需实机 |
| 声音中断与悬浮专注进度 | `AudioRouteGuard.kt` 和 `useAudioRoute.ts` 接收音频焦点与耳机事件，`FloatFocusIndicator.kt` 从现有番茄钟取进度 | 主窗口与悬浮聊天、节目、朗读、BGM、安静模式、番茄恢复、锁屏、收边衣角 | `test-speech-feedback`、`probe-bgm-state`、`test-app-resume`、`FloatFocusClockTest`。来电和拔耳机需实机 |
| API 用量 | `UsageLedger.kt` 为原生共享账本，`services/usage.ts` 管单价与提醒，`UsageCenter.vue` 按时段或节目任务展示 | `ChatBridge.kt`、`FeedTransport.kt`、聊天、召回、整理、日记、语音、看这里和节目续作。仅自动任务受可选的暂停设置影响 | `test-usage-look`、`test-app-resume`、`UsageLedgerTest`，另核对 Android 持久化和服务回包 |
| 我的数据 | `DataCenter.vue` 管勾选和预检，`services/transfer/` 分管盘点、归档、合并规则与恢复进度，`TransferBridge.kt` 只经系统选择器读写 | 原模块持有聊天、记忆、日记、收藏、留言、专注与电台。旧版角色资料仅保留备份兼容，聊天和主动搭话不读取。预检后按实际快照复核，未完成时检查恢复副本和回退。读写忙状态由 App 接线 | `test-data-transfer`、`test-app-resume`、`ConditionalFileWriteTest`、记忆删除专项，另用合成资料做断电与空间不足验收 |
| 资源与服务地址 | `ResourceCenter.vue` 管目录入口，`ServiceEndpoint.kt` 与 `services/serviceEndpoint.ts` 统一聊天地址，语音地址单独校验，公共目录见 [服务说明](../services/public-catalog/README.md) | 引导、设置、密钥遮挡、模型和声音下载、暂存与回退、重新挂载和触摸命中 | `test-resource-center`、`test-app-settings`、`test-app-resume`、`ResourceFilesTest`、`UsageLedgerTest`。API 24 和 25 另验 |
| 首次聊天与语音引导 | `components/IntroDialog.vue` 持有临时连接表单，`useAppSettings.ts` 写入成功后更新共享配置；`App.vue` 持有步骤，语音步骤进入 `TtsSettingsPage.vue` 复用试听和音色克隆流程 | 首次预填 DeepSeek，`loadSettings` 保留已有服务和密钥的对应关系。检查设置重开、权限返回、两种语音提供商、普通聊天草稿和发送。沿用 `intro_seen_v1` | `e2e-intro`、`test-app-settings`、`test-chat-session`、`probe-clone-gate`；系统授权、实际试听与软键盘需手机验证 |
| 聊天「更多」与回复收藏 | `ChatPanel.vue` 发出专注、收藏和原文定位事件；`usePomodoro.ts` 准备本段目标；`services/chat/bookmarks.ts` 读写独立的公共收藏文件，`ChatBookmarksPanel.vue` 搜索和展示 | 主界面横竖屏、聊天草稿、两种回复流、历史裁剪、已有番茄会话；收藏不注入模型上下文，悬浮聊天写入的共享历史在主界面也可收藏 | `e2e-intro`、`test-chat-session`、`probe-pomodoro` |
| Android 接收纯文本分享 | `MainActivity.kt` 接收冷启动和在途 Intent，`SharedTextInbox.kt` 暂存待处理文本，只有主 WebView 注册 `NoriShare`；`SharedTextPreview.vue` 预览与确认 | 加入草稿保留已有输入，聊天发送仍归 `useChatSession.ts`。应用重建读取待处理队列 | `e2e-intro` 模拟接收连续分享；系统分享面板与冷、热启动需手机验证 |
| 文字聊天、图片、戳戳、停止、排队 | `components/ChatPanel.vue`、`composables/useChatSession.ts`、`services/chat/` | `useSpeechFeedback`、`useReplyReactions`、`useDiaryScheduler`、`useAppVisibility`、`services/memory/context.ts`、`services/nori-diary.ts`；悬浮聊天另查 `float/BubbleApp.vue` | `test-chat-session`、`test-app-resume`、`probe-chat-image-poke`、`run-chat-tests`、`run-marker-tests` |
| 记忆、总结、目标、导入导出 | `components/MemoryPanel.vue`、`composables/useMemoryPanel.ts`、`services/memory/` | `聊天上下文预算与安全裁剪、`services/chat/memoryWork.ts` 的提交后任务、前后台落盘及恢复、悬浮聊天的共享历史 | `run-tests`、`run-memory-lifecycle-tests`、`run-memory-recall-tests`、`run-memory-collapse-tests`、`e2e-mem-menu`、`e2e-mem-gate`；按变更补选记忆专项 |
| 「Nori 记得的你」 | `services/memory/profile.ts` 负责准入与适用范围，`index.ts` 共用记忆和来源排除，`useMemoryPanel.ts` 派生条目，`MemoryPanel.vue` 定位原记忆 | 共用设置 `memoryProfileInChat` 默认关闭。主界面和 Bubble 的文字聊天可使用称呼和沟通偏好，明确询问画像时可附已确认的个人偏好。背景、目标和共同经历在面板提供原记忆入口。`context.ts` 派发前按记录、来源和文本去重，`ChatBridge.kt` 复核开关及库快照 | `test-memory-v363`、`test-app-settings`、`test-chat-session`、`e2e-mem-menu` |
| 历史总结（立即整理、自动整理和重新整理） | `services/memory/core.ts` 构造总结和重试提示，`summary.ts` 校验摘要，`organizeBatches.ts` 按原消息身份、版本和时区记录批次及分项进度，`index.ts` 持有记忆进度，`services/chat/organizeHistory.ts` 接入两入口的整理和裁剪；`useMemoryPanel.ts` 接入手动请求与反馈 | 主界面和 Bubble 共用整理服务。失败三次的批次移到待重试，后续对话继续按原门槛整理；记忆库可重试最早的失败批次。摘要和长期记忆分别核对，重试只请求缺项。记忆确认落盘、日记素材缓冲成功后，聊天日志一次提交精确前缀和裁剪计数。清库代次隔离旧进度 | `test-memory-v363`、`run-memory-lifecycle-tests`、`e2e-mem-menu`、`test-app-resume` |
| 自动/手动日记 | `components/DiaryPanel.vue`、`composables/useDiary.ts`、`useDiaryScheduler.ts`、`services/nori-diary.ts`、`services/chat/diaryRequest.ts` | 两种聊天流的忙状态、带稳定 ID 的日记源缓冲、记忆删除排除、出队时读取快照并复核素材、原生连接前校验、保存前复核、后台中止和面板调度 | `test-diary`、`test-memory-deletion-identity`、`test-diary-scheduler`、`test-app-visibility`、`test-app-resume` |
| 长按查看回复使用的记忆 | `services/memory/context.ts` 确认发送项，`useChatSession.ts` 持有 `replyRecall.ts` 的会话回执，`ChatBookmarksPanel.vue` 中的 `ReplyRecall.vue` 复用 `MemoryEntry.vue` | 主界面文字和触摸回复共用。实际纠正仍走 `useMemoryPanel.ts` 和记忆服务。悬浮聊天共用发送逻辑，查看入口仅在主界面 | `test-memory-v363`、`test-chat-session`、`e2e-mem-menu` |
| 模型选择、下载、重挂 | `components/ModelPanels.vue`、`composables/useModelControls.ts`、`services/live2d/modelStore.ts` | 画布变换、注视状态、模型专属触摸区、动作/表情、WebGL 恢复、`float/FloatApp.vue` 的模型读取 | `probe-model-pick-persist`、`probe-model-download-gate`、`test-stage-interaction`、`test-canvas-transform` |
| 拖拽缩放、触摸命中、抚摸 | `useCanvasTransform.ts`、`useTouchEditor.ts`、`useStageInteraction.ts`、`components/TouchSettingsPage.vue` | 模型切换、布局版本、渲染分辨率、双指手势与触摸编辑的事件占用、背景触摸反馈、触摸回复忙状态 | `test-canvas-transform`、`test-stage-interaction`、`e2e-touch-settings`、`probe-chat-image-poke` |
| 背景、帧率、渲染分辨率 | `composables/useStageRendering.ts`、`services/background-controller.ts`、`services/live2d/` | 模型画布布局与命中坐标、前后台组合暂停、足光采样、悬浮窗独立分辨率设置 | `run-render-lifecycle-tests`、`test-stage-interaction`、`test-app-visibility`、`test-app-resume`；真实模型/性能另外实测 |
| TTS、音色、朗读提示、口型 | `components/TtsSettingsPage.vue`、`useVoiceSettings.ts`、`useSpeechFeedback.ts`、`services/tts/` | 千问 4 用 `qwen-audio-4-tts` 和对应系统或复刻音色，复刻与审核共用北京工作空间。检查两种聊天流的停止/完成、后台停止、音色防抖保存、预设和文件克隆防重入、口型按真实播放状态开关 | `test-speech-feedback`、`run-tts-tests`、`run-lipsync-tests`、`e2e-tts-hint`、`probe-clone-gate`、`test-app-resume` |
| BGM、音效、安静模式 | `composables/useAudioControls.ts`、`services/bgm.ts`、`services/sfx.ts`、`services/ambient.ts` | 番茄钟专注静音/恢复、启动时恢复顺序、前后台暂停、资源下载与实际文件状态 | `probe-bgm-state`、`probe-sfx-download`、`probe-pomodoro`、`test-app-visibility`、`test-app-resume` |
| 番茄钟及统计 | `usePomodoro.ts`、`components/PomodoroPanel.vue`、`PomodoroWidget.vue`、`PomodoroStatsPanel.vue`、`services/pomodoro.ts`、`services/pomo-stats.ts` | 原生 `PomodoroEngine.kt`、安静模式、提醒、通知入口、聊天专注提示、跨日刷新和进程重启恢复 | `test-pomodoro`、`probe-pomodoro`、`test-chat-session`；原生计时规则改动另跑对应 Android 测试 |
| 设置、默认值、保存与迁移 | `components/SettingsPage.vue`、`composables/useAppSettings.ts`、`services/chat/index.ts` 的 `Settings`/`DEFAULT_SETTINGS`/`loadSettings` | 所有消费者、番茄钟配置、两个悬浮入口；新增字段按下方全链路检查 | `test-app-settings`、`probe-thinking-default`、`probe-ui-font`、相关功能专项及重启恢复 |
| 悬浮权限、所有文件权限、前后台 | `useFloatControls.ts`、`useStorageAccess.ts`、`useAppVisibility.ts`、`services/renderPause.ts` | 原生生命周期/桥、渲染、聊天历史、日记、记忆落盘、BGM/TTS、番茄钟；不能只检查设置页开关 | `test-native-controls`、`test-app-visibility`、`test-app-resume`、`e2e-storage-probe`；系统权限与真实悬浮窗需手机验证 |
| 一键下载、官方人设和预设音色 | `useResourceDownloads.ts` 串行补齐缺失资源， `useModelControls.ts`、`ResourceCenter.vue`、`usePersonaSettings.ts`、`useVoiceSettings.ts` | `SettingsNavigation.vue` 提供入口。复用音频下载状态，保留已有人设，参考音频只缓存。单独复刻时才上传并审核音色 | `test-app-resume`、`test-resource-center`、`probe-model-download-gate`、`probe-persona-download-gate`、`probe-persona-import`、`probe-clone-gate` |
| 聊天布局、键盘、导航、外观 | `useChatLayout.ts`、`components/ChatPanel.vue`、`App.vue` 的主题/面板接线、`assets/style/app-shell.less`/`dialog-controls.less` | 横竖屏、键盘遮挡、菜单外点关闭、触摸穿透、记忆入口计数、外观切换与弹窗层级 | `probe-chat-image-poke`、`e2e-pixel-ui`、`e2e-mem-menu`、`e2e-mem-gate`、`e2e-intro`、`probe-about-page` |
| 在线人数 | `composables/usePresence.ts`、`services/presence.ts` | 设置持久化、前台心跳、卸载清理；未配置计数服务时不建立请求 | `run-presence-tests`、`test-app-visibility` |

### 外观状态与 UI 回退

- 2026-11-13 按用户要求撤销 `34e49127` 的圆角 UI 改造，恢复此前的柔和雾面/潮汐玻璃界面；记忆重构保留。旧圆角方案、实施和交接文档只供历史追溯，不能据此自动继续第二批。
- 外观状态由 `App.vue` 的 `uiSoft` 持有，`SettingsPage.vue` 发出切换事件；沿用 `localStorage.ui_style`，不是 `cfg` 的新增字段。`soft` 为柔和雾面、`tide` 为潮汐玻璃，旧 `pixel` 值兼容潮汐。预览卡组件 `ThemePicker.vue` 已移除。
- 主题变量在 `app-shell.less`，公共控件在 `dialog-controls.less`；主应用的 `global.less` 不由两个悬浮入口导入。共享外壳改动仍须联查其他面板。
- 音乐快捷播放器恢复在 App 的设置面板标题栏，状态/操作仍归 `useAudioControls`；不在设置页另建播放器状态。

## 正式验证入口

```powershell
Set-Location app/android/web-src
pnpm test:core
pnpm check:growth
pnpm test:fast
pnpm test:companion
pnpm build
pnpm test:ui
pnpm test:all
```

- `test:core` 是核心测试，不能把它的通过结果描述成完整功能回归。
- `test:fast` 是快速检查；`pnpm test` 的实际范围以当前 `package.json` 和运行输出为准，不默认表示运行了浏览器。
- `test:fast` 当前登记 45 套 Node 检查，涵盖核心门禁、电台目录与追帖、回应与接续、资源、用量与看这里、资料迁移、记忆 V3.6.3 专项、虚拟语料、拆分模块、源码增长提醒及其自测、运行器和暂存检查自测。运行器自测使用独立临时目录，检查失败判定、超时、锁、产物恢复与清理报告。
- `pnpm test:memory-stories` 从当前源码重放 40 组虚拟故事和开关裁剪各 150 轮的长对话。快速检查中的 `probe-recall-summary-quality` 使用 `--strict`，固定语料的任一缺口都会失败。范围和报告入口见 [虚拟语料记录](memory-v363-execution/virtual-corpus-20261223.md)。
- `test:ui` 当前串行运行 22 套正式页面回归，包含真实 Vue App 接线，但部分测试模拟原生桥、模型渲染和外部请求。
- `pnpm test:companion` 用于陪伴功能的定向回归。先运行 9 套 Node 检查，覆盖源码增长、运行器、回应与接续、资源、资料迁移、用量与看这里，以及电台来源、目录与阅读。通过后检查类型、构建生产版 Web，再串行运行聊天会话、首装引导与应用恢复三套页面测试。完整 Web 回归仍用 `pnpm test:all`。
- `test:all` 是快速检查、类型/生产构建和页面回归的统一入口；套件清单、筛选和环境要求以正式 runner 的帮助输出为准。
- `scripts/run-regression.mjs` 为需要共享页面夹具的套件管理 `app/android/.harness/server.mjs`。另有独立的 Vite/CDP 页面套件。聊天接线场景在 `scripts/testing/chat-coordination.mjs`，临时图片、设置入口和恢复中断场景在 `scripts/testing/companion-centers.mjs`。浏览器套件一律串行。
- 浏览器探针可复用 `scripts/testing/cdp-replies.mjs`。CDP 请求在成功或错误回包时释放对应计时器，退出时清理剩余计时器。保留未完成请求的超时时限与页面等待条件。
- Android 验收优先在已授权实机上验证关键场景，没有可用实机时再用隔离 Avo。以下两个 Avo 入口都须明确指定隔离的本地模拟器和对应 APK。`pnpm test:android` 用正式包首装，走系统界面和真实网络。`pnpm test:android:fast` 用 `pnpm build:smoke` 生成的测试包，通过 WebView 核对固定电台样本，仅此入口可用 `--reuse` 复用同一测试包。设备要求与命令见 [Avo 验收](Avo_验收.md)，九项覆盖范围见[开发记录](NoriDroid_九项开发与待验收_20261226.md)。
- 按 [AGENTS.md](../AGENTS.md#验证入口) 评估风险，默认运行表中相关专项。改共享服务、配置、App 接线或生命周期时，补测受影响的路径，按风险决定是否扩大到完整回归。新增行为要有能发现该行为出错的验证，不为搬文件重复编写同构测试。
- 汇报时分开说明已运行的范围、结果、未执行项和模拟条件。失败、超时、端口冲突或环境不满足不能记为通过。报告型评估探针也不能冒充门禁通过。
- 测试产生的 bundle、截图、日志不属于产品修改；保留运行前已有的用户改动，不能一概按 Git HEAD 覆盖还原。

筛选使用精确套件名或功能组；先列清单，再执行，避免把部分验证当成全量：

```powershell
pnpm test:ui --list
pnpm test:all "--group=chat,audio" --list
pnpm test:ui --suite=test-app-resume
```

PowerShell 中含逗号的参数需整体加引号，例如 `"--suite=a,b"`、`"--group=a,b"`，避免逗号被解释为数组分隔。

`--suite=a,b` 与 `--group=a,b` 同时指定时取交集；同一个参数内的多个组取并集。带筛选的运行只代表列出的范围，筛选后没有浏览器套件时不执行构建。页面运行默认先检查类型并构建当前源码；`--no-build` 明确复用现有产物并跳过新鲜度检查，交付时应说明该跳过项。日志和 JSON 汇总保存在被忽略的 `tmp-memcheck/_regression-*.log/.txt`。

## 源码增长提醒

`pnpm check:growth` 使用 `scripts/check-source-growth.mjs`，扫描 `src/` 下的 Vue、TS/TSX、JS/JSX/MJS、CSS/LESS/SCSS/SASS。它读取固定的 `scripts/testing/source-growth-baseline.json`，包含本轮 106 个源码文件的行数；未跟踪的新文件也会被检查，不跟随符号链接，不修改源码或基线。

| 情况 | 提醒条件 |
| --- | --- |
| App.vue | 相对基线 1123 行累计增长达到 80 行，即达到 1203 行 |
| 其他既有源码文件 | 累计增长达到原行数的 25%，向上取整；最低 80 行，最高 200 行 |
| 基线中没有的新源码文件 | 超过 400 行；在完成评审并更新基线前，后续检查持续提醒 |
| 基线中的文件已删除 | 正常允许，不阻止重构 |

物理行数包含空行和注释，统一处理 LF/CRLF 与末尾换行。既有大文件不会仅因原有长度触发提醒；检查不能识别职责混杂、状态复制或同等行数的复杂改动，这些仍按 AGENTS.md 和功能地图评审。

提醒输出为 `WARN`，在快速回归终端和 JSON 报告中可见；提醒本身不导致测试失败。源码读取失败、基线缺失/格式错误或错误调用会返回非零。快速回归通过且带提醒时，交付仍需说明提醒涉及文件的职责、状态归属、关联功能，以及保留或拆分的理由。

检查不会自动更新基线。合理新增接线或同一职责的扩展可以保留；发现第二项独立职责时按业务边界调整。不要为了消除提醒机械拆文件、压缩排版或整体提高基线。评审后确需更新时，仅调整已核对条目并记录依据；文件重命名会按新文件检查，应同时核对职责和旧条目。

## 必须保持的不变量

### 聊天、日记和共享历史

1. 文字流与触摸流共用传输/排队约束。新增“忙碌”状态时，检查停止按钮、队列、触摸防重入、主动搭话和自动日记是否仍一致。
2. 只有 `chatStreaming` 和 `touchStreaming` 都为 false 时，回前台才可用 `loadChat()` 整体替换 `messages`。进行中的回调持有当前回复对象；换掉数组会让后续内容写到旧对象上。
3. 自动日记只在可见、原生未暂停、两种流都空闲且配置可用时发起。任一聊天流开始要中止自动日记；后台和卸载也要停止。`nori-diary.ts` 的素材缓冲与聊天日志按消息 ID 和修订版本合并，同版本流式回复保留完整正文。裁剪日志提交失败后重试联查 `test-memory-v363` 和 `test-diary`。
4. 共享历史由主页面与悬浮聊天共同使用。不能为主页面修复简单覆盖悬浮窗刚写入的数据，也不能将单窗口缓存当作全局最新历史。
5. 后台要刷新聊天防抖写入并触发记忆落盘；不能把记忆落盘等待挪到立即停止 TTS/BGM 之前，导致音频停止被存储阻塞。
6. `services/memory/evidence.ts` 核对用户原文并记录消息 ID、版本指纹和分句范围。分段整理按实际发送的段落核对，偏移仍指向完整原消息。旧原文缺 ID 时仍可用于文本核对，保持来源身份未知。`decisions.ts` 核对提供给模型的候选版本，`NONE/UPDATE` 通过 `factIds` 关联输入事实；改写仅继承正文实际采用的事实来源。权威状态和写入时序由 `memory/index.ts` 持有。联查逐句提取、历史整理和跨窗口版本合并。
7. 聊天日志的提交确认、消息 ID、原时区和按 ID 裁剪归 `services/chat/history.ts`；主界面与 Bubble 先确认消息和已启用用途的记忆任务落盘，再清草稿、排队或召回。`services/chat/memoryWork.ts` 通过共享聊天日志认领并恢复任务，来源编辑或清库后复核原话版本与记忆代次。记忆业务状态由 `services/memory/index.ts` 持有，`storage.ts` 适配原生双副本发布；Android `MemoryStoreCoordinator.kt` 在共享文件锁内选择有效版本、校验版本并发布到公共文件，不接受 WebView 通用写接口绕过。各 WebView 缓存是待提交视图。日常够用版边界与验证见 [范围记录](memory-v363-execution/practical-scope.md) 和 [实施报告](memory-v363-execution/practical-report.md)。
8. `services/memory/usage.ts` 处理 AI 消息副本的删除排除，状态由 `memory/index.ts` 读取与持有。`evidence.ts` 持有来源指纹、独立事实范围与核对规则。主界面/Bubble 在聊天实际出队和构造智能召回输入时，可按已核对的原文范围保留同句独立事实。旧数据、来源不符、范围不明和带 parts 的受影响消息整条省略。日记和总结沿用整条排除，日记出队、返回和保存新稿时重新检查。原聊天、日记素材和已保存日记保持原样。联查 `test-memory-deletion-identity` 和 `test-chat-session`。
9. 删除操作账本按记忆 ID 合并；同文新授权只豁免新身份，不能清掉旧墓碑或回收项。清库保存历史删除/摘要排除和本次新增墓碑清单，备份恢复只撤销本次清库墓碑，仍受更早单独删除约束。v1 备份继续经过分块迁移；专项为 `test-memory-deletion-identity`，联查核心/生命周期/召回、主界面/Bubble 与日记。
10. 聊天桥按请求 ID 上报接受。`services/memory/context.ts` 对最终入预算的记忆记录远端曝光，仅在有效回复完成后交给 `memory/index.ts` 强化。`recallReceipts.ts` 负责持久完成回执的有界去重与合并。冷却由 `memory/index.ts` 持有，本地主动搭话由页面确认气泡已呈现时提交。远端由 `useGoalCareDisplay.ts` 核对本次回复已揭示且可见的完整原句。隐藏、原生暂停或取消会丢弃尚待确认的回执，取消前已确认的展示仍可写冷却。联查 `test-memory-v363`、`run-memory-lifecycle-tests`、`test-chat-session` 和 Android 悬浮聊天生命周期。
11. `services/memory/factText.ts` 负责引号范围与作品偏好值。逐句提取、历史整理、候选判重、画像和删除护栏共用作品名判据，保留引号里的标点和原文偏移。联查 `test-memory-v363`、`test-memory-deletion-identity` 及核心回归。
12. `services/memory/goals.ts` 核对目标收尾分句，`memory/index.ts` 持有目标记录和结束状态并复核版本。主界面和 Bubble 在逐句提取关闭时仍可通过已启用的 AI 记忆配置判定收尾，恢复时按当前设置决定是否请求。记忆管理与导出共用完成、放弃和作废的状态文字。联查 `test-memory-v363`、`test-chat-session` 和 `e2e-mem-menu`。
    到期目标附问还检查当前发言和目标的敏感内容。主界面主动搭话检查最近一条非触摸用户消息，冷却仍按实际展示回执提交。
    `services/memory/events.ts` 判断短期表达、时限和共同经历。`temporaryContext.ts` 按来源时间、时区与分句位置判断改口。同一活动的无日期改口沿用最近仍有效的明确期限，找不到时按当天处理。`summary.ts` 记录短期来源与摘要句的关联。主界面和 Bubble 在本地用聊天窗口判断期限，指代线索仍限最近六条。`context.ts` 出队时复核共享日志和消息版本，`memory/index.ts` 的 `prepareChatMemory` 用同一份库数据筛选历史、召回、摘要和话题。日记保留历史视角。联查 `test-memory-v363`、`test-memory-stories`、`test-chat-session` 和 `probe-chat-image-poke`。
    `services/chat/quiet.ts` 区分恢复聊天、通用提醒、单个目标及全部提醒。`chat/history.ts` 裁剪时在日志占位消息分别保留安静期限、通用提醒期限和目标指纹及其期限，并将共同经历的原话校验值随裁剪一起发布。`memory/evidence.ts` 核对版本、时区与分句，`profile.ts` 区分在场原文与已归档片段。联查聊天页面、记忆菜单、删除和重启回归。Web 目录下用 `node scripts/test-memory-holdout.mjs --strict` 复跑原 200 组，追加 `--unseen` 切换到另 48 组固定虚拟对话。首测与复测见[续跑入口](memory-v363-execution/remaining-work.md)。
    `services/memory/query.ts` 判断偏好问题与媒体限定，`core.ts` 的正文和别名检索共用判据。联查严格召回探针、`test-memory-v363`、`test-memory-deletion-identity`。对比新旧语料时同时报告原始召回和误注入，见 [五项修复复测](memory-v363-execution/context-review-20261224.md)。
13. 后台提取与目标判断共用 `chat/memoryWork.ts`。认领和出队时核对聊天日志中的待办、租约与原话版本。`memory/index.ts` 在同一份库视图上检查删除和清库代次。当前来源必须整条可用，最近六条上下文允许保留可核对的独立事实。判重、目标清单与整理提示中的辅助记忆也要复核。自动整理和面板手动整理按发起时的提取开关值与出队时的值比较，不能保存对可变 cfg 的引用充当旧值。使用支持快照校验的原生桥时，传递记忆版本供发送前复核。联查 `test-memory-v363`、`test-memory-deletion-identity`、`test-chat-session` 和 `e2e-mem-menu`。

### 可见性、音频和番茄钟

1. 原生暂停与 `document.hidden` 是两个独立暂停原因。网页变为可见不应解除原生暂停，原生 resume 也不应覆盖隐藏页面。
2. `focus` 当前只刷新存储；不要不经联动验证就把它改成完整 resume。`refreshStorage` 中的日记/番茄钟刷新按 `document.hidden` 判断，保持与组合暂停状态的区别。
3. 启动恢复音频时，先执行 `mountPomodoro()` → `applyQuiet()`，再 `restoreBgm()`，避免上次专注状态恢复时短暂出声。
4. 前台 BGM 恢复还要遵守 `bgmHeld()`，其中包括安静模式与专注静音。不能仅按 `cfg.bgmEnabled` 强制播放。
5. 原生生命周期管理悬浮窗启动；Web 页面卸载不再重复拉起悬浮窗。权限申请“已发起”不等于“已授予”，返回后必须查询真实状态再同步开关与原生标记。

### 模型、坐标和资源清理

1. 切模型保持下载/加载防重入，失败路径在 `finally` 释放守卫；新画布挂载后再恢复变换、布局、动作/表情和模型触摸区。
2. 画布变换、命中测试、触摸编辑和背景反馈使用同一套坐标关系。修改 scale、offset、DPR 或渲染分辨率时，把命中与显示一起验证。
3. 全局事件使用同一具名处理函数注册和移除；watch、timer、原生回调、音频、WebGL 资源都有明确所有者与清理路径。
4. 卸载主顺序仍由 App 编排：移除监听/清 timer → 刷新聊天写入 → 销毁背景 → 等待记忆写入 → 停止语音/聊天流/BGM/ambient → 清功能资源 → 销毁 Live2D。不要随手并行化带依赖的清理。

### 模块初始化与接口

1. App 的模块构造顺序中存在“先构造模块、后声明依赖”。`settings: () => cfg`、DPR、番茄钟、触摸编辑器等 getter 是延迟读取约定，不能移到模块构造阶段立即执行；类型检查不一定能发现这种时序错误。
2. `bindFootlightSampling` → `bindQueueWatcher` → `bindDiaryWatcher` → 日记 hooks → `bindReplyWatcher` → 两个音色 watch → 主 hooks 的注册位置有行为含义。调整前先确认读取依赖、立即执行选项和清理顺序。
3. 模块只暴露必要状态与操作，依赖优先使用明确的 Options、`Pick` 和只读引用；确需写共享字段时明确列出写入范围。不要把整个 App 或一个万能回调集合传给子模块。
4. 以“只有一个权威状态”为目标，不新增与 `cfg`、`messages`、模型 ID、原生计时器各自竞争的镜像状态。单独建模块不能替代状态所有权设计。

当前已收窄的接口包括：模型控制只接收 `live2dModel`；舞台渲染只接收分辨率、帧率和背景相关的五个配置字段，三个输入 Ref 只读；舞台交互只读抚摸、注视与分辨率的八个配置字段。新增依赖应显式扩展契约，避免重新传入全量可写配置。

## 新增或修改设置的全链路

1. 明确字段含义、类型、默认值和缺省迁移；先检查 `services/chat/index.ts` 的 `Settings`、`DEFAULT_SETTINGS`、`loadSettings`。
2. 检查 `useAppSettings.ts` 的 `createSettingsState`、`hydrateSettings`、`persistSettings`。保存使用逐字段清单，单改界面会出现“当场生效，重启丢失”。
3. 检查 UI 写入路径、立即生效操作、保存触发与失败反馈。音色当前通过 watch 防抖保存；不能简单改为只依赖 `change`/失焦。
4. 检查所有消费者，特别是 `FloatApp.vue`、`BubbleApp.vue` 与原生桥读取；使用同一字段不意味着这些入口共享同一个 Vue 实例。
5. 覆盖缺字段旧设置、合法/非法值、保存后重启读取。影响渲染、音频、番茄钟或权限时，还要验证对应的实际生效和恢复路径。

## 交付与验证边界

- 本地提交检查、CI 和打包流程见 [自动检查与打包校验](MAINTENANCE_CHECKS.md)。首次克隆需显式安装本地 Git hook，普通依赖安装不修改 Git 配置。

- 运行时修改需要先 `pnpm build` 更新 Web 产物，再进行 Android 打包；不要假定 Gradle 自动构建最新 Web。核对应用版本、APK 签名和包内 Web 内容后再交付。
- 浏览器与模拟桥能验证调用、状态和页面接线，不能证明 Android 授权页、真实悬浮窗、音频焦点、WebGL 性能及系统杀进程恢复已经正常。改动这些边界时保留对应手机验收。
- 已知原有基线：参数白名单检查为 16/18。两种流式回复现在通过响应式消息更新历史，`test-app-resume` 在结束回复前核对前台恢复后的实际气泡文本。`useReplyReveal` 只控制可见字数，主聊天与悬浮聊天的 TTS、停止、存储仍使用已收到的全文。
