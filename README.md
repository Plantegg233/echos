# 回声 Echos · 开发文档

> 当前版本：**v1.0.0**（第一个正式版本）
>
> 产品介绍与在线地址见 [GitHub 仓库首页](https://github.com/Plantegg233/echos)。

本文件面向维护者，说明现有架构、本地运行方式、构建流程、接口与部署。它不再逐版记录预览阶段的改动。

## 预览版概述

v4–v13 均为 **alpha 预览版**。这一段开发逐步完成了网易云扫码登录、3D 唱机与 CD 盒、完整专辑介绍、音效与日 / 夜主题、离线单文件、单文件在线网络层、托管登录后端以及作者推荐。

- v4–v9：接入扫码登录，搭起唱片架、检视、拖碟、唱机、完整介绍与离线单文件的主干。
- v10–v11：让单文件版在没有本地服务时也能联网；加入无状态托管登录后端。
- v12–v13：加入作者推荐与往期推荐，同一张专辑可多次推荐；推荐时间精确到秒，推荐理由与印章按最新在前排列；播放优先使用公共音源，并在本地播放时保留最近 5 首缓存。两次修正旋转归位的回弹、推荐内页排版与内页取色文字随主题变化的问题。

v1.0.0 将以上能力整理为正式版，更新了产品说明、开发文档和版本号。预览阶段的逐版改动不再列在这里。

## 环境与快速开始

需要 Node.js 20+；运行时不依赖 npm 包。

```powershell
# 在项目目录中
node server.mjs
# 打开 http://127.0.0.1:4173
```

Windows 也可以双击 `start.bat`，它会尝试自动找到可用的 Node 并打开页面。切换端口：

```powershell
$env:PORT = 4180; node server.mjs
```

服务端只监听本机，提供静态站点、网易云搜索与专辑、封面代理、扫码登录、音频解析和推荐 API。

- **直接打开 `index.html`**：可以看到唱片架、检视和 3 张示例专辑；没有本地服务时会自动切到在线模式。
- **单文件版**：`Echos-standalone.html` 可以独立双击打开，详情见[单文件版与构建](#单文件版与构建)。

## 目录结构

```text
echos/
├─ index.html                页面骨架：加载器、顶栏、唱片架 / 封面墙 / 检视 / 唱机 / 面板 / 搜索 / 登录
├─ styles.css                视觉系统、日 / 夜主题、3D CD 盒与唱机、面板、移动端
├─ extras.css                阅读弹层、推荐界面、粒子、缩放与全屏等增强样式
├─ palette.js                封面取色引擎
├─ core.js                   数据规范化、本地存储、API、音频解析、Toast、在线传输层
├─ app.js                    布局、检视、拖碟、唱机、播放、面板、搜索、推荐流程
├─ extras.js                 完整介绍弹层、缩放、全屏、推荐界面增强
├─ sound.js                  合成交互音效
├─ server.mjs                零依赖本地服务
├─ serverless/               无状态托管后端
├─ netlify/                  Netlify Functions 入口与配置
├─ data/                     3 张默认专辑及 file:// 回退数据
├─ docs/                     接口说明
├─ assets/                   封面、字体、favicon
├─ tools/                    构建、测试与回归探针
├─ Echos-standalone.html     单文件构建产物
├─ start.bat                 Windows 启动脚本
├─ README.md                 本文件
├─ README.en.md              英文产品介绍（公开仓库）
└─ docs/DEVELOPMENT.md       公开仓库中的本文件镜像
```

## 前端架构

前端是原生 HTML / CSS / JavaScript，没有框架、没有运行时依赖。3D 场景由 CSS `transform-style: preserve-3d`、透视与手写姿态数学完成；转场使用 FLIP 与 Web Animations API。

- **`core.js`**：数据规范化、`Echos` 命名空间、调色板回退、持久化、网络层和音频解析。`localStorage["echos.v2"]` 保存主题、排序、陈列方式、音量、静音、被移除的示例专辑、自定义专辑与推荐数据。
- **`app.js`**：布局求解、检视与拖碟、唱机、播放、右侧面板、搜索、推荐流程、账号状态与启动流程。
- **`extras.js`**：阅读弹层、缩放、全屏、推荐侧栏、推荐内页、主题与焦点增强。
- **`palette.js`**：从封面像素提取背景、文字、强调、辅助与光晕色；失败时回退到按专辑名散列的预设色板。
- **`sound.js`**：纯 WebAudio 合成，拖动、开盖、落盘和按键的音效。

### 推荐界面

作者推荐由以下部分组成：

- 顶栏星标：打开最近一条已发布的推荐。
- 推荐流程：推荐检视 / 播放、左侧往期推荐、完整理由入口与 `Add to library` / `In library`。
- 作者推荐数据在公开接口中按推荐时间倒序返回；同一张专辑可多次推荐。

界面行为由来源决定：

- 从星标、当前推荐或往期推荐进入播放时，右侧面板显示所选那一次推荐的推荐理由，链接为“完整理由”。
- 从普通唱片架、封面墙或唱片库播放时，面板显示专辑简介，链接为“完整介绍”。
- 完整介绍弹层对任何有公开推荐记录的专辑都展示推荐时间与理由；推荐印章在右上角叠放，最新在前。
- 推荐播放时，往期推荐侧栏从屏幕左缘展开，鼠标离开立即收起；展开期间顶部导航隐藏，避免互相遮挡。
- 推荐内页印章只显示到日；理由区显示精确到秒的完整时间。推荐次数字使用四进制趣味表达：设 `total = 次数 - 1`，高位每 4 记一个「叕」，余数 1 / 2 / 3 分别记「又」「双」「叒」；例如第 2 次「又」、第 5 次「叕」、第 10 次「叕叕又」。更多次同样按此规则展开。

### 检视与播放

- 唱片架 / 封面墙 / 检视共用一只 340×300×46 的 CD 盒模型；开盒、放碟、归位都由同一套坐标与飞行层完成。
- 检视拖动旋转时渲染角度保持连续；只在返回唱片架 / 封面墙的动画开始前，用 `.is-angle-normalizing` 临时关闭过渡并静默回绕角度，避免拖过多圈归位时多转一圈。
- 播放时面板在右侧；推荐播放额外显示返回库的按钮；普通播放不显示该按钮。
- 音频按公共解析源优先、登录后的官方音源备用；同一页面最多缓存最近 5 首音频。

## 作者推荐数据

推荐数据的规范化与存储集中在 `serverless/recommendations.mjs`；本地服务通过同一数据层读写 JSON，在线后端通过 Netlify Blobs 读写站点级数据。

每条记录包含：

| 字段 | 说明 |
| --- | --- |
| `id` | 推荐 ID |
| `album` | 专辑快照：曲目、封面、年份、自定义编号等 |
| `reason` | 推荐理由 |
| `date` | 推荐日期，`YYYY-MM-DD`（北京时间） |
| `time` | 推荐时间，`HH:MM:SS`（北京时间）；旧记录缺省为 `00:00:00` |
| `recommendedAt` | 由 `date` + `time` 计算出的 UTC ISO 时间 |
| `ordinal` | 该专辑在全部推荐记录中的序号（含未发布） |
| `note` | 备注 |
| `catalogCode` | 自定义 `ECH-XXX` 编号 |

发布规则：

- 仅当服务器当前时间 `now >= recommendedAt` 时，推荐才出现在公开列表、星标、往期推荐和公开接口中。
- 旧版只有日期的记录按当天 `00:00:00`（北京时间）处理。
- 公开列表按 `recommendedAt` 从新到旧排序；`ordinal` 统计该专辑的所有记录，包含尚未发布的记录。
- 推荐保存专辑快照，不依赖后续再次请求网易云专辑数据。

管理接口：

- 读取未发布记录、创建、修改和删除推荐都需要服务端校验过的管理员会话。
- 未登录返回 401，非管理员返回 403；前端隐藏入口不是安全边界。
- 新增 / 修改请求接受 `{ album, reason, date, time, note, catalogCode }`；`time` 可省略；格式非法返回 400 和中文错误信息。
- 生产存储使用 Netlify Blobs 站点级 store；本地模式写入 `.cache/recommendations.json`。

## 本地 API

`server.mjs` 提供以下主要接口：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| GET | `/api/netease/search?q=&limit=` | 搜索专辑 |
| GET | `/api/netease/album/:id` | 专辑详情、完整曲目与简介 |
| GET | `/api/netease/cover?url=` | 网易云封面代理 |
| GET | `/api/netease/audio-url?id=&skip=` | 解析音频地址；公共源优先，登录后的官方源备用 |
| GET | `/api/netease/login/qr/key` | 生成扫码登录二维码 |
| GET | `/api/netease/login/qr/check?key=` | 轮询扫码状态 |
| GET | `/api/netease/login/status` | 当前登录状态 |
| GET | `/api/netease/logout` | 清除登录会话 |
| GET | `/api/recommendations` | 公开推荐列表（只返回已发布记录） |
| GET | `/api/recommendations/admin` | 全部推荐（管理员） |
| POST | `/api/recommendations` | 新建推荐（管理员） |
| PUT | `/api/recommendations/:id` | 修改推荐（管理员） |
| DELETE | `/api/recommendations/:id` | 删除推荐（管理员） |

接口的字段映射、错误码、音频源顺序与缓存策略见 [`docs/netease-api.md`](docs/netease-api.md)。

### 登录与音源

- 仅支持网易云扫码登录；不接触账号密码。
- 本地模式把会话保存在 `.cache/netease/session.json`，Cookie 不返回浏览器；在线模式由无状态后端把 Cookie 密封为不透明令牌，浏览器只保存令牌。
- 播放优先尝试公共解析源；公共源失败且已登录时才使用官方完整音源。VIP / 无损是否可用取决于账号与上游返回。
- 服务端返回 `trial` 或浏览器检测到实际时长远短于元数据时，界面如实提示试听。

## 单文件版与构建

修改源文件后重新生成单文件：

```powershell
node tools/build-standalone.mjs
```

构建会把 `index.html`、样式、脚本、字体子集、3 张示例封面和在线网络层内联到一个 HTML 中，并写入 `<meta name="echos-standalone" content="1">`。生成文件约 7.8 MB，不包含音频。

单文件在 `file://`、HTTP 预览或静态托管中打开时，会先探测 `127.0.0.1:4173` 的本地服务（1.5 秒超时）：

- 服务可用：走本地模式（登录、本地代理封面与完整音源）。
- 服务不可用：切到在线模式，搜索走公共中继，登录与官方音源走托管后端。

单文件与本地服务使用不同来源的 `localStorage` 数据；如果此前用 `file://` 打开过旧版本，清除站点数据即可回到干净初始状态。

## 测试

```powershell
# 关键脚本语法检查
node --check app.js
node --check core.js
node --check extras.js
node --check sound.js
node --check palette.js
node --check server.mjs

# 推荐数据层回归测试（62 项）
node tools/recommendations-test.mjs
```

推荐回归测试覆盖日期 / 时间解析、发布门槛、旧数据兼容、序号、公开与管理列表、创建 / 修改 / 删除、权限与错误响应。前端还需在浏览器中手动走查：唱片架 / 封面墙、检视拖拽、拖碟播放、完整介绍、推荐切换、往期推荐与移动端布局。

## 托管后端与部署

- 网页由 GitHub Pages 的 `gh-pages` 分支发布，入口是该分支的 `index.html`（由 `Echos-standalone.html` 复制）；`main` 分支保存源码、构建与文档。
- 在线登录与推荐后端位于 `serverless/` 和 `netlify/`，由 Netlify Functions 托管；路由在 `netlify.toml` 中配置。
- 线上后端地址写在 `index.html` 的 `meta[name="echos-online-api"]` 中；更换域名后重新构建单文件即可。
- 部署后端时上传包含 `serverless/`、`netlify/`、`netlify.toml` 的 zip；设置 `ECHOS_SESSION_SECRET`（至少 32 字符，只放在托管环境变量中）。更换它会让已有登录令牌失效。
- 生产推荐数据存放在 Netlify Blobs 的站点级 store；不需要额外数据库或 token。不要把会话文件、令牌或密钥提交到仓库。
- 发布前确认：`main` 与 `gh-pages` 指向本次提交；`v1.0.0` 标签与 Release 已创建；线上 `index.html` 的版本与构建时间正确。

## 已知限制

- 在线搜索依赖公共中继，可能较慢或被限流；更稳定的检索使用本地服务。
- 音频源由第三方公共解析与网易云官方接口提供，可用性、音质与 VIP 权限不受本项目控制。
- 推荐管理依赖网易云登录会话和服务器端管理员身份校验；不提供独立密码登录。
- 视觉与拖拽交互以桌面 Chrome / Edge 为准，窄屏和触屏做了适配，但体验不如桌面完整。
- 单文件不包含音频；离线时只能浏览、检视和拖放，播放需要联网。

## 版权与隐私

- 项目不包含音频文件；示例专辑的元数据与封面来自网易云音乐公开数据，版权归原权利人。
- 不要公开分享浏览器中的会话令牌、本地 `.cache/netease/session.json` 或 `ECHOS_SESSION_SECRET`。
- 本项目用于个人聆听、学习与界面实验；请遵守网易云音乐的用户协议与版权规则。
