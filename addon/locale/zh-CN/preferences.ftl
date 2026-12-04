pref-title = PaperMind 设置

pref-model = 模型

pref-advanced-options = 高级选项

pref-max-tokens = 最大Token数

pref-temperature = 温度

pref-system-prompt = 系统提示词

pref-extra-request-body = 额外请求体

pref-model-extra-request-body = 模型额外请求体

pref-extra-request-body-invalid = 额外请求体必须是 JSON 对象

pref-model-extra-request-body-invalid = 模型额外请求体必须是对象，且每个模型的值都必须是 JSON 对象

pref-invalid-json = JSON 格式无效

pref-providers = 服务提供商

pref-add-provider = + 添加自定义

pref-api-key = API 密钥

pref-base-url = 接口地址

pref-show-key = 显示

pref-hide-key = 隐藏

pref-refresh-models = 刷新

pref-test-connection = 测试连接

pref-delete-provider = 删除提供商

pref-active-provider = 当前使用的提供商

pref-current-provider = 当前:

pref-testing = 测试中...

pref-test-success = 连接成功！

pref-test-failed = 连接失败

pref-provider-not-ready = 提供商未配置

pref-provider-configured = 已配置

pref-provider-active = 当前服务商

pref-fetching-models = 正在获取模型列表...

pref-models-loaded = 已加载 { $count } 个模型

pref-fetch-models-failed = 获取模型列表失败

pref-enter-provider-name = 请输入提供商名称:

pref-model-list = 模型列表

pref-add-model = + 添加模型

pref-enter-model-id = 请输入模型ID:

pref-model-custom = 自定义

pref-model-speed-test = 测速

pref-model-speed-testing = 测试中...

pref-model-speed-failed = 失败

pref-model-speed-result = { $latency }ms

pref-model-speed-unsupported = 此服务商不支持测速

pref-model-exists = 该模型已存在

pref-pdf-settings = PDF 设置

pref-pdf-parsing-settings = PDF 与解析

pref-nav-aria-label =
    .aria-label = 设置分类

pref-nav-models = 模型与 API

pref-nav-pdf = PDF 与解析

pref-nav-web-search = 网络搜索

pref-nav-ui = 界面

pref-nav-ai-tools = AI 工具

pref-nav-skills = Paper Skills

pref-nav-aisummary = AI 摘要

pref-web-search-settings = 网络搜索

pref-use-exa-web-search = 启用 Exa 网络搜索

pref-exa-api-key = Exa API Key

pref-exa-test = 测试连接

pref-exa-test-running = 正在测试 Exa API Key…

pref-exa-pane-title = Exa 搜索

pref-exa-pane-desc = 配置 Exa API 后，本地 web_search 会优先使用 Exa 进行高质量网页检索。

pref-api-apply-link = 点击去申请

pref-ui-settings = 界面

pref-chat-ui-font-scale = 聊天面板缩放

pref-chat-ui-font-scale-desc = 调整阅读器侧边栏与浮动聊天窗口中的文字、表格和控件大小。默认 100%，范围 80%–180%。

pref-upload-raw-pdf = 文本提取失败时上传原始 PDF

pref-upload-raw-pdf-desc = 启用后，若文本提取失败将上传原始 PDF 给 AI，这可能会消耗大量 token。

pref-use-mineru-on-failure = 文本提取失败时使用 MinerU 解析

pref-mineru-auto-cache-on-import = 导入文献时自动开始 MinerU 预解析

pref-mineru-auto-cache-on-import-desc = 新导入或新增的 PDF 附件会在后台自动排队解析并写入 MinerU 缓存；需已填写 MinerU Token。

pref-mineru-api-token = MinerU Token

pref-mineru-test = 测试连接

pref-mineru-test-running = 正在测试 MinerU Token…

pref-mineru-pane-title = MinerU 解析

pref-mineru-pane-desc = 在本地 PDF 文本提取失败时，可改用 MinerU 在线 API 解析；下方可展开管理解析缓存。

pref-mineru-cache-title = 管理 MinerU 缓存

pref-mineru-cache-library-root = 我的文献库

pref-mineru-cache-tags-title = 标签

pref-mineru-cache-tags-summary = 有标签 { $tagged }  无标签 { $untagged }

pref-mineru-cache-tags-empty = 当前范围内没有标签

pref-mineru-cache-tag-filter = 筛选标签
    .placeholder = 筛选标签

pref-mineru-cache-search = 搜索条目
    .placeholder = 搜索条目

pref-mineru-cache-summary = { $ready } / { $total }

pref-mineru-cache-start-all = 全部开始

pref-mineru-cache-start-selected = 解析所选

pref-mineru-cache-start-selected-none = 请先勾选要解析的文献

pref-mineru-cache-repair = 修复缓存

pref-mineru-cache-delete-all = 删除所有缓存

