# 从源码构建 NoriDroid

Android 应用使用 Kotlin 与 Vue 3 WebView。应用源目录为 `app/android/web-src/src/`。根目录的旧 `App.vue` 不参与构建。功能维护与测试入口见 [维护地图](docs/AppVue_维护地图.md)。

## 1. 准备 SDK 和依赖

安装 Node.js 22 或更高版本、pnpm 9.15.9、JDK 17 和 Android SDK，按 `app/android/app/build.gradle` 安装对应平台及 Build Tools。让 Gradle 与 APK 脚本可找到同一套 SDK。非 Windows 平台的 APK 命令需要 PowerShell 7 的 `pwsh`，Windows 使用系统 PowerShell。签名材料和本地配置保存在版本库以外，不要写入日志、文档或提交记录。

1. 访问 [Live2D Cubism SDK for Web](https://www.live2d.com/sdk/download/web/)，阅读并接受适用的 [许可协议](https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html)。
2. 将 SDK 中的 `Core/live2dcubismcore.min.js` 放入 `app/android/web-src/public/`，保持原文件不变。仓库忽略此文件，Web 构建时会复制到应用资源中。相关许可见 [THIRD-PARTY.md](THIRD-PARTY.md)。
3. 初次克隆后在 Web 目录安装依赖和提交检查。已有自定义 hook 时按安装提示整合。

```sh
cd app/android/web-src
pnpm install --frozen-lockfile
pnpm hooks:install
```

## 2. 验证与打包

以下命令在 Web 目录运行。快速回归包含源码增长检查。完整回归还会运行类型检查、生产构建与浏览器回归，需安装 Edge，必要时指定 `EDGE_BIN`。浏览器套件由正式运行器串行启动。

```sh
pnpm test:fast
pnpm test:all
pnpm build:apk
pnpm verify:apk -ApkPath "/absolute/path/NoriDroid.apk"
```

`pnpm build:apk` 先构建 Web，再用 Gradle 离线打包 Android 并核验确定的 APK。首次准备 Gradle 依赖需要可用的缓存或使用 `pnpm build:apk --online`。单独运行 Gradle 不会更新 Web 资源。不要手改 `app/android/app/src/main/assets/web/`。已有包的校验覆盖 Web 文件集合、内容、应用 ID、版本和固定签名证书。使用自有证书生成的包不能通过原发行签名校验。保留仓库的签名策略。

正式浏览器套件使用模拟原生桥和渲染环境。独立虚拟设备检查见 [Avo 验收](docs/Avo_验收.md)。系统权限、悬浮窗、音频焦点、息屏恢复和 Live2D 性能还需真机验收。

## 3. 首次使用

- 跟随引导检查存储权限，输入文字服务 HTTPS 地址及密钥。可以加载模型或手填 ID。「测试回复」单独发送固定问候，可能计费。保存后可进入语音配置，也可直接聊天。文字与语音密钥默认遮挡，临时查看后会自动隐藏。旧 HTTP 地址仍可在表单中编辑。
- 聊天、记忆、日记、普通设置及自定义人设使用 `Download/NoriDroid/`。重装后能否读取与系统和权限有关。密钥保存在 Android Keystore 保护的私有存储。番茄钟的权威账本在应用私有目录。
- 人设可在「设置 → 人设与语音」导入获准使用的 Markdown 或文本文件，保存为 `persona.md`。Live2D 模型、音效和背景音乐需另行取得。参考声音只使用本人或已获许可的音频。新资源页可以查看本机状态。
- 电台「逛逛」读取公开资讯与讨论。关键词默认只筛选本机内容，点「联网搜播客」会提交给 Apple。短评和制作节目会向所选模型发送选材，配音会向语音服务发送稿件。节目进度、音频、稿件和选题缓存保存在应用 WebView 内。卸载、清除应用数据或迁移前，在「我的数据」核对备份范围。只复制公共目录会遗漏应用私有资料。

## 4. 可选的在线人数

当前实现使用 [CloudBase PostgreSQL 和 Data API](services/presence-cloudbase/README.md)。客户端约每 10 分钟发送一次匿名心跳，服务端按最近 15 分钟去重安装数统计在线人数。每分钟最多计入 20 个新安装。设置可关闭在线人数。自建版本将 `src/services/presence.ts` 的 `PRESENCE_URL` 和 `PRESENCE_KEY` 留空即可禁用。

自建时在全新环境先执行 `services/presence-cloudbase/schema-nocomment.sql`。需要按现行口径初始化时再应用 `schema-cap20-reset.sql`。**后者会清空统计表，请勿在需保留数据的环境中直接执行。** 客户端仅可使用可公开发布的访问标识，服务端管理凭据不得打包。更换站点时，同步核对 `WebAssets.kt` 与 `ChatBridge.kt` 的主机限制，并重新构建。旧的 [Supabase](services/presence-supabase/README.md) 和 Cloudflare Worker 实现保留作备用，部署前分别确认所在网络可用性及配额。

## 5. 可选的资源和公共资讯

[公共目录部署说明](services/public-catalog/README.md) 包括许可、格式、清单生成、HTTPS 主备站与只读资讯接口。仓库默认的 `app/android/app/src/main/assets/resources/registry.json` 不包含更新站。原有模型和声音下载入口可独立使用。目录不会收集聊天或模型密钥，也不依赖在线人数服务。
