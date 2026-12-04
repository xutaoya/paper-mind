pref-title = PaperMind Settings

pref-model = Model

pref-advanced-options = Advanced Options

pref-max-tokens = Max Tokens

pref-temperature = Temperature

pref-system-prompt = System Prompt

pref-extra-request-body = Extra Body

pref-model-extra-request-body = Model Extra Body

pref-extra-request-body-invalid = Extra request body must be a JSON object

pref-model-extra-request-body-invalid = Per-model extra request body must be an object whose values are JSON objects

pref-invalid-json = Invalid JSON

pref-providers = Providers

pref-add-provider = + Add Custom

pref-api-key = API Key

pref-base-url = Base URL

pref-show-key = Show

pref-hide-key = Hide

pref-refresh-models = Refresh

pref-test-connection = Test Connection

pref-delete-provider = Delete Provider

pref-active-provider = Active Provider

pref-current-provider = Current:

pref-testing = Testing...

pref-test-success = Connection successful!

pref-test-failed = Connection failed

pref-provider-not-ready = Provider not configured

pref-provider-configured = Configured

pref-provider-active = Active provider

pref-fetching-models = Fetching models...

pref-models-loaded = Loaded { $count } models

pref-fetch-models-failed = Failed to fetch models

pref-enter-provider-name = Enter provider name:

pref-model-list = Model List

pref-add-model = + Add Model

pref-enter-model-id = Enter model ID:

pref-model-custom = Custom

pref-model-speed-test = Speed

pref-model-speed-testing = Testing...

pref-model-speed-failed = Failed

pref-model-speed-result = { $latency }ms

pref-model-speed-unsupported = Speed test is not supported for this provider

pref-model-exists = Model already exists

pref-pdf-settings = PDF Settings

pref-pdf-parsing-settings = PDF & Parsing

pref-nav-aria-label =
    .aria-label = Settings sections

pref-nav-models = Models & API

pref-nav-pdf = PDF & Parsing

pref-nav-web-search = Web Search

pref-nav-ui = Interface

pref-nav-ai-tools = AI Tools

pref-nav-skills = Paper Skills

pref-nav-aisummary = AI Summary

pref-web-search-settings = Web Search

pref-use-exa-web-search = Enable Exa web search

pref-exa-api-key = Exa API Key

pref-exa-test = Test Connection

pref-exa-test-running = Testing Exa API key…

pref-exa-pane-title = Exa Search

pref-exa-pane-desc = When configured, local web_search prefers Exa for higher-quality web retrieval.

pref-api-apply-link = Get API Key

pref-ui-settings = Interface

pref-chat-ui-font-scale = Chat panel scale

pref-chat-ui-font-scale-desc = Adjust text, tables, and controls in the sidebar and floating chat window. Default is 100%; range is 80%–180%.

pref-upload-raw-pdf = Upload raw PDF on text extraction failure

pref-upload-raw-pdf-desc = When enabled, uploads original PDF to AI if text extraction fails. This may consume significantly more tokens.

pref-use-mineru-on-failure = Use MinerU when text extraction fails

pref-mineru-auto-cache-on-import = Automatically pre-parse imported PDFs with MinerU

pref-mineru-auto-cache-on-import-desc = Newly imported PDF attachments are queued in the background for MinerU parsing and cache storage. Requires a MinerU token.

pref-mineru-api-token = MinerU Token

pref-mineru-test = Test Connection

pref-mineru-test-running = Testing MinerU token…

pref-mineru-pane-title = MinerU Parsing

pref-mineru-pane-desc = Use the MinerU online API when local PDF text extraction fails. Expand the section below to manage the parse cache.

pref-mineru-cache-title = Manage MinerU Cache

pref-mineru-cache-library-root = My Library

pref-mineru-cache-tags-title = Tags

pref-mineru-cache-tags-summary = Tagged { $tagged }  Untagged { $untagged }

pref-mineru-cache-tags-empty = No tags in the current scope

pref-mineru-cache-tag-filter = Filter tags
    .placeholder = Filter tags

pref-mineru-cache-search = Search items
    .placeholder = Search items

pref-mineru-cache-summary = { $ready } / { $total }

pref-mineru-cache-start-all = Start All

pref-mineru-cache-start-selected = Parse Selected

pref-mineru-cache-start-selected-none = Select items to parse first

pref-mineru-cache-repair = Repair Cache

pref-mineru-cache-delete-all = Delete All Cache

