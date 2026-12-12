<div align="center">
  <img src="doc/favicon-round.svg" alt="PaperMind Logo" width="64" height="64" />
  <h1>PaperMind · 论文智读</h1>
  <p><strong>直接在 Zotero 内运行的 AI 论文精读与科研 Agent 助手</strong></p>
  <p>
    无需上传 PDF 到第三方网页——在 Zotero 侧边栏或悬浮窗中对照原文读论文、悬停回看公式、接入 Codex / Antigravity 外部 Agent 与本地 Zotero MCP，并将思考沉淀为书签、笔记与阅读统计。
  </p>

  <p>
    <a href="https://www.zotero.org"><img src="https://img.shields.io/badge/Zotero-8+-2f855a?style=flat-square&logo=zotero&logoColor=CC2936" alt="Zotero 8+" /></a>
    <a href="https://github.com/xutaoya/paper-mind/releases"><img src="https://img.shields.io/github/v/release/xutaoya/paper-mind?style=flat-square&label=Release" alt="Latest release" /></a>
    <a href="https://zotero-chinese.com/plugins/"><img src="https://img.shields.io/badge/Zotero%20中文社区-插件商店-0969da?style=flat-square" alt="Zotero 中文社区插件商店" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL_v3-blue.svg?style=flat-square" alt="License: AGPL v3" /></a>
    <a href="https://github.com/syt2/paper-chat-for-zotero"><img src="https://img.shields.io/badge/Fork-paper--chat--for--zotero-6e7781?style=flat-square" alt="Fork" /></a>
    <a href="https://github.com/windingwind/zotero-plugin-template"><img src="https://img.shields.io/badge/Template-Zotero%20Plugin%20Template-4c566a?style=flat-square&logo=github" alt="Using Zotero Plugin Template" /></a>
  </p>

  <p>
    <a href="#核心特性">核心特性</a> ·
    <a href="#界面预览">界面预览</a> ·
    <a href="#安装">安装</a> ·
    <a href="#配置">配置</a> ·
    <a href="#典型工作流">典型工作流</a> ·
    <a href="#本地开发">本地开发</a>
  </p>

  <br />

  <a href="doc/papermind-demo.mp4">
    <img src="doc/papermind-cover.jpg" alt="观看 PaperMind 在 Zotero 中的 40 秒实机演示" width="860" />
  </a>
  <p><a href="doc/papermind-demo.mp4"><strong>▶ 观看 40 秒实机演示</strong></a> · 1080p · 6 章节完整导览</p>
</div>

---

