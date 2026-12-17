# Echos.

**把唱片架当作一种界面。**  
一个可以拿起来、翻开、旋转的私人聆听档案 —— 盒式 CD、三维唱机、唱片架与封面墙，以及从网易云音乐检索来的专辑与真实音源。

中文 · [English](./README.en.md) · [在线体验](https://plantegg233.github.io/echos/) · [开发文档](./docs/DEVELOPMENT.md) · [GitHub](https://github.com/Plantegg233/echos)

![Echos 唱片架](docs/images/shelf.jpg)

> 截图展示了加入更多专辑后的界面；默认示例库包含 3 张专辑：陶喆《I'm OK》、Michael Jackson《Bad》、Justin Bieber《SWAG II》。你可以在线搜索并添加更多。

## 在线体验

**<https://plantegg233.github.io/echos/>**

打开浏览器即可逛唱片架、搜索网易云专辑并播放真实音频，无需安装 Node 或本地服务。根地址 <https://plantegg233.github.io/> 会自动跳转到这里。

> 在线版由公共 CORS 中继与公共音源解析服务支撑，搜索可能需要十几秒，音源可用性也取决于第三方服务。右上角 `Sign in` 已支持网易云扫码登录：登录由 Netlify 上的无状态后端完成，会话以加密令牌保存在当前浏览器，不需要运行本地服务。需要更稳定的检索与完全本机的会话时，仍推荐使用本地服务。
>
> v12–v13 起，顶栏的星标会打开「作者推荐」，作者本人的网易云账号（用户 ID `1339611742`）可在「往期推荐」的齿轮中管理推荐内容。同一张专辑可以多次推荐，推荐时间精确到秒并按北京时间发布；推荐数据保存在 Netlify Blobs，不依赖额外数据库。

## 这是什么

Echos 不是一张普通的音乐播放器列表。它把「挑一张唱片、打开盒子、取出 CD、放进唱机」做成了真正可操作的三维场景：

- **唱片架（Shelf）**：Front / Sides / Halo 三种陈列，滚轮缩放、拖拽平移、悬停浮出专辑卡。
- **封面墙（Wall）**：保持封面原始比例的瀑布流；点击封面后，它会一边飞向屏幕中央，一边「变成」正视图的 CD 盒。
- **检视（Inspect）**：拖拽可以 360° 转动 CD 盒、CD 盒盖绕中缝翻开；转过多圈松手后角度保持原样，不会出现可见回弹；CD 盒内页的取色文字固定使用封面色板，不随日 / 夜主题变化；滚轮缩放；CD 机与 CD 都能像实物一样被拖动、对齐。
- **播放（Playing）**：CD 从托盘真实飞到唱机、落盘、再开始播放；播放中也能开合盒盖。曲目列表、进度条、上一首 / 下一首、音量控制、完整专辑介绍阅读器都在右侧；从推荐流程进入时，右侧改为所选那一次推荐的推荐理由与「完整理由」。播放器会缓存最近 5 首的音频对象，回到上一首通常不需要重新加载；登录后的官方音源只作为公共解析源失败时的备用，不阻塞普通播放。推荐播放时 `Put away all` 左侧会多出 `Add to library` / `In library` 按钮，普通播放时不显示。
- **声音**：每次拖动、落盘、开盖、按键都有细腻的拟真音效（自动切歌不出声）。
- **日 / 夜**：暖纸白与近黑铜橙两套气质，切换有过渡并会记忆。
- **在线 / 离线**：默认 3 张专辑可完全离线浏览；联网后可搜索网易云专辑、添加到自己的唱片架并播放真实音频；在线版也支持网易云扫码登录。
- **作者推荐（v12–v13）**：顶栏星标展示作者最近推荐的专辑；支持同一张专辑多次推荐与精确到秒的推荐时间；可以检视、播放、查看每次推荐的推荐理由与往期推荐，并拥有专属的 `[ECH-XXX]` 编号。

| 打开盒子 | 播放中 |
| --- | --- |
| ![检视 CD 盒](docs/images/inspect.jpg) | ![播放界面](docs/images/playing.jpg) |

| 封面墙 | 夜间模式 |
| --- | --- |
| ![Wall 封面墙](docs/images/wall.jpg) | ![夜间模式](docs/images/night.jpg) |

## 四种打开方式

### 1. 在线版（推荐分享给别人）

直接打开 **<https://plantegg233.github.io/echos/>**。站点发布的是下面单文件版的静态页面：界面、字体子集、3 张封面、在线网络层和托管登录配置都在同一个 HTML 里，不需要 Node，也不需要同目录的其他文件。右上角 `Sign in` 可扫码登录网易云（登录后端：`https://echos-netease-api.netlify.app/api`）；作者推荐与往期推荐由同一个后端和 Netlify Blobs 托管。

### 2. 单文件版（离线 / 自行托管）

下载 [`Echos-standalone.html`](./Echos-standalone.html)，双击打开即可。所有界面、字体子集、3 张封面和在线网络层都在一个文件里，**不需要 Node，也不需要同目录的其他文件**。

- 无论通过 `file://`、聊天 / 网盘的 HTTP 预览，还是静态网站托管打开，它都会先探测本机服务（`127.0.0.1:4173`）；探测不到就自动切到在线模式。
- 联网时可以直接搜索 / 添加网易云专辑并播放真实音频；离线时仍可浏览、检视和拖放 CD。
- 在线模式支持网易云扫码登录：单文件会通过 `meta[name="echos-online-api"]` 找到托管后端 `https://echos-netease-api.netlify.app/api`；后端只返回加密会话令牌，浏览器把它存进 `localStorage["echos.v2.netease.auth"]`，明文 Cookie 不落在页面里。登录后的官方音源只作为公共解析源失败后的备用，普通播放优先使用公共源以保持加载速度。VIP / 无损是否可用取决于账号与上游返回；搜索仍依赖公共中继，需要更稳定检索与完全本机会话时请用本地服务。

### 3. 本地服务（完整功能）

需要 [Node.js 20+](https://nodejs.org/)。在项目目录中：

```bash
git clone https://github.com/Plantegg233/echos.git
cd echos
# Windows 可以双击 start.bat
node server.mjs
```

然后打开 <http://127.0.0.1:4173>。服务端零依赖，默认只监听本机 `127.0.0.1`；可用 `PORT` 环境变量切换端口：

```bash
PORT=4180 node server.mjs
```

本地服务提供更稳定的搜索 / 专辑详情、本地封面代理与缓存、网易云扫码登录（右上角账号按钮）和会员完整音源。登录状态只保存在本机 `.cache/netease/session.json`，不会上传到任何第三方。

### 4. 直接打开源码版

也可以直接打开 `index.html`：无需 Node 即可看到唱片架、开盒检视与 3 张示例专辑；联网且没有本机服务时，搜索、播放与网易云扫码登录会自动切到在线模式（登录走托管后端）。但更稳定的检索、会员音源与完全本机的会话仍推荐使用本地服务。

## 快速上手

| 操作 | 效果 |
| --- | --- |
| 点击唱片盒 / 封面墙瓷砖 | 飞到屏幕中央进入检视 |
| 点击顶栏星标 | 打开作者最近一次已发布的推荐；没有已发布推荐时显示「这里空空如也...」 |
| 拖动检视中的盒子 | 360° 转动（`Shift` + 拖动绕 Z 轴小角度旋转）；播放中也可用，转过多圈松手不会回弹 |
| 点击盒盖 / `Open case` | 翻开 / 合上盒盖（播放中也可以，盒盖绕中缝旋转） |
| 拖动托盘里的 CD | CD 保持 3D 旋转并升到鼠标；靠近盒子 / 唱机时自动转到平行角度；落在唱机上开始播放，落在合上的盒上会自动开盖 → 放入 → 合盖 |
| 拖动唱机上的 CD 回盒 | 连续滑回托盘；也可以直接拖出到别处 |
| 拖动唱机机身 / 点击盘面 | 旋转唱机 / 播放或暂停 |
| `Space` | 盒盖打开时：送入唱机并播放；播放中：播放 / 暂停 |
| `N` / `P` | 下一首 / 上一首（CD 在唱机上时） |
| `M` / `T` | 静音 / 切换日间夜间 |
| `L`（唱片架） | 切换陈列：Front → Sides → Halo |
| `Put away all` | 自动完成「开盖（如关闭）→ CD 回盒 → 合盖 → 归位」 |
| `Esc` / `Back` | 关闭弹窗、合盖或把盒子送回进入检视前的视图 |
| `/` 或 `Ctrl/⌘ + K` | 打开网易云搜索 |
| `←` / `→` | 在进度条聚焦时跳转进度 |

更多键盘与无障碍支持（焦点环、弹层焦点陷阱、读屏播报）见[开发文档](./docs/DEVELOPMENT.md)。

## 作者推荐（v12–v13）

顶栏搜索与日 / 夜按钮之间新增了一个星标。点击它会打开作者最近一次已发布的推荐：

- 没有推荐时显示「这里空空如也...」，底部只保留 `Home`。
- 有推荐时显示「收到了新的专辑推荐！」，底部为 `Open case` / `Home` / `Add to library`；检视中的盒子和 CD 可以照常拖动、开盖和播放。
- 推荐专辑的 `[ECH-XXX]` 编号可以自定义。
- 打开推荐专辑的完整阅读器时，右上角是放大的「茄 在 YY.MM.DD ...推荐了这张专辑！」印章，日期只到日；同一张专辑被多次推荐时，印章按最新在前叠放，第 2 次为「又」、第 3 次为「双」、第 4 次为「叒」、第 5 次为「叕」、第 6 次为「叕又」，更多次显示「第 N 次」。理由区合并为一个方框，最新在前，每条显示「第 N 次推荐」、精确到秒的 `YYYY-MM-DD HH:MM:SS` 与理由；不再有「推荐理由 / WHY THIS RECORD」标签与横线。即使不是从推荐流程进入，内页也会显示这张专辑的推荐时间与理由（公开记录）。
- 播放时右侧面板按来源显示：从星标、当前推荐或往期推荐进入推荐播放时，显示所选那一次推荐的推荐理由，阅读器入口为「完整理由」；普通唱片架 / 封面墙 / 唱片库播放时显示专辑简介，入口为「完整介绍」。
- 推荐播放界面：`Put away all` 左侧显示 `Add to library` / `In library`（已在库时禁用），普通播放时隐藏。推荐播放时左侧会出现可隐藏的「往期推荐」竖栏，按推荐时间从新到旧排列 1:1 封面；同一张专辑的多次推荐各占一项，当前那次以低不透明度显示。开启该侧栏后，在切换推荐期间会保持展开；点击其它封面会切换到对应的那一次推荐。
- 推荐专辑可以通过 `Add to library` 加入自己的唱片架，之后按普通专辑处理。
- 推荐时间精确到秒（北京时间）：同一张专辑可以多次推荐；发布门槛按北京时间的日期 + 时间判断，到达推荐时间后才出现在星标、往期推荐和公开 API 中；旧版只有日期的记录按 `00:00:00` 处理；未发布的条目只会在管理员面板显示为灰色「未推送」。每张专辑的推荐序号统计该专辑的全部记录（含未发布），公开列表按推荐时间从新到旧排序。

管理入口只对网易云登录用户 ID `1339611742` 可见：在「往期推荐」标题右侧悬停会出现齿轮，点击进入管理面板。面板第一位是加号，用于选择专辑、填写推荐理由、推荐日期 + 推荐时间（精确到秒）、备注和自定义 `[ECH-XXX]` 编号；已有推荐按时间从新到旧排列，悬停可看到完整的推荐日期与时间，并可修改或删除。公开页面上的入口和调用都由服务端再次校验管理员身份。

推荐数据只有一个站点级 Netlify Blobs store（`site:echos-recommendations`），本地模式写入 `.cache/recommendations.json`，不增加数据库、服务器或新的托管账号。网易云登录和推荐 API 共用同一个 Netlify Function；详情与接口约定见[开发文档](./docs/DEVELOPMENT.md)。

## 关于音乐与版权

- 项目**不包含任何音频文件**；v9 起也移除了所有内置试听音频。
- 默认专辑的元数据与封面来自网易云音乐公开数据，版权归原权利人所有。
- 播放地址优先来自第三方公共解析源（GD Studio / Meting），登录后的网易云官方接口只在公共源失败时作为备用；并不保证长期可用，在线模式依赖公共 CORS 中继，可能限流或失效。
- 在线登录由无状态后端完成：明文 Cookie 被加密成令牌并由当前浏览器保存，后端不落盘、不保存账号数据库；不要把浏览器令牌、`.cache/netease/session.json` 或 `ECHOS_SESSION_SECRET` 分享、提交或公开分发。
- 本项目仅用于个人聆听、学习与界面实验，请勿将解析地址、账号会话或本应用用于商业分发；请遵守网易云音乐的用户协议与版权规则。

## 技术栈

- 原生 HTML / CSS / JavaScript，无前端框架、无构建步骤、无运行时依赖。
- 3D 全部由 CSS `transform-style: preserve-3d`、透视与手写姿态数学完成；飞行 / 变形使用 FLIP 与 Web Animations API。
- 服务端为单文件 Node.js `server.mjs`（零依赖，使用内置 `http` / `https` / `fs`），负责静态托管、网易云 API 代理、二维码登录会话、音频地址解析与缓存。
- 在线登录后端为 `serverless/netease-api.mjs`（Web Fetch handler，零依赖），通过 `netlify/functions/api.mjs` 部署到 Netlify Functions；无状态、AES-GCM 封装会话，浏览器只保存不透明令牌。
- 作者推荐与往期推荐由 `serverless/recommendations.mjs` 管理，线上写入 Netlify Blobs 的站点级 store（`site:echos-recommendations`）；本地模式使用 JSON 文件，均不引入额外数据库。管理员身份由网易云登录会话中的 `userId` 在服务端校验。
- 单文件由 `node tools/build-standalone.mjs` 生成：把脚本、样式、封面、字体子集、在线网络层与托管登录配置内联为一个 HTML。

## 仓库结构

```text
.
├─ Echos-standalone.html     # 单文件版（分享 / 直接打开）
├─ index.html                # 源码版入口
├─ app.js / core.js / extras.js / sound.js / palette.js
├─ styles.css / extras.css
├─ server.mjs                # 本地服务（Node 20+，零依赖）
├─ serverless/               # 无状态后端（netease-api.mjs / recommendations.mjs / vendor）
├─ netlify.toml              # Netlify Functions 与静态落地页配置
├─ netlify/
│  ├─ functions/api.mjs      # Netlify Functions 入口
│  └─ site/index.html        # 后端落地页
├─ start.bat                 # Windows 一键启动
├─ assets/                   # 封面、字体、纹理
├─ data/                     # 默认专辑（3 张）
├─ docs/
│  ├─ DEVELOPMENT.md         # 详细开发文档与更新日志
│  └─ images/                # README 截图
└─ tools/                    # 单文件构建、字体子集、测试脚本
```

## 开发

- 修改源文件后重新生成单文件：`node tools/build-standalone.mjs`
- 构建会校验无外链资源、内嵌数量与脚本闭合，并把 `<meta name="echos-standalone">` 写入单文件。
- 在线版 <https://plantegg233.github.io/echos/> 由 `gh-pages` 分支发布（`Echos-standalone.html` 作为 `index.html`）；重新构建单文件后需要同步更新该分支。
- 在线登录与推荐后端源码在 `serverless/`，线上实例为 `https://echos-netease-api.netlify.app/api`。部署时用 Netlify Build API 上传包含 `serverless/`、`netlify/`、`netlify.toml` 的 zip，并设置 `ECHOS_SESSION_SECRET`（≥32 字符，仅存 Netlify 环境变量）；不要为 `/api/*` 再添加 redirect，函数已用 `config.path` 暴露路由。
- 推荐数据线上存于 Netlify Blobs 的 `site:echos-recommendations`（需要 Functions 运行时的 Blobs 上下文，不需要额外 token）；本地保存在 `echos/.cache/recommendations.json`。管理员入口与写入接口只接受网易云用户 ID `1339611742`。
- 详细架构、本地 API、在线登录流程、验证记录、已知限制与 v4–v13 更新日志见 [`docs/DEVELOPMENT.md`](./docs/DEVELOPMENT.md)。

## 作者

设计与开发：**Plantegg_**  
点击右上角账号 / 登录按钮，弹窗内会看到 `Plantegg_` 署名。

字体：DM Mono、Instrument Serif、Manrope、Noto Sans SC / Noto Serif SC（均遵循 SIL Open Font License，版权归各自作者）。