pref-mineru-cache-refresh = Refresh

pref-mineru-cache-empty = No PDFs in the current scope

pref-mineru-cache-col-status = Status

pref-mineru-cache-col-title = Title

pref-mineru-cache-col-author = Author

pref-mineru-cache-col-year = Year

pref-mineru-cache-col-date-added = Date Added

pref-mineru-cache-delete-one = Delete

pref-mineru-cache-status-ready = Cached

pref-mineru-cache-status-failed = Failed

pref-mineru-cache-status-stale = Stale

pref-mineru-cache-status-missing = Missing

pref-mineru-cache-status-uncached = Not Parsed

pref-mineru-cache-repair-done = Removed { $count } invalid cache entries

pref-mineru-cache-delete-all-done = Deleted all MinerU cache entries

pref-mineru-cache-start-none = No PDFs need pre-parsing

pref-mineru-cache-start-progress = Parsing { $current } / { $total }: { $title }

pref-mineru-cache-start-done = Pre-parse finished: { $success } succeeded, { $failed } failed

pref-ai-tools-settings = AI Tools Settings

pref-agent-max-planning-iterations = Max planning iterations

pref-agent-max-planning-iterations-desc = Maximum planning iterations allowed inside a single agent response. On the final iteration, tool use is disabled and the model must synthesize a final answer.

pref-context-auto-compact-threshold = Context compression

pref-context-auto-compact-threshold-desc = Compresses conversation context when estimated input reaches the selected context-window budget. The trigger still reserves output tokens and the safety buffer.

pref-tool-permission-defaults = Default Approval Policy

pref-tool-permission-defaults-desc = Controls the default behavior for risky tool classes. Read-only tools remain auto-allowed.

pref-tool-permission-network = Network tools

pref-tool-permission-write = Write tools

pref-tool-permission-memory = Memory tools

pref-tool-permission-high-cost = High-cost tools

pref-paper-skills-settings = Paper Skills

pref-paper-skills-desc = Add or override local skills under paper-chat/skills/<slug>/SKILL.md in the data directory. Click Reload Skills after editing to refresh them.

pref-paper-skills-open-folder = Open Skills Folder

pref-paper-skills-reload = Reload Skills

pref-paper-skills-reloaded = Reloaded { $count } skills

pref-paper-skills-open-failed = Failed to open skills folder

pref-paper-skills-reload-failed = Failed to reload skills

pref-aisummary-settings = AI Summary

pref-aisummary-auto-generate-on-item-add =
    .label = Automatically generate AI summaries for newly added papers

pref-aisummary-template = Template

pref-aisummary-include-annotations =
    .label = Include user highlights and notes

pref-aisummary-run-now = Generate Summaries

pref-aisummary-desc = Generate AI summaries for unprocessed papers in your library (up to 10 per run).

pref-embedding-status-gemini = Using Gemini Embedding (Free)

pref-embedding-status-ollama = Using Ollama Local Embedding

pref-embedding-status-openai = Using OpenAI Embedding

pref-embedding-unavailable-ollama = Ollama is running but no embedding model installed. Run: ollama pull nomic-embed-text

pref-embedding-unavailable-none = No embedding service available. Configure Gemini or OpenAI API Key in Settings.


pref-nav-external-agents = External Agents

pref-external-agents-desc = Connect local official CLI agents in an isolated sandbox with local 127.0.0.1 MCP access to your Zotero library.

pref-external-agents-tabs-aria =
    .aria-label = External agent switcher

pref-nav-antigravity = Antigravity

pref-nav-codex = Codex

pref-antigravity-desc = Run the official Antigravity CLI via ACP in an isolated sandbox, connected to your Zotero library through a local 127.0.0.1 MCP server.

pref-antigravity-status-label = Environment Status

pref-antigravity-status-checking = Checking…

pref-antigravity-status-ready = Ready (agy { $version })

pref-antigravity-status-not-installed = Antigravity CLI not installed

pref-antigravity-status-need-login = Installed (agy { $version }), sign-in required

pref-antigravity-status-error = Check failed: { $error }

pref-antigravity-status-badge-ready = Ready

pref-antigravity-status-badge-need-login = Sign-in required

pref-antigravity-status-badge-not-installed = Not installed

pref-antigravity-status-badge-error = Check failed

pref-antigravity-status-detail-ready = Official agy { $version } is ready. Enable Antigravity directly from the chat composer bar.