**PaperMind**（论文智读）是基于 [syt2/paper-chat-for-zotero](https://github.com/syt2/paper-chat-for-zotero) 持续演进的个人二创分支，采用独立插件 ID（`paper-chat-xutao@zotero.plugin`），**可与上游原版并存安装**。

已上架 [Zotero 中文社区插件商店](https://zotero-chinese.com/plugins/)，国内用户可直接通过镜像下载安装。

---

## 核心特性

### 1. 沉浸式阅读与高性能对话体验

| 能力                      | 说明                                                                                                           |
| ------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **侧边栏 / 悬浮窗双形态** | 在 PDF 阅读器右侧栏内嵌精读，或一键切换为可置顶、自动记忆位置的独立悬浮窗                                      |
| **划词与图表框选提问**    | 选中 PDF 段落直接向 AI 提问，或框选图表区域自动截图带入当前对话，边看图边拆解推导                              |
| **长文增量流式渲染**      | 原生支持 LaTeX 数学公式、代码高亮、学术三线表；长文流式输出采用增量检查点渲染，输出因长度截断时支持自动续写    |
| **长会话顺畅管理**        | 历史消息智能分页按需加载，支持多会话切换、全文搜索、轮次导航、编辑重发、换模型重试、消息排队与「猜你想问」提示 |

### 2. 双引擎架构：多服务商 API + 外部 Agent（Codex / Antigravity）

| 能力                          | 说明                                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **多服务商直连与测速**        | 自备 API Key，内置 OpenAI、Claude、Gemini、DeepSeek，支持任意 OpenAI 兼容接口（阿里百炼、硅基流动等）与内置延迟测速 |
| **Codex / Antigravity Agent** | 原生接入本地 **Codex CLI** 与 **Antigravity**，通过内置 **本地 Zotero MCP** 直接检索文库与阅读 PDF                  |
| **思考深度与过程透明可控**    | Codex 模式支持滑块实时调节推理等级（`Low → Ultra`），展示思考状态、执行计划与工具审批；悬停圆环即可查看上下文占用   |
| **跨模式无缝接续对话**        | 在同一会话内自由切换 API、Codex 与 Antigravity 模式，自动同步对话历史与引用回复上下文                               |

### 3. 跨文献研究与原文溯源

| 能力                       | 说明                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **全库 / 分类 / 多篇对比** | 不仅限于单篇 PDF——可面向整个文库、指定分类或勾选的多篇文献发起检索、横向对比与综述整理                        |
| **证据角标与原页公式预览** | 回答支持附带原文页码与公式编号角标，悬停/点击原地浮现 PDF 原页或对应公式，并支持一键跳转至原文                |
| **学术联网与 MinerU 解析** | 内置学术搜索路由（OpenAlex、Google Scholar、Europe PMC、可选 Exa）；复杂多栏/扫描件可调 MinerU 解析并本地缓存 |

### 4. 知识沉淀与三视图数据复盘

| 能力                     | 说明                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **多级书签与独立阅读器** | 一键收藏精彩回复或摘录，支持嵌套文件夹、拖拽排序、搜索与 JSON 备份；配套独立长文阅读器（大纲跳转、进度条、归档副本保留）                               |
| **结构化 Zotero 笔记**   | 将单条回复或整段对话一键整理为 Zotero 笔记（完整保留 LaTeX 公式），可选独立笔记或条目子笔记                                                            |
| **三视图统计面板**       | 涵盖 **阅读**（近 6 个月热力图、本周时长与连续天数、单篇排行）、**对话**（活跃热力图、书签概览）与 **Token**（输入输出占比、近 14 天趋势与按模型明细） |
| **自定义快捷操作**       | 底部快捷按钮可一键触发常用 Prompt（论文讲解、文献标注、标签生成等），支持增删改与拖拽排序                                                              |

> [!NOTE]
> **与上游分支的差异**
>
> - **本分支重点增强**：Codex / Antigravity 外部 Agent 模式与本地 Zotero MCP、跨模式历史同步、书签与独立精读阅读器、阅读/对话/Token 三视图统计、PDF 证据与编号公式原页预览、增量流式渲染与历史分页加载、输出截断自动续写、笔记 LaTeX 保留与模型测速。
> - **刻意未跟进项**：演示文稿（PPT）生成、内置 PaperChat 托管服务——如需这些功能，请使用 [上游原版](https://github.com/syt2/paper-chat-for-zotero)。

---

## 界面预览

### 对照原文读论文

以 DDFM 为例，左侧保留 PDF 原图，右侧逐步讲解图 1 中的扩散采样过程。

![Zotero 中的 DDFM 论文与 PaperMind 侧栏讲解](doc/screenshots/split-view.png)

### 外部 Agent 思考控制与上下文透明

在 Codex 模式下按论文难度拖动滑块调整思考深度，悬停上下文圆环实时查看 Token 占比与剩余额度。

<table>
  <tr>
    <td align="center" width="50%">
      <img src="doc/screenshots/codex-effort.png" alt="在 Codex 模式下拖动滑块调整思考等级" width="420" /><br />
      <sub>在 Codex 模式下拖动滑块调整思考等级</sub>
    </td>
    <td align="center" width="50%">
      <img src="doc/screenshots/context-window.png" alt="悬停在圆环上，查看上下文已用和剩余比例" width="420" /><br />
      <sub>悬停在圆环上，查看上下文已用和剩余比例</sub>
    </td>
  </tr>
</table>

### 跳转章节与原地预览公式

<table>
  <tr>
    <td align="center" width="50%">
      <img src="doc/screenshots/bookmark-reader-outline.png" alt="点击右侧目录，跳到第 3.1 节" width="420" /><br />
      <sub>点击右侧目录，跳到第 3.1 节</sub>
    </td>
    <td align="center" width="50%">
      <img src="doc/screenshots/formula-preview.png" alt="悬停在式（2）上，原地查看公式" width="420" /><br />
      <sub>悬停在式（2）上，原地查看公式</sub>
    </td>
  </tr>
</table>

### 书签与独立阅读器

<table>
  <tr>
    <td align="center" width="30%">
      <img src="doc/screenshots/bookmark-manager.png" alt="按主题整理已收藏的回答" width="246" /><br />
      <sub>按主题整理已收藏的回答</sub>
    </td>
    <td align="center" width="70%">
      <img src="doc/screenshots/bookmark-reader.png" alt="在独立窗口中对照公式、示例和表格" width="580" /><br />
      <sub>在独立窗口中对照公式、示例和表格</sub>
    </td>
  </tr>
</table>

### 阅读、对话与 Token 统计

<table>
  <tr>
    <td align="center" width="33%">
      <img src="doc/screenshots/reading-stats.png" alt="本周阅读时长与半年热力图" width="270" /><br />
      <sub>本周阅读时长与半年热力图</sub>
    </td>
    <td align="center" width="33%">
      <img src="doc/screenshots/chat-stats.png" alt="提问次数、对话活跃度与书签" width="270" /><br />
      <sub>提问次数、对话活跃度与书签</sub>
    </td>
    <td align="center" width="33%">
      <img src="doc/screenshots/token-stats.png" alt="输入输出占比与近 14 天用量" width="270" /><br />
      <sub>输入输出占比与近 14 天用量</sub>
    </td>
  </tr>
</table>

---

## 安装

> [!TIP]
> **版本要求**：适配 **Zotero 8+**（`manifest.json` 要求 `7.999` – `10.0.*`）。插件 ID 与上游不同，已安装原版的用户可直接共存安装，互不冲突。

### 方式一：Zotero 中文社区插件商店（推荐）

1. 打开 [Zotero 中文社区插件商店](https://zotero-chinese.com/plugins/)
2. 搜索 **PaperMind**（论文智读），下载最新 `.xpi` 安装包
3. 在 Zotero 中依次打开 `工具` → `附加组件` → 右上角 ⚙️ → **从文件安装附加组件**，选择 `.xpi`
4. 重启 Zotero 完成安装

### 方式二：GitHub Releases

前往 [GitHub Releases](https://github.com/xutaoya/paper-mind/releases) 下载最新版本的 `.xpi`，按上述步骤 3–4 安装即可。生产构建版本会在启动时自动检查更新。

---

## 配置

打开 Zotero `设置` → **PaperMind**，按需配置任一引擎即可开始使用：

### 方式一：API 服务商模式

1. **选择服务商**：内置 OpenAI、Claude、Gemini、DeepSeek，也可添加任意 OpenAI 兼容服务商（如阿里百炼、硅基流动、本地代理等）
2. **填写凭据与模型**：填入 **API Key** 与 **接口地址**，拉取或添加所需 **模型**
3. **验证与测速**：点击 **测试连接** 确认可用，必要时使用模型测速对比首字与整体响应速度

### 方式二：外部 Agent 模式（Codex CLI / Antigravity）

1. 在设置中检测本机已安装的 **Codex CLI** 或 **Antigravity**（也支持在插件内一键引导安装）
2. 启用后，PaperMind 会自动拉起本地 **Zotero MCP** 服务，使 Agent 能够直接读取当前论文、文库条目与批注
3. 回到对话面板底部即可随时在 API、Codex 与 Antigravity 之间切换，并拖动滑块调整 Codex 思考深度

### 可选扩展能力

- **MinerU PDF 解析**：配置 MinerU Token，遇到扫描件或公式密集的复杂双栏 PDF 时一键深度解析并缓存
- **Exa 学术联网**：配置 Exa API Key，增强跨文献与前沿资料联网检索

---

## 典型工作流

1. **速读与拆解单篇论文**：打开 PDF 点击右侧栏聊天图标 → 勾选 **附加 PDF** → 用底部快捷操作生成结构化讲解，遇到看不懂的图表直接框选截图追问，悬停回答里的公式编号原地核对推导。
2. **深度推导与跨模式接力**：普通问题用轻量 API 模型快速过一遍；遇到复杂数学证明或需要多工具核验时，直接在当前会话切到 **Codex / Antigravity** 并调高思考深度，历史记录与引用上下文自动延续。
3. **多篇对比与主题综述**：在文库主界面右键分类选择 **就此分类开始 AI 对话**，或勾选多篇文献选择 **在 AI 对话中比较选中论文**，快速梳理方法演进与差异表。
4. **沉淀知识与复盘节奏**：把高质量讲解一键加入 **书签**（在独立阅读器中带目录重读）或导出为带 LaTeX 的 **Zotero 笔记**；定期点开顶部 **统计** 面板，在阅读、对话与 Token 三视图中复盘科研投入。

---

## 本地开发

```bash
npm install
npm run build        # 构建插件，产物位于 .scaffold/build/
npm start            # 启动本地开发调试
```

提交前建议运行完整校验：

```bash
npm run typecheck                     # TypeScript 类型检查
npm run lint:check                    # 全仓 Prettier 格式与 ESLint 检查
npm run test:unit                     # Node 单元测试
npm run test:online-release-upgrade   # 隔离 Zotero 验证历史数据升级与幂等性
npm run test -- --no-watch            # 隔离 Zotero 验证插件启动与集成行为
```

> Zotero 集成测试需提前配置环境变量 `ZOTERO_PLUGIN_ZOTERO_BIN_PATH`，测试运行仅使用 `.scaffold/test/` 下的隔离配置与数据目录，不会影响本地正式文库。

发布新版本：

```bash
npm run release
```

执行后会自动构建生产包、创建 GitHub Release（标签格式 `V版本号`），并更新 `release` 标签下的 `update.json`。

---

## 许可证与致谢

本项目采用 [AGPL-3.0](LICENSE) 许可证（继承自上游项目）。

- 上游原作者：[syt2/paper-chat-for-zotero](https://github.com/syt2/paper-chat-for-zotero)
- 插件脚手架：[windingwind/zotero-plugin-template](https://github.com/windingwind/zotero-plugin-template)
- 中文分发渠道：[Zotero 中文社区](https://zotero-chinese.com)