pref-mineru-cache-refresh = 刷新列表

pref-mineru-cache-empty = 当前范围内没有 PDF

pref-mineru-cache-col-status = 状态

pref-mineru-cache-col-title = 标题

pref-mineru-cache-col-author = 作者

pref-mineru-cache-col-year = 年份

pref-mineru-cache-col-date-added = 添加日期

pref-mineru-cache-delete-one = 删除

pref-mineru-cache-status-ready = 已缓存

pref-mineru-cache-status-failed = 失败

pref-mineru-cache-status-stale = 已过期

pref-mineru-cache-status-missing = 已丢失

pref-mineru-cache-status-uncached = 未解析

pref-mineru-cache-repair-done = 已清理 { $count } 条无效缓存

pref-mineru-cache-delete-all-done = 已删除全部 MinerU 缓存

pref-mineru-cache-start-none = 没有需要预解析的 PDF

pref-mineru-cache-start-progress = 正在解析 { $current } / { $total }：{ $title }

pref-mineru-cache-start-done = 预解析完成：成功 { $success }，失败 { $failed }

pref-ai-tools-settings = AI 工具设置

pref-agent-max-planning-iterations = 最大规划轮次

pref-agent-max-planning-iterations-desc = 单个 agent 回复内允许的最大 planning iterations。到最后 1 轮时将强制停止继续调工具并直接总结输出。

pref-context-auto-compact-threshold = 上下文压缩

pref-context-auto-compact-threshold-desc = 当估算输入达到选定的上下文窗口预算时压缩上下文；实际触发点仍会扣除输出预留和安全缓冲。

pref-tool-permission-defaults = 默认审批策略

pref-tool-permission-defaults-desc = 控制高风险工具类别的默认行为；纯读取工具仍保持自动允许。

pref-tool-permission-network = 网络工具

pref-tool-permission-write = 写入工具

pref-tool-permission-memory = 记忆工具

pref-tool-permission-high-cost = 高成本工具

pref-paper-skills-settings = Paper Skills

pref-paper-skills-desc = 在数据目录下的 paper-chat/skills/<slug>/SKILL.md 新增或覆盖本地 skill。修改后可点击“刷新 Skills”重新加载。

pref-paper-skills-open-folder = 打开 Skills 文件夹

pref-paper-skills-reload = 刷新 Skills

pref-paper-skills-reloaded = 已重新加载 { $count } 个 skills

pref-paper-skills-open-failed = 打开 Skills 文件夹失败

pref-paper-skills-reload-failed = 刷新 Skills 失败

pref-aisummary-settings = AI摘要

pref-aisummary-auto-generate-on-item-add =
    .label = 新增文献时自动生成 AI 摘要

pref-aisummary-template = 模板

pref-aisummary-include-annotations =
    .label = 包含用户高亮和笔记

pref-aisummary-run-now = 生成摘要

pref-aisummary-desc = 为文献库中未处理的论文生成AI摘要笔记（每次最多10篇）。

pref-embedding-status-gemini = 使用 Gemini Embedding (免费)

pref-embedding-status-ollama = 使用 Ollama 本地 Embedding

pref-embedding-status-openai = 使用 OpenAI Embedding

pref-embedding-unavailable-ollama = Ollama 已运行但未安装 Embedding 模型，请运行: ollama pull nomic-embed-text

pref-embedding-unavailable-none = 无可用 Embedding 服务，请在设置中配置 Gemini 或 OpenAI API Key


pref-nav-external-agents = 外部 Agent

pref-external-agents-desc = 连接本机官方 CLI Agent，在独立沙箱中通过本地 127.0.0.1 MCP 工具访问当前文献库。

pref-external-agents-tabs-aria =
    .aria-label = 外部 Agent 切换

pref-nav-antigravity = Antigravity

pref-nav-codex = Codex

pref-antigravity-desc = 通过官方 Antigravity CLI（ACP 协议）在独立沙箱中运行外部 Agent，并经由本地 127.0.0.1 MCP 工具访问当前文献库。

pref-antigravity-status-label = 环境状态

pref-antigravity-status-checking = 正在检测…

pref-antigravity-status-ready = 已就绪（agy { $version }）

pref-antigravity-status-not-installed = 未安装 Antigravity CLI

pref-antigravity-status-need-login = 已安装（agy { $version }），待登录

pref-antigravity-status-error = 检测失败：{ $error }

pref-antigravity-status-badge-ready = 已就绪

pref-antigravity-status-badge-need-login = 待登录

pref-antigravity-status-badge-not-installed = 未安装

pref-antigravity-status-badge-error = 检测失败

pref-antigravity-status-detail-ready = 官方 agy { $version } 已就绪，可直接在聊天输入框上方开启 Antigravity 模式。

pref-antigravity-status-detail-need-login = 已检测到 agy { $version }，完成 Google 账号登录后即可开始对话。