pref-antigravity-status-detail-need-login = Detected agy { $version }. Sign in with your Google account to start chatting.

pref-antigravity-status-detail-not-installed = Local agy CLI not detected. Install with one click or copy the official command below.

pref-antigravity-status-detail-checking = Checking local Antigravity CLI and available models…

pref-antigravity-meta-path = CLI Path

pref-antigravity-meta-models = Models

pref-antigravity-meta-models-count = { $count } available

pref-antigravity-meta-protocol = Protocol

pref-antigravity-install = Install CLI

pref-antigravity-login = Sign in with Google

pref-antigravity-update = Check Updates

pref-antigravity-updating = Checking…

pref-antigravity-update-already-latest = Already on the latest version ({ $version }).

pref-antigravity-update-success = Updated to the latest version ({ $version }).

pref-antigravity-update-failed = Update check failed: { $error }

pref-antigravity-recheck = Re-check

pref-antigravity-rechecking = Checking…

pref-antigravity-copy-cmd = Copy Official Command

pref-antigravity-copy-short = Copy

pref-antigravity-copied-short = Copied

pref-antigravity-clear-logs = Clear

pref-antigravity-clear-path = Auto-detect

pref-antigravity-section-runtime = Runtime & Model

pref-antigravity-recommended = Recommended

pref-antigravity-binary-path = Custom agy binary path (optional)

pref-antigravity-binary-path-desc = Leave blank to auto-detect ~/.local/bin/agy and Homebrew paths.

pref-antigravity-default-model = Default Model

pref-antigravity-default-model-desc = Model selected by default in Antigravity mode. You can switch models anytime from the chat composer.

pref-antigravity-sandbox = Enable terminal sandbox (--sandbox)

pref-antigravity-sandbox-desc = Restricts terminal/filesystem access and always uses an isolated per-session workspace directory.

pref-antigravity-enable-mcp = Enable local Zotero MCP tools

pref-antigravity-enable-mcp-desc = Starts a loopback-only (127.0.0.1) MCP server with an ephemeral bearer token so Antigravity can read papers, search your library, and create notes.

pref-antigravity-logs = Installer & CLI Logs

pref-antigravity-footnote = Runs only your local official Antigravity CLI via ACP. PaperMind never reads, stores, or proxies OAuth credentials.

pref-codex-status-detail-ready = Official codex { $version } is ready. Enable Codex directly from the chat composer bar.

pref-codex-status-detail-need-login = Detected codex { $version }. Sign in with your OpenAI / ChatGPT account to start chatting.

pref-codex-status-detail-not-installed = Local codex CLI not detected. Install with one click or copy the official command below.

pref-codex-status-detail-checking = Checking local Codex CLI and available models…

pref-codex-login = Sign in with OpenAI

pref-codex-default-model-desc = Model selected by default in Codex mode. You can switch models anytime from the chat composer.

pref-codex-reasoning-effort = Reasoning Effort

pref-codex-reasoning-effort-desc = Controls reasoning depth for Codex models (e.g. Low / Medium / High / XHigh / Max / Ultra). Also switchable from the composer model menu.

pref-codex-reasoning-effort-default = Follow CLI default

pref-codex-sandbox = Enable terminal sandbox (workspace-write)

pref-codex-sandbox-desc = Restricts terminal and file writes to an isolated per-session workspace directory.

pref-codex-enable-mcp-desc = Starts a loopback-only (127.0.0.1) MCP server with an ephemeral bearer token so Codex can read papers, search your library, and create notes.

pref-codex-binary-path = Custom codex binary path (optional)

pref-codex-binary-path-desc = Leave blank to auto-detect Homebrew, ~/.local/bin, and global npm paths.

pref-codex-footnote = Runs only your local official Codex CLI via App Server. PaperMind never reads, stores, or proxies OpenAI credentials.

pref-about-tagline = Open-source AI reading companion for Zotero

pref-about-mark-tooltip =
    .title = Rotate the PaperMind emblem

pref-about-version-tooltip =
    .title = View GitHub releases and changelog

pref-about-star = Star on GitHub

pref-about-star-tooltip =
    .title = Support PaperMind with a star on GitHub

pref-about-discussions = Discussions

pref-about-discussions-tooltip =
    .title = Join community discussions and share ideas on GitHub

pref-about-issues = Report Issue

pref-about-issues-tooltip =
    .title = Report a bug or request a feature on GitHub Issues