pref-antigravity-status-detail-not-installed = 未在本地检测到 agy CLI，可点击一键安装或复制下方官方命令在终端执行。

pref-antigravity-status-detail-checking = 正在检测本地 Antigravity CLI 与可用模型列表…

pref-antigravity-meta-path = CLI 路径

pref-antigravity-meta-models = 可用模型

pref-antigravity-meta-models-count = { $count } 个

pref-antigravity-meta-protocol = 通信协议

pref-antigravity-install = 一键安装

pref-antigravity-login = 登录 Google 账号

pref-antigravity-update = 检查更新

pref-antigravity-updating = 检查更新中…

pref-antigravity-update-already-latest = 已是最新版本（{ $version }）。

pref-antigravity-update-success = 已更新至最新版本（{ $version }）。

pref-antigravity-update-failed = 检查更新失败：{ $error }

pref-antigravity-recheck = 重新检测

pref-antigravity-rechecking = 检测中…

pref-antigravity-copy-cmd = 复制官方命令

pref-antigravity-copy-short = 复制

pref-antigravity-copied-short = 已复制

pref-antigravity-clear-logs = 清空

pref-antigravity-clear-path = 自动探测

pref-antigravity-section-runtime = 运行与模型

pref-antigravity-recommended = 推荐

pref-antigravity-binary-path = agy 可执行文件路径（可选）

pref-antigravity-binary-path-desc = 留空则自动探测 ~/.local/bin/agy 与 Homebrew 路径。

pref-antigravity-default-model = 默认模型

pref-antigravity-default-model-desc = 进入 Antigravity 模式时默认使用的模型，也可在聊天输入框左下角随时切换。

pref-antigravity-sandbox = 启用终端沙箱（--sandbox）

pref-antigravity-sandbox-desc = 限制 Antigravity 会话的终端与文件系统越权访问，并始终使用隔离工作区目录。

pref-antigravity-enable-mcp = 启用本地 Zotero MCP 工具

pref-antigravity-enable-mcp-desc = 仅在 127.0.0.1 启动带随机令牌的本地 MCP 服务，让 Antigravity 读取当前论文、检索文献库与创建笔记。

pref-antigravity-logs = 安装与操作日志

pref-antigravity-footnote = 仅调用本机官方 Antigravity CLI（ACP 协议），插件绝不读取、存储或代理你的 OAuth 凭证。

pref-codex-status-detail-ready = 官方 codex { $version } 已就绪，可直接在聊天输入框上方开启 Codex 模式。

pref-codex-status-detail-need-login = 已检测到 codex { $version }，完成 OpenAI / ChatGPT 账号登录后即可开始对话。

pref-codex-status-detail-not-installed = 未在本地检测到 codex CLI，可点击一键安装或复制下方官方命令在终端执行。

pref-codex-status-detail-checking = 正在检测本地 Codex CLI 与可用模型列表…

pref-codex-login = 登录 OpenAI 账号

pref-codex-default-model-desc = Codex 模式下默认选用的模型，也可随时在聊天框左下角切换。

pref-codex-reasoning-effort = 思考等级

pref-codex-reasoning-effort-desc = 控制 Codex 模型的推理深度（如 Low / Medium / High / XHigh / Max / Ultra），也可在聊天框模型下拉中快捷切换。

pref-codex-reasoning-effort-default = 跟随 CLI 默认

pref-codex-sandbox = 启用终端沙箱（workspace-write）

pref-codex-sandbox-desc = 限制终端与文件写入范围在独立会话工作目录内，防止意外改动其他系统文件。

pref-codex-enable-mcp-desc = 仅在 127.0.0.1 启动带随机令牌的本地 MCP 服务，让 Codex 读取当前论文、检索文献库与创建笔记。

pref-codex-binary-path = codex 可执行文件路径（可选）

pref-codex-binary-path-desc = 留空则自动探测 Homebrew、~/.local/bin 与 npm 全局安装路径。

pref-codex-footnote = 仅调用本机官方 Codex CLI（App Server 协议），插件绝不读取、存储或代理你的 OpenAI 凭证。

pref-about-tagline = 开源 Zotero 文献深度阅读与 AI 对话助手

pref-about-mark-tooltip =
    .title = 转动 PaperMind 徽记

pref-about-version-tooltip =
    .title = 查看 GitHub 发布说明与更新日志

pref-about-star = GitHub 点个星

pref-about-star-tooltip =
    .title = 在 GitHub 上为 PaperMind 点亮 Star 支持开源开发

pref-about-discussions = 社区讨论

pref-about-discussions-tooltip =
    .title = 加入 GitHub Discussions 交流使用心得与功能想法

pref-about-issues = 问题反馈

pref-about-issues-tooltip =
    .title = 在 GitHub Issues 提交 Bug 报告或功能建议
