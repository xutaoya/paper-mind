/**
 * MarkdownRenderer - Convert markdown to DOM elements (XHTML-safe)
 */

import MarkdownIt from "markdown-it";
import {
  containsInlineMathDelimiters,
  extractMathMLMarkup,
  findDisplayMathClosingDelimiter,
  normalizeBlockquoteListIndentation,
  normalizeEmphasisDelimiters,
  normalizeMathContent,
  parseMathMLMarkup,
  preserveStrongEmphasisAsHtml,
  repairIncompleteInlineMath,
} from "../../../utils/chatMathMarkdown";
import hljs from "highlight.js";
import katex from "katex";
import {
  createAbortController,
  raceWithAbort,
  type ManagedAbortController,
} from "../../../utils/abort";
import { chatColors } from "../../../utils/colors";
import { getString } from "../../../utils/locale";
import { HTML_NS } from "./types";
import { createUiChevron, setUiChevronExpanded } from "./UiChevron";
import { isDarkMode, getCurrentTheme } from "./ChatPanelTheme";
import { renderEvidenceExcerpt } from "./EvidenceExcerpt";
import { PdfEvidencePreviewError } from "./PdfEvidencePreview";
import { setupEvidencePreviewZoom } from "./EvidencePreviewZoom";
import {
  bindMathEquationReferences,
  getMathEquationNumbers,
} from "./MathFormulaPreview";
import type { EvidenceRecord } from "../../../types/evidence";
import type { PresentationToolCardArtifact } from "../../../types/chat";
import type { PresentationCardProgress } from "../../presentation/contracts";
import {
  EvidenceReferenceIndex,
  parseEvidenceRefAttributeBody,
} from "../../chat/evidence";
import { isTerminalPresentationArtifact } from "../../chat/presentation-artifacts";
import {
  getToolCallCardExpandKey,
  getToolCallGroupExpandKey,
  isToolCallGroupExpanded,
  setToolCallGroupExpanded,
} from "./ToolCallGroupExpandState";
import { AGENT_MAX_PLANNING_ITERATIONS_SETTINGS_HREF } from "../../../utils/internalLinks";
import { openAgentMaxPlanningIterationsSettings } from "../../preferences/navigation";
import {
  buildPresentationProgressCardElement,
  parsePresentationCardProgress,
  type PresentationProgressCancelAction,
  type PresentationProgressResumeAction,
} from "./PresentationProgressCard";
import {
  createSearchActivityElement,
  isSearchToolName,
} from "./SearchActivityElement";

const SVG_NS = "http://www.w3.org/2000/svg";
const SAFE_EXTERNAL_MARKDOWN_PROTOCOLS = new Set([
  "http:",
  "https:",
  "mailto:",
]);

function resolveSafeExternalMarkdownHref(
  rawHref: string | null,
): string | null {
  const trimmed = (rawHref || "").trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (!SAFE_EXTERNAL_MARKDOWN_PROTOCOLS.has(parsed.protocol)) {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

function openExternalMarkdownHref(href: string): void {
  if (typeof Zotero !== "undefined" && typeof Zotero.launchURL === "function") {
    Zotero.launchURL(href);
  }
}

// Initialize markdown-it with XHTML output
const md = new MarkdownIt({
  html: true,
  breaks: true,
  xhtmlOut: true,
  typographer: true,
  linkify: true,
}).disable("replacements");

function evidenceRefPlugin(mdInstance: MarkdownIt) {
  mdInstance.inline.ruler.before(
    "html_inline",
    "evidence_ref",
    (state, silent) => {
      if (state.src.charCodeAt(state.pos) !== 0x3c /* < */) return false;
      const remaining = state.src.slice(state.pos, state.posMax);
      const match = remaining.match(/^<evidence-ref\b([^>]*?)\s*\/>/i);
      if (!match) return false;
      const ids = parseEvidenceRefAttributeBody(match[1]);
      if (!silent) {
        const token = state.push("evidence_ref", "", 0);
        token.meta = { ids };
      }
      state.pos += match[0].length;
      return true;
    },
  );
}

function countUnescapedDoubleDollars(line: string): number {
  let count = 0;
  let inCode = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "`") {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    if (line[i] === "$" && line[i + 1] === "$") {
      let backslashes = 0;
      for (let b = i - 1; b >= 0 && line[b] === "\\"; b--) {
        backslashes++;
      }
      if (backslashes % 2 === 0) {
        count++;
        i++; // consume both $ characters
      }
    }
  }
  return count;
}

function hasUnclosedDisplayMathInPrecedingLines(
  src: string,
  bMarks: number[],
  tShift: number[],
  eMarks: number[],
  startLine: number,
): boolean {
  let doubleDollarCount = 0;
  for (let lineIdx = startLine - 1; lineIdx >= 0; lineIdx--) {
    const lineStart = bMarks[lineIdx] + tShift[lineIdx];
    const lineEnd = eMarks[lineIdx];
    const line = src.slice(lineStart, lineEnd);
    if (!line.trim()) {
      break;
    }
    doubleDollarCount += countUnescapedDoubleDollars(line);
  }
  return doubleDollarCount % 2 === 1;
}

/**
 * Markdown-it plugin for math expressions ($...$ and $$...$$)
 */
function mathPlugin(mdInstance: MarkdownIt) {
  // Inline math: $...$ and $$...$$
  mdInstance.inline.ruler.after("escape", "math_inline", (state, silent) => {
    const src = state.src;
    const pos = state.pos;

    if (src.charCodeAt(pos) !== 0x24 /* $ */) return false;

    // Determine delimiter: $$ or $
    const isDouble = pos + 1 < state.posMax && src.charCodeAt(pos + 1) === 0x24;
    const delimLen = isDouble ? 2 : 1;

    // Find closing delimiter
    let end = pos + delimLen;
    while (end <= state.posMax - delimLen) {
      if (src.charCodeAt(end) === 0x24) {
        // Count preceding backslashes for escape detection:
        // odd = escaped $, even = real closing $
        let backslashCount = 0;
        let bsPos = end - 1;
        while (bsPos >= pos + delimLen && src.charCodeAt(bsPos) === 0x5c) {
          backslashCount++;
          bsPos--;
        }
        if (backslashCount % 2 !== 0) {
          end++;
          continue;
        }

        if (isDouble) {
          // Need two consecutive $ for closing $$
          if (end + 1 < state.posMax && src.charCodeAt(end + 1) === 0x24) {
            break;
          }
          // Single $ inside $$...$$ content, skip
          end++;
          continue;
        } else {
          break;
        }
      }
      end++;
    }

    // Verify closing delimiter was found
    if (isDouble) {
      if (end > state.posMax - delimLen || src.charCodeAt(end + 1) !== 0x24) {
        return false;
      }
    } else {
      if (end >= state.posMax) return false;
    }

    const content = src.slice(pos + delimLen, end);
    if (!content.trim()) return false;

    if (!silent) {
      const token = state.push("math_inline", "math", 0);
      token.content = content;
      token.markup = isDouble ? "$$" : "$";
    }

    state.pos = end + delimLen;
    return true;
  });

  // Block math: $$...$$
  mdInstance.block.ruler.after(
    "blockquote",
    "math_block",
    (state, startLine, endLine, silent) => {
      if (state.sCount[startLine] - state.blkIndent >= 4) return false;
      const startPos = state.bMarks[startLine] + state.tShift[startLine];
      const maxPos = state.eMarks[startLine];

      if (startPos + 2 > maxPos) return false;
      if (
        state.src.charCodeAt(startPos) !== 0x24 ||
        state.src.charCodeAt(startPos + 1) !== 0x24
      ) {
        return false;
      }
      if (
        silent &&
        hasUnclosedDisplayMathInPrecedingLines(
          state.src,
          state.bMarks,
          state.tShift,
          state.eMarks,
          startLine,
        )
      ) {
        return false;
      }

      const lines: string[] = [];
      let closingLine = startLine;
      let trailing = "";
      let found = false;
      for (; closingLine < endLine; closingLine++) {
        const lineStart =
          closingLine === startLine
            ? startPos + 2
            : state.bMarks[closingLine] + state.tShift[closingLine];
        const line = state.src.slice(lineStart, state.eMarks[closingLine]);
        const closingOffset = findDisplayMathClosingDelimiter(line);
        if (closingOffset >= 0) {
          lines.push(line.slice(0, closingOffset));
          trailing = line.slice(closingOffset + 2).trim();
          found = true;
          break;
        }
        lines.push(line);
      }
      const content = lines.join("\n").trim();
      if (!found || !content) return false;
      if (silent) return true;

      const token = state.push("math_block", "math", 0);
      token.content = content;
      token.markup = "$$";
      token.map = [startLine, closingLine + 1];
      if (trailing) {
        const paragraph = state.push("paragraph_open", "p", 1);
        paragraph.map = [closingLine, closingLine + 1];
        const inline = state.push("inline", "", 0);
        inline.content = trailing;
        inline.children = [];
        state.push("paragraph_close", "p", -1);
      }
      state.line = closingLine + 1;
      return true;
    },
    { alt: ["paragraph", "reference", "blockquote", "list"] },
  );
}

md.use(evidenceRefPlugin);
md.use(mathPlugin);

/**
 * Tool call card styles
 */
const toolCallStyles = {
  light: {
    cardBg: "rgba(15, 23, 42, 0.04)",
    cardBorder: "rgba(15, 23, 42, 0.1)",
    nameBg: "transparent",
    nameText: "#3f3f46",
    argsText: "#71717a",
    statusCalling: "#ca8a04",
    statusDone: "#16a34a",
    statusError: "#dc2626",
    resultBg: "rgba(255, 255, 255, 0.72)",
    resultText: "#52525b",
    headerHover: "rgba(15, 23, 42, 0.06)",
  },
  dark: {
    cardBg: "rgba(255, 255, 255, 0.05)",
    cardBorder: "rgba(255, 255, 255, 0.1)",
    nameBg: "transparent",
    nameText: "#e4e4e7",
    argsText: "#a1a1aa",
    statusCalling: "#eab308",
    statusDone: "#22c55e",
    statusError: "#ef4444",
    resultBg: "rgba(0, 0, 0, 0.28)",
    resultText: "#a1a1aa",
    headerHover: "rgba(255, 255, 255, 0.08)",
  },
};

type ToolCallCardStatus = "calling" | "completed" | "error";

export interface ParsedToolCallEntry {
  status: ToolCallCardStatus;
  expandKey?: string;
  toolName: string;
  toolArgs?: string;
  statusText: string;
  toolResult?: string;
  presentationProgress?: PresentationCardProgress;
}

type ToolCallCardData = ParsedToolCallEntry;

type ToolCallFragment =
  | {
      kind: "markdown";
      content: string;
    }
  | {
      kind: "tool";
      entry: ToolCallCardData;
    };

type SourceGroupType =
  | "paper"
  | "item"
  | "note"
  | "annotation"
  | "web"
  | "collection"
  | "library"
  | "memory";

type SourceGroupFragment =
  | {
      kind: "markdown";
      content: string;
    }
  | {
      kind: "source-group";
      label: string;
      type: string;
      key?: string;
      url?: string;
      page?: number;
      content: string;
    };

const sourceGroupStyles = {
  light: {
    cardBg: "#ffffff",
    cardBorder: "#e4e5e8",
    headerBg: "#f7f8fa",
    labelText: "#25272b",
    bodyText: "#525866",
    mutedText: "#787e89",
  },
  dark: {
    cardBg: "#1f1f1f",
    cardBorder: "#313131",
    headerBg: "#272727",
    labelText: "#e5e7eb",
    bodyText: "#b5bac4",
    mutedText: "#a0a4ad",
  },
};

interface ActiveEvidencePopover {
  card: HTMLElement;
  citation: HTMLElement;
}

const activeEvidencePopoverByDocument = new WeakMap<
  Document,
  ActiveEvidencePopover
>();
const evidencePopoverListenersInstalled = new WeakSet<Document>();
const evidencePreviewControllers = new WeakMap<
  HTMLElement,
  ManagedAbortController
>();

function closeActiveEvidencePopover(doc: Document, restoreFocus = false): void {
  const active = activeEvidencePopoverByDocument.get(doc);
  if (!active) return;
  evidencePreviewControllers.get(active.card)?.abort();
  active.citation.setAttribute("aria-expanded", "false");
  active.card.style.display = "none";
  if (active.card.parentNode?.removeChild) {
    active.card.parentNode.removeChild(active.card);
  }
  activeEvidencePopoverByDocument.delete(doc);
  if (restoreFocus) active.citation.focus?.({ preventScroll: true });
}

function isNodeInside(
  container: HTMLElement,
  target: EventTarget | null,
): boolean {
  return (
    !!target &&
    typeof (target as Node).nodeType === "number" &&
    container.contains(target as Node)
  );
}

function ensureEvidencePopoverDismissListeners(doc: Document): void {
  if (evidencePopoverListenersInstalled.has(doc)) return;
  evidencePopoverListenersInstalled.add(doc);
  if (typeof doc.addEventListener !== "function") return;
  doc.addEventListener(
    "pointerdown",
    (event) => {
      const active = activeEvidencePopoverByDocument.get(doc);
      if (
        !active ||
        isNodeInside(active.card, event.target) ||
        isNodeInside(active.citation, event.target)
      ) {
        return;
      }
      closeActiveEvidencePopover(doc);
    },
    true,
  );
  doc.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape" || !activeEvidencePopoverByDocument.has(doc))
        return;
      event.preventDefault();
      event.stopPropagation();
      closeActiveEvidencePopover(doc, true);
    },
    true,
  );
  doc.addEventListener(
    "scroll",
    (event) => {
      const active = activeEvidencePopoverByDocument.get(doc);
      if (active && isNodeInside(active.card, event.target)) return;
      closeActiveEvidencePopover(doc);
    },
    true,
  );
  doc.defaultView?.addEventListener("resize", () =>
    closeActiveEvidencePopover(doc),
  );
}

function positionEvidencePopover(
  doc: Document,
  citation: HTMLElement,
  card: HTMLElement,
): void {
  const view = doc.defaultView;
  if (!view) return;

  const margin = 12;
  const gap = 6;
  const viewportWidth = Math.max(
    1,
    view.innerWidth || doc.documentElement.clientWidth,
  );
  const viewportHeight = Math.max(
    1,
    view.innerHeight || doc.documentElement.clientHeight,
  );
  const width = Math.min(400, Math.max(1, viewportWidth - margin * 2));
  card.style.width = `${width}px`;
  card.style.maxWidth = `${width}px`;
  card.style.maxHeight = `${Math.max(1, Math.min(460, Math.round(viewportHeight * 0.65), viewportHeight - margin * 2))}px`;
  card.style.visibility = "hidden";
  card.style.display = "flex";

  const anchorRect = citation.getBoundingClientRect();
  const cardRect = card.getBoundingClientRect();
  const left = Math.min(
    Math.max(margin, anchorRect.left),
    Math.max(margin, viewportWidth - margin - cardRect.width),
  );
  const belowTop = anchorRect.bottom + gap;
  const aboveTop = anchorRect.top - cardRect.height - gap;
  const top =
    belowTop + cardRect.height <= viewportHeight - margin
      ? belowTop
      : aboveTop >= margin
        ? aboveTop
        : Math.max(
            margin,
            Math.min(belowTop, viewportHeight - margin - cardRect.height),
          );

  card.style.left = `${Math.round(left)}px`;
  card.style.top = `${Math.round(top)}px`;
  card.style.visibility = "visible";
}

const pendingCode = Symbol("pending code");
const renderEvidenceIndex = Symbol("validated evidence");
const emptyEvidenceIndex = new EvidenceReferenceIndex();

function withRenderEvidence(
  options: MarkdownRenderOptions,
): MarkdownRenderOptions {
  if (!options.evidenceRecords?.length || options[renderEvidenceIndex])
    return options;
  return {
    ...options,
    [renderEvidenceIndex]: new EvidenceReferenceIndex(options.evidenceRecords),
  };
}

export interface MarkdownRenderOptions {
  [pendingCode]?: MarkdownToken;
  [renderEvidenceIndex]?: EvidenceReferenceIndex;
  /** Enable the trusted app-authored max-iterations settings action. */
  enableAgentMaxPlanningIterationsSettingsLink?: boolean;
  /** Project an unfinished PPT card into a terminal UI state. */
  presentationInterruption?: {
    endedAt: number;
  };
  /** App-owned action for starting a new PPT attempt after interruption. */
  presentationResumeAction?: PresentationProgressResumeAction;
  /** App-owned action for stopping the active PPT turn. */
  presentationCancelAction?: PresentationProgressCancelAction;
  /**
   * Local IDs of presentation tool calls that are live in the current turn.
   * A cancel button is never projected from assistant-authored markup alone.
   */
  presentationActiveToolCallIds?: ReadonlySet<string>;
  presentationArtifactAction?: {
    openLabel: string;
    draftLabel: string;
    onOpen: (artifact: PresentationToolCardArtifact) => void | Promise<void>;
    onError?: (error: Error) => void;
  };
  /** Trusted app-owned artifacts keyed by the producing tool call ID. */
  presentationArtifacts?: ReadonlyMap<string, PresentationToolCardArtifact>;
  /** Restrict local preview images to app-owned presentation directories. */
  isTrustedPresentationPreviewPath?: (path: string) => boolean;
  blockquoteAction?: {
    label: string;
    title: string;
    onClick: (
      quoteText: string,
      sourceGroup?: SourceGroupActionContext,
    ) => void | Promise<void>;
  };
  sourceGroupAction?: {
    getTitle: (group: SourceGroupActionContext) => string | null;
    onClick: (group: SourceGroupActionContext) => void | Promise<void>;
    onError?: (error: Error) => void;
  };
  evidenceRecords?: EvidenceRecord[];
  evidenceAction?: {
    citationTitle: string;
    viewSourceLabel: string;
    loadPagePreview?: (
      record: EvidenceRecord,
      signal?: AbortSignal,
    ) => Promise<string | null>;
    onClick: (record: EvidenceRecord) => void | Promise<void>;
    onError?: (error: Error) => void;
  };
  /** Hide tool-call cards; render them in Agent Activity instead. */
  suppressToolCallCards?: boolean;
  /** Hide source citation cards until the assistant message finishes streaming. */
  suppressSourceGroupCards?: boolean;
  sourceGroupContext?: SourceGroupActionContext;
}

export interface SourceGroupActionContext {
  label: string;
  type: string;
  key?: string;
  url?: string;
  page?: number;
  content: string;
}

/**
 * Unescape XML entities back to original characters
 * This reverses the escaping done in ChatManager.formatToolCallCard
 */
function unescapeXml(str: string): string {
  return str
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

function truncateInlineText(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, Math.max(0, maxLength - 3))}...`;
}

function summarizeToolCardText(text: string): string {
  const firstLine = text
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) {
    return "";
  }

  return truncateInlineText(
    firstLine
      .replace(/^Error:\s*/i, "")
      .replace(/\s+/g, " ")
      .trim(),
    120,
  );
}

function getToolCardStatusColor(
  colors: typeof toolCallStyles.light,
  status: ToolCallCardStatus,
): string {
  return status === "calling"
    ? colors.statusCalling
    : status === "completed"
      ? colors.statusDone
      : colors.statusError;
}

function normalizeToolCallName(toolName: string): string {
  return unescapeXml(toolName)
    .trim()
    .replace(/^[^A-Za-z0-9_-]+/u, "");
}

export function formatToolDisplayLabel(toolName: string): string {
  const normalized = normalizeToolCallName(toolName);
  if (!normalized) {
    return "";
  }

  const labelKey = `tool-label-${normalized.replace(/_/g, "-")}`;
  const localized = getString(labelKey);
  if (localized !== `paperchat-${labelKey}`) {
    return localized;
  }

  return normalized
    .split("_")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function buildToolCallStatusDot(
  doc: Document,
  colors: typeof toolCallStyles.light,
  status: ToolCallCardStatus,
): HTMLElement {
  const dot = doc.createElementNS(HTML_NS, "span") as HTMLElement;
  dot.className =
    status === "calling"
      ? "paperchat-tool-call-dot is-calling"
      : "paperchat-tool-call-dot";
  dot.style.width = "6px";
  dot.style.height = "6px";
  dot.style.borderRadius = "50%";
  dot.style.flexShrink = "0";
  dot.style.background = getToolCardStatusColor(colors, status);
  return dot;
}

export function stripIncompleteTrailingToolCall(content: string): string {
  const lastOpen = content.lastIndexOf("<tool-call");
  if (lastOpen === -1) {
    return content;
  }

  const lastClose = content.lastIndexOf("</tool-call>");
  if (lastClose >= lastOpen) {
    return content;
  }

  return content.slice(0, lastOpen);
}

export function stripToolCallMarkupFromContent(content: string): string {
  const fragments = parseToolCallFragments(content);
  if (fragments.length === 1 && fragments[0].kind === "markdown") {
    return fragments[0].content;
  }
  return fragments
    .filter(
      (fragment): fragment is Extract<ToolCallFragment, { kind: "markdown" }> =>
        fragment.kind === "markdown",
    )
    .map((fragment) => fragment.content)
    .join("")
    .trim();
}

/** Markdown answer text outside tool-call / source-group blocks (for stream UI). */
export function getAssistantVisibleAnswerMarkdown(content: string): string {
  const withoutTools = stripToolCallMarkupFromContent(
    stripIncompleteTrailingToolCall(content),
  );
  return stripSourceGroupMarkup(withoutTools).trim();
}

export function assistantContentHasVisibleAnswer(content: string): boolean {
  return getAssistantVisibleAnswerMarkdown(content).length > 0;
}

export function messageHasAgentActivityContent(
  reasoning: string | undefined,
  content: string,
  isStreaming: boolean,
  reasoningTokens?: number,
): boolean {
  if (reasoning?.trim()) {
    return true;
  }
  if (content.includes("<tool-call")) {
    return true;
  }
  if (
    typeof reasoningTokens === "number" &&
    Number.isFinite(reasoningTokens) &&
    reasoningTokens > 0
  ) {
    return true;
  }
  return isStreaming;
}

export function isPresentationToolCallEntry(
  entry: ParsedToolCallEntry,
): boolean {
  const normalized = normalizeToolCallName(entry.toolName);
  return normalized === "presentation" || Boolean(entry.presentationProgress);
}

export function parseToolCallFragments(content: string): ToolCallFragment[] {
  const stableContent = stripIncompleteTrailingToolCall(content);
  const toolCallRegex =
    /<tool-call status="(calling|completed|error)"(?: expand-key="([^"]*)")?(?: presentation-phase="([^"]*)" presentation-stage="([^"]*)" presentation-message="([^"]*)" presentation-started-at="(\d+)" presentation-stage-started-at="(\d+)" presentation-updated-at="(\d+)")?>\s*<tool-name>([^<]*)<\/tool-name>\s*(?:<tool-args>([^<]*)<\/tool-args>\s*)?<tool-status>([^<]*)<\/tool-status>\s*(?:<tool-result>([^<]*)<\/tool-result>\s*)?(?:<presentation-artifact([^>]*)>\s*([\s\S]*?)<\/presentation-artifact>\s*)?<\/tool-call>/g;

  const fragments: ToolCallFragment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = toolCallRegex.exec(stableContent)) !== null) {
    if (match.index > lastIndex) {
      const markdownBefore = stableContent.slice(lastIndex, match.index);
      if (markdownBefore.trim()) {
        fragments.push({
          kind: "markdown",
          content: markdownBefore,
        });
      }
    }

    const [
      ,
      status,
      expandKey,
      presentationPhase,
      presentationStage,
      presentationMessage,
      presentationStartedAt,
      presentationStageStartedAt,
      presentationUpdatedAt,
      toolName,
      toolArgs,
      statusText,
      toolResult,
    ] = match;

    fragments.push({
      kind: "tool",
      entry: {
        status: status as ToolCallCardStatus,
        expandKey,
        toolName,
        toolArgs: toolArgs ? unescapeXml(toolArgs) : undefined,
        statusText: statusText ? unescapeXml(statusText) : statusText,
        toolResult: toolResult ? unescapeXml(toolResult) : undefined,
        presentationProgress: parsePresentationCardProgress(
          presentationPhase,
          presentationStage,
          unescapeXml(presentationMessage || ""),
          presentationStartedAt,
          presentationStageStartedAt,
          presentationUpdatedAt,
        ),
      },
    });

    lastIndex = match.index + match[0].length;
  }

  if (fragments.length === 0) {
    return [{ kind: "markdown", content: stableContent }];
  }

  if (lastIndex < stableContent.length) {
    const trailingMarkdown = stableContent.slice(lastIndex);
    if (trailingMarkdown.trim()) {
      fragments.push({
        kind: "markdown",
        content: trailingMarkdown,
      });
    }
  }

  return fragments;
}

function buildToolCallCardElement(
  doc: Document,
  entry: ToolCallCardData,
  expandStateKey: string | null = null,
  presentationArtifact?: PresentationToolCardArtifact,
  options: MarkdownRenderOptions = {},
): HTMLElement {
  const presentationToolCallId = entry.expandKey
    ? unescapeXml(entry.expandKey)
    : undefined;
  const trustedPresentationArtifact = presentationToolCallId
    ? presentationArtifact &&
      (presentationArtifact.localId || presentationArtifact.toolCallId) ===
        presentationToolCallId
    : false;
  const normalizedToolName = normalizeToolCallName(entry.toolName);
  if (isSearchToolName(normalizedToolName)) {
    return createSearchActivityElement(
      doc,
      getCurrentTheme(),
      entry,
      entry.expandKey || normalizedToolName,
      entry.status === "calling" ? "active" : "complete",
    );
  }
  const presentationIsTerminal = Boolean(
    presentationArtifact &&
    trustedPresentationArtifact &&
    isTerminalPresentationArtifact(presentationArtifact),
  );
  const presentationWasInterrupted =
    entry.status === "calling" &&
    options.presentationInterruption !== undefined &&
    !presentationIsTerminal;
  const isTrustedPresentationCard =
    normalizedToolName === "presentation" && trustedPresentationArtifact;
  const interruptedAt = Math.max(
    1,
    options.presentationInterruption?.endedAt || 1,
  );
  const presentationProgress =
    entry.presentationProgress ||
    (presentationWasInterrupted && isTrustedPresentationCard
      ? ({
          phase: "analyzing",
          stage: "preparing",
          message: "",
          startedAt: interruptedAt,
          stageStartedAt: interruptedAt,
          updatedAt: interruptedAt,
        } satisfies PresentationCardProgress)
      : undefined);
  if (presentationProgress) {
    const canCancelPresentation =
      isTrustedPresentationCard &&
      !presentationIsTerminal &&
      options.presentationActiveToolCallIds?.has(presentationToolCallId!);
    const canResumePresentation =
      presentationWasInterrupted && isTrustedPresentationCard;
    return buildPresentationProgressCardElement(
      doc,
      {
        status: presentationIsTerminal
          ? "completed"
          : presentationWasInterrupted
            ? "interrupted"
            : entry.status,
        progress: presentationProgress,
        errorText: unescapeXml(entry.toolResult || entry.statusText || ""),
        interruptedAt: options.presentationInterruption?.endedAt,
        resumeAction: canResumePresentation
          ? options.presentationResumeAction
          : undefined,
        cancelAction: canCancelPresentation
          ? options.presentationCancelAction
          : undefined,
      },
      presentationArtifact &&
        hasRenderablePresentationArtifact(presentationArtifact)
        ? buildPresentationArtifactElement(
            doc,
            presentationArtifact,
            options,
            true,
          )
        : undefined,
    );
  }
  const dark = isDarkMode();
  const colors = dark ? toolCallStyles.dark : toolCallStyles.light;
  const { status, toolName, toolArgs, statusText, toolResult } = entry;
  const isError = status === "error";
  const hasDetails = Boolean(toolArgs || toolResult);
  const isCompleted = status === "completed";
  const canToggle =
    hasDetails && (isCompleted || isError || Boolean(toolResult));
  const summaryText =
    isError || (status === "calling" && toolResult)
      ? summarizeToolCardText(unescapeXml(toolResult || statusText || ""))
      : "";

  const card = doc.createElementNS(HTML_NS, "div") as HTMLElement;
  card.className = "paperchat-tool-call-card";
  card.setAttribute("data-tool-call-card", "true");
  card.setAttribute("data-tool-status", status);
  card.style.display = "inline-flex";
  card.style.flexDirection = "column";
  card.style.maxWidth = "100%";
  card.style.margin = isError ? "4px 0" : "3px 0";
  card.style.border = `1px solid ${isError ? colors.statusError + "55" : colors.cardBorder}`;
  card.style.borderRadius = "10px";
  card.style.background = colors.cardBg;
  card.style.overflow = "hidden";
  card.style.fontFamily =
    '-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif';
  card.style.fontSize = "12px";
  card.style.lineHeight = "1.35";

  const header = doc.createElementNS(HTML_NS, "div") as HTMLElement;
  header.className = "paperchat-tool-call-header";
  header.style.display = "inline-flex";
  header.style.alignItems = "center";
  header.style.padding = "5px 10px";
  header.style.gap = "7px";
  header.style.minWidth = "0";
  header.style.maxWidth = "100%";
  if (canToggle) {
    header.style.cursor = "pointer";
    header.style.userSelect = "none";
  }

  header.appendChild(buildToolCallStatusDot(doc, colors, status));

  const textGroup = doc.createElementNS(HTML_NS, "div") as HTMLElement;
  textGroup.style.display = "flex";
  textGroup.style.flexDirection = "column";
  textGroup.style.minWidth = "0";
  textGroup.style.flex = "1";
  textGroup.style.gap = "1px";

  const nameEl = doc.createElementNS(HTML_NS, "span") as HTMLElement;
  nameEl.style.fontWeight = "500";
  nameEl.style.color = colors.nameText;
  nameEl.style.minWidth = "0";
  nameEl.style.overflow = "hidden";
  nameEl.style.textOverflow = "ellipsis";
  nameEl.style.whiteSpace = "nowrap";
  nameEl.textContent = formatToolDisplayLabel(toolName || "");
  textGroup.appendChild(nameEl);

  if (summaryText) {
    const summaryEl = doc.createElementNS(HTML_NS, "div") as HTMLElement;
    if (status === "calling") {
      summaryEl.setAttribute("data-tool-progress", "true");
    }
    summaryEl.style.fontSize = "11px";
    summaryEl.style.color = colors.argsText;
    summaryEl.style.minWidth = "0";
    summaryEl.style.overflow = "hidden";
    summaryEl.style.textOverflow = "ellipsis";
    summaryEl.style.whiteSpace = "nowrap";
    summaryEl.textContent = summaryText;
    textGroup.appendChild(summaryEl);
  }
  header.appendChild(textGroup);

  if (status === "calling" || isError) {
    const statusEl = doc.createElementNS(HTML_NS, "span") as HTMLElement;
    statusEl.style.fontSize = "11px";
    statusEl.style.color = getToolCardStatusColor(colors, status);
    statusEl.style.fontWeight = "500";
    statusEl.style.flexShrink = "0";
    statusEl.style.opacity = "0.92";
    statusEl.textContent = statusText || "";
    header.appendChild(statusEl);
  }

  let chevron: HTMLElement | null = null;
  if (canToggle) {
    chevron = createUiChevron(doc, {
      className: "paperchat-tool-call-chevron",
      kind: "right",
      size: 14,
      color: colors.argsText,
      opacity: 0.72,
    });
    header.appendChild(chevron);
  }

  card.appendChild(header);

  let detailsContainer: HTMLElement | null = null;
  if (hasDetails) {
    detailsContainer = doc.createElementNS(HTML_NS, "div") as HTMLElement;
    detailsContainer.style.borderTop = `1px solid ${colors.cardBorder}`;
    detailsContainer.style.display = canToggle ? "none" : "block";
    detailsContainer.style.overflow = "hidden";

    if (toolArgs) {
      const argsEl = doc.createElementNS(HTML_NS, "div") as HTMLElement;
      argsEl.style.padding = "6px 12px";
      argsEl.style.color = colors.argsText;
      argsEl.style.fontFamily = '"SF Mono", Monaco, Consolas, monospace';
      argsEl.style.fontSize = "11px";
      argsEl.style.borderBottom = toolResult
        ? `1px solid ${colors.cardBorder}`
        : "none";
      argsEl.style.wordBreak = "break-all";
      argsEl.textContent = unescapeXml(toolArgs);
      detailsContainer.appendChild(argsEl);
    }

    if (toolResult) {
      const resultEl = doc.createElementNS(HTML_NS, "div") as HTMLElement;
      resultEl.style.padding = "6px 12px";
      resultEl.style.color = isError ? colors.nameText : colors.resultText;
      resultEl.style.fontSize = "11px";
      resultEl.style.background = isError ? colors.cardBg : colors.resultBg;
      resultEl.style.whiteSpace = "pre-wrap";
      resultEl.style.wordBreak = "break-word";
      resultEl.style.maxHeight = "150px";
      resultEl.style.overflow = "auto";
      resultEl.textContent = unescapeXml(toolResult);
      detailsContainer.appendChild(resultEl);
    }

    card.appendChild(detailsContainer);
  }

  if (canToggle && chevron && detailsContainer) {
    let isExpanded = isToolCallGroupExpanded(expandStateKey);
    const details = detailsContainer;
    const chev = chevron;

    details.style.display = isExpanded ? "block" : "none";
    setUiChevronExpanded(chev, isExpanded);

    header.addEventListener("click", () => {
      isExpanded = !isExpanded;
      details.style.display = isExpanded ? "block" : "none";
      setUiChevronExpanded(chev, isExpanded);
      setToolCallGroupExpanded(expandStateKey, isExpanded);
    });

    header.addEventListener("mouseenter", () => {
      header.style.background = isError
        ? dark
          ? "rgba(239, 68, 68, 0.12)"
          : "rgba(220, 38, 38, 0.08)"
        : colors.headerHover;
    });
    header.addEventListener("mouseleave", () => {
      header.style.background = colors.nameBg;
    });
  }

  return card;
}

function buildPresentationArtifactElement(
  doc: Document,
  artifact: PresentationToolCardArtifact,
  options: MarkdownRenderOptions,
  embedded = false,
): HTMLElement {
  const dark = isDarkMode();
  const colors = dark ? toolCallStyles.dark : toolCallStyles.light;
  const artifactContainer = doc.createElementNS(HTML_NS, "div") as HTMLElement;
  artifactContainer.setAttribute("data-presentation-artifact", "true");
  artifactContainer.setAttribute(
    "data-presentation-artifact-tool-call-id",
    artifact.toolCallId,
  );
  if (artifact.localId) {
    artifactContainer.setAttribute(
      "data-presentation-artifact-local-id",
      artifact.localId,
    );
  }
  Object.assign(artifactContainer.style, {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    margin: embedded ? "2px 0 0" : "8px 0",
    padding: embedded ? "10px 0 0" : "9px 12px 10px",
    border: embedded ? "none" : `1px solid ${colors.cardBorder}`,
    borderTop: `1px solid ${colors.cardBorder}`,
    borderRadius: embedded ? "0" : "8px",
    background: embedded ? "transparent" : colors.resultBg,
    overflow: "hidden",
  });

  const trustedPreviewPaths = (artifact.previewPaths || [])
    .filter(
      (previewPath) =>
        options.isTrustedPresentationPreviewPath?.(previewPath) === true,
    )
    .slice(0, 6);
  if (trustedPreviewPaths.length > 0) {
    const previewRail = doc.createElementNS(HTML_NS, "div") as HTMLElement;
    Object.assign(previewRail.style, {
      display: "flex",
      gap: "6px",
      overflowX: "auto",
      paddingBottom: "2px",
    });
    for (const previewPath of trustedPreviewPaths) {
      const image = doc.createElementNS(HTML_NS, "img") as HTMLImageElement;
      image.setAttribute("src", PathUtils.toFileURI(previewPath));
      image.setAttribute("alt", "Presentation slide preview");
      image.setAttribute("data-presentation-preview", "true");
      Object.assign(image.style, {
        width: "112px",
        aspectRatio: "16 / 9",
        objectFit: "cover",
        flex: "0 0 auto",
        border: `1px solid ${colors.cardBorder}`,
        borderRadius: "5px",
        background: colors.cardBg,
      });
      previewRail.appendChild(image);
    }
    artifactContainer.appendChild(previewRail);
  }

  const action = options.presentationArtifactAction;
  if (action && (artifact.path || artifact.attachmentItemID)) {
    const button = doc.createElementNS(HTML_NS, "button") as HTMLElement;
    button.setAttribute("type", "button");
    button.setAttribute("data-presentation-open", "true");
    button.textContent = artifact.isDraft
      ? action.draftLabel
      : action.openLabel;
    Object.assign(button.style, {
      alignSelf: "flex-start",
      border: `1px solid ${colors.cardBorder}`,
      borderRadius: "6px",
      padding: "5px 10px",
      cursor: "pointer",
      color: colors.nameText,
      background: colors.cardBg,
      fontSize: "11px",
      fontWeight: "600",
    });
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      Promise.resolve(action.onOpen(artifact)).catch((error) => {
        action.onError?.(
          error instanceof Error ? error : new Error(String(error)),
        );
      });
    });
    artifactContainer.appendChild(button);
  }

  if (artifact.path) {
    const pathEl = doc.createElementNS(HTML_NS, "div") as HTMLElement;
    pathEl.setAttribute("data-presentation-path", "true");
    pathEl.textContent = artifact.path;
    Object.assign(pathEl.style, {
      color: colors.argsText,
      fontFamily: '"SF Mono", Monaco, Consolas, monospace',
      fontSize: "10px",
      lineHeight: "1.35",
      overflowWrap: "anywhere",
      userSelect: "text",
    });
    artifactContainer.appendChild(pathEl);
  }

  return artifactContainer;
}

function hasRenderablePresentationArtifact(
  artifact: PresentationToolCardArtifact,
): boolean {
  return Boolean(
    artifact.path || artifact.attachmentItemID || artifact.previewPaths?.length,
  );
}

function renderPresentationArtifacts(
  doc: Document,
  parent: HTMLElement,
  options: MarkdownRenderOptions,
  renderedArtifactKeys: ReadonlySet<string>,
): void {
  for (const [
    artifactKey,
    artifact,
  ] of options.presentationArtifacts?.entries() || []) {
    if (
      renderedArtifactKeys.has(artifactKey) ||
      !hasRenderablePresentationArtifact(artifact)
    ) {
      continue;
    }
    parent.appendChild(
      buildPresentationArtifactElement(doc, artifact, options),
    );
  }
}

/**
 * Render a run of consecutive tool-call entries. Single entries render as a
 * plain card. Two or more: the latest entry stays visible, earlier ones fold
 * into a native `<details>`. Group state uses message/group indexes; cards
 * with an explicit expand key use their stable identity across re-renders.
 */
function renderToolCallGroup(
  doc: Document,
  parent: HTMLElement,
  entries: ToolCallCardData[],
  messageId: string | undefined,
  groupIndex: number,
  options: MarkdownRenderOptions,
  renderedArtifactKeys: Set<string>,
): void {
  const getEntryExpandStateKey = (entry: ToolCallCardData): string | null =>
    getToolCallCardExpandKey(
      messageId,
      entry.expandKey ? unescapeXml(entry.expandKey) : undefined,
    );
  const buildEntryCard = (entry: ToolCallCardData): HTMLElement => {
    const artifactKey = entry.expandKey
      ? unescapeXml(entry.expandKey)
      : undefined;
    const normalizedToolName = normalizeToolCallName(entry.toolName);
    const artifact =
      artifactKey && normalizedToolName === "presentation"
        ? options.presentationArtifacts?.get(artifactKey)
        : undefined;
    const embedsPresentationArtifact =
      Boolean(entry.presentationProgress) ||
      (entry.status === "calling" &&
        options.presentationInterruption !== undefined);
    if (artifact && artifactKey && embedsPresentationArtifact) {
      renderedArtifactKeys.add(artifactKey);
    }
    return buildToolCallCardElement(
      doc,
      entry,
      getEntryExpandStateKey(entry),
      artifact,
      options,
    );
  };

  if (entries.length === 1) {
    parent.appendChild(buildEntryCard(entries[0]));
    return;
  }

  const earlier = entries.slice(0, -1);
  const latest = entries[entries.length - 1];
  const stateKey = getToolCallGroupExpandKey(messageId, groupIndex);
  const earlierExpandStateKeys = earlier.map(getEntryExpandStateKey);
  const isOpen =
    isToolCallGroupExpanded(stateKey) ||
    earlierExpandStateKeys.some((key) => isToolCallGroupExpanded(key));

  const dark = isDarkMode();
  const colors = dark ? toolCallStyles.dark : toolCallStyles.light;

  const details = doc.createElementNS(HTML_NS, "details") as HTMLDetailsElement;
  details.style.margin = "6px 0";
  if (isOpen) {
    details.setAttribute("open", "");
  }

  const summary = doc.createElementNS(HTML_NS, "summary") as HTMLElement;
  summary.style.cursor = "pointer";
  summary.style.userSelect = "none";
  summary.style.fontSize = "11px";
  summary.style.color = colors.argsText;
  summary.style.padding = "4px 2px";
  summary.textContent = getString("chat-tool-group-earlier", {
    args: { count: earlier.length },
  });
  details.appendChild(summary);

  const earlierBody = doc.createElementNS(HTML_NS, "div") as HTMLElement;
  earlierBody.style.paddingLeft = "4px";
  for (const entry of earlier) {
    earlierBody.appendChild(buildEntryCard(entry));
  }
  details.appendChild(earlierBody);

  if (stateKey !== null) {
    details.addEventListener("toggle", () => {
      setToolCallGroupExpanded(stateKey, details.open);
      if (!details.open) {
        for (const key of earlierExpandStateKeys) {
          setToolCallGroupExpanded(key, false);
        }
      }
    });
  }

  parent.appendChild(details);
  parent.appendChild(buildEntryCard(latest));
}

function stripEscapedEvidenceReferenceMarkup(content: string): string {
  return content
    .replace(/&lt;evidence-ref\b[^&]*(?:\/&gt;|&gt;)/gi, "")
    .replace(/<\/evidence-ref\s*>/gi, "");
}

function stripIncompleteTrailingEvidenceReference(content: string): string {
  const start = content.lastIndexOf("<");
  if (start < 0) return content;
  const tail = content.slice(start).toLowerCase();
  const marker = "<evidence-ref";
  if (
    (tail.length > 1 && marker.startsWith(tail)) ||
    (/^<evidence-ref\b/.test(tail) && !tail.includes(">"))
  ) {
    return content.slice(0, start);
  }
  return content;
}

function renderMarkdownFragment(
  doc: Document,
  parent: HTMLElement,
  content: string,
  options: MarkdownRenderOptions = {},
): void {
  appendMarkdownTokens(
    doc,
    parent,
    parseMarkdownFragment(content, options),
    options,
  );
}

function appendMarkdownTokens(
  doc: Document,
  parent: HTMLElement,
  tokens: ReturnType<typeof md.parse>,
  options: MarkdownRenderOptions,
): void {
  if (tokens.length === 0) return;
  const builtContent = buildDOMFromTokens(doc, tokens, options);
  while (builtContent.firstChild) {
    parent.appendChild(builtContent.firstChild);
  }
}

function parseMarkdownFragment(
  content: string,
  options: MarkdownRenderOptions,
  stream?: StreamingParseState,
): ReturnType<typeof md.parse> {
  const normalized = stripIncompleteTrailingEvidenceReference(content).trim();
  if (!normalized) return [];

  const evidence = options[renderEvidenceIndex] ?? emptyEvidenceIndex;
  const evidencePrepared = /<\/?evidence-ref\b/i.test(normalized)
    ? evidence.sanitize(normalized).content
    : normalized;
  const prepared = stripEscapedEvidenceReferenceMarkup(
    preprocessMathDelimiters(evidencePrepared),
  );
  if (stream && normalized.length >= STREAMING_PREFIX_SIZE) {
    stream.lineMapIntact =
      normalized === prepared ||
      normalized.split("\n").length === prepared.split("\n").length;
  }
  const tail = md.parse(prepared, stream ? { stream } : {});
  return stream?.previous && stream.prefixEnd
    ? stream.previous.tokens.slice(0, stream.prefixEnd).concat(tail)
    : tail;
}

function parseTagAttributes(attrs: string): Map<string, string> | null {
  const parsed = new Map<string, string>();
  let index = 0;

  while (index < attrs.length) {
    while (index < attrs.length && /\s/.test(attrs[index])) {
      index += 1;
    }
    if (index >= attrs.length) {
      break;
    }

    if (!/[A-Za-z_:]/.test(attrs[index])) {
      return null;
    }
    const nameStart = index;
    index += 1;
    while (index < attrs.length && /[A-Za-z0-9_.:-]/.test(attrs[index])) {
      index += 1;
    }
    const name = attrs.slice(nameStart, index).toLowerCase();

    while (index < attrs.length && /\s/.test(attrs[index])) {
      index += 1;
    }
    if (attrs[index] !== "=") {
      return null;
    }
    index += 1;

    while (index < attrs.length && /\s/.test(attrs[index])) {
      index += 1;
    }
    const quote = attrs[index];
    if (quote !== '"' && quote !== "'") {
      return null;
    }
    index += 1;
    const valueStart = index;
    while (index < attrs.length && attrs[index] !== quote) {
      index += 1;
    }
    if (index >= attrs.length) {
      return null;
    }
    const value = unescapeXml(attrs.slice(valueStart, index));
    index += 1;

    if (!parsed.has(name)) {
      parsed.set(name, value);
    }
  }

  return parsed;
}

function findOpeningTagEnd(content: string, start: number): number | null {
  let quote: '"' | "'" | null = null;
  for (let index = start; index < content.length; index += 1) {
    const character = content[index];
    if (quote) {
      if (character === quote) {
        quote = null;
      }
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === ">") {
      return index;
    }
  }
  return null;
}

export function extractSourceGroupFragments(
  content: string,
): SourceGroupFragment[] {
  const openingTagPattern = /<source-group\b/gi;
  const closingTag = "</source-group>";
  const fragments: SourceGroupFragment[] = [];

  let cursor = 0;
  let hasSourceGroup = false;
  let match: RegExpExecArray | null;

  const pushMarkdownFragment = (fragmentContent: string): void => {
    if (!fragmentContent.trim()) {
      return;
    }
    fragments.push({
      kind: "markdown",
      content: fragmentContent,
    });
  };

  while ((match = openingTagPattern.exec(content)) !== null) {
    const tagEnd = findOpeningTagEnd(content, openingTagPattern.lastIndex);
    if (tagEnd === null) {
      break;
    }
    const closingTagStart = content.indexOf(closingTag, tagEnd + 1);
    if (closingTagStart < 0) {
      openingTagPattern.lastIndex = tagEnd + 1;
      continue;
    }

    const attrs = parseTagAttributes(
      content.slice(openingTagPattern.lastIndex, tagEnd),
    );
    if (!attrs) {
      openingTagPattern.lastIndex = tagEnd + 1;
      continue;
    }
    const label = attrs.get("label");
    const type = attrs.get("type") || "paper";
    const key = attrs.get("key");
    const url = attrs.get("url");
    const rawPage = attrs.get("page");
    const page = rawPage && /^\d+$/.test(rawPage) ? Number(rawPage) : undefined;

    if (!label) {
      openingTagPattern.lastIndex = tagEnd + 1;
      continue;
    }

    if (match.index > cursor) {
      pushMarkdownFragment(content.slice(cursor, match.index));
    }

    fragments.push({
      kind: "source-group",
      label,
      type,
      key,
      url,
      page,
      content: content.slice(tagEnd + 1, closingTagStart),
    });

    hasSourceGroup = true;
    cursor = closingTagStart + closingTag.length;
    openingTagPattern.lastIndex = cursor;
  }

  if (!hasSourceGroup) {
    return [{ kind: "markdown", content }];
  }

  if (cursor < content.length) {
    pushMarkdownFragment(content.slice(cursor));
  }

  return fragments;
}

const SOURCE_GROUP_HOIST_MIN_CHARS = 700;
const SOURCE_GROUP_HOIST_MIN_LINES = 6;
const SOURCE_GROUP_HOIST_MIN_CHARS_WITH_LINES = 280;
const SOURCE_GROUP_OUTSIDE_MARKDOWN_MAX = 150;

export function isLongFormSourceGroupBody(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed) {
    return false;
  }
  if (/^#{1,4}\s/m.test(trimmed)) {
    return true;
  }
  const lines = trimmed.split("\n").filter((line) => line.trim().length > 0);
  if (
    lines.length >= SOURCE_GROUP_HOIST_MIN_LINES &&
    trimmed.length >= SOURCE_GROUP_HOIST_MIN_CHARS_WITH_LINES
  ) {
    return true;
  }
  return trimmed.length >= SOURCE_GROUP_HOIST_MIN_CHARS;
}

export function shouldHoistSourceGroupBody(
  fragments: SourceGroupFragment[],
  group: Extract<SourceGroupFragment, { kind: "source-group" }>,
): boolean {
  const outsideMarkdown = fragments
    .filter(
      (
        fragment,
      ): fragment is Extract<SourceGroupFragment, { kind: "markdown" }> =>
        fragment.kind === "markdown",
    )
    .map((fragment) => fragment.content.trim())
    .filter(Boolean)
    .join("\n\n");
  if (outsideMarkdown.length > SOURCE_GROUP_OUTSIDE_MARKDOWN_MAX) {
    return false;
  }
  const sourceGroupCount = fragments.filter(
    (fragment) => fragment.kind === "source-group",
  ).length;
  if (sourceGroupCount !== 1) {
    return false;
  }
  return isLongFormSourceGroupBody(group.content);
}

export function stripIncompleteTrailingSourceGroup(content: string): string {
  const marker = "<source-group";
  const lower = content.toLowerCase();
  const idx = lower.lastIndexOf(marker);
  if (idx < 0) {
    return content;
  }
  const tail = lower.slice(idx);
  if (tail.includes("</source-group>")) {
    return content;
  }
  return content.slice(0, idx).trimEnd();
}

export function stripSourceGroupMarkup(content: string): string {
  if (!/<source-group\b/i.test(content)) {
    return content;
  }

  const fragments = mergeAdjacentSourceGroupFragments(
    extractSourceGroupFragments(content),
  );
  if (fragments.length === 1 && fragments[0].kind === "markdown") {
    return stripIncompleteTrailingSourceGroup(fragments[0].content);
  }

  const visibleParts: string[] = [];
  for (const fragment of fragments) {
    if (fragment.kind === "markdown") {
      const text = fragment.content.trim();
      if (text) {
        visibleParts.push(fragment.content);
      }
      continue;
    }
    if (shouldHoistSourceGroupBody(fragments, fragment)) {
      visibleParts.push(fragment.content);
    }
  }

  return stripIncompleteTrailingSourceGroup(visibleParts.join("\n\n"));
}

export function deltaContainsSourceGroupMarkup(delta: string): boolean {
  const lower = delta.toLowerCase();
  return /<source-group\b/i.test(delta) || lower.includes("</source-group>");
}

/**
 * Text appended after the last full markdown render during streaming.
 * Strips source-group blocks so citation cards never stream in as raw tags.
 */
export function getStreamingAssistantTextTail(
  content: string,
  lastMarkdownContent: string,
  suppressSourceGroupCards: boolean,
): string {
  if (!suppressSourceGroupCards) {
    if (!lastMarkdownContent) {
      return content;
    }
    return content.startsWith(lastMarkdownContent)
      ? content.slice(lastMarkdownContent.length)
      : content;
  }

  const visible = stripSourceGroupMarkup(content);
  if (!lastMarkdownContent) {
    return visible;
  }
  if (!content.startsWith(lastMarkdownContent)) {
    return visible;
  }
  const visibleLast = stripSourceGroupMarkup(lastMarkdownContent);
  if (!visible.startsWith(visibleLast)) {
    return "";
  }
  return visible.slice(visibleLast.length);
}

function getSourceGroupPalette(
  type: string,
  dark: boolean,
): { badgeBg: string; badgeText: string } {
  const normalizedType = type.toLowerCase() as SourceGroupType;
  switch (normalizedType) {
    case "paper":
    case "item":
      return dark
        ? {
            badgeBg: "#1f6feb33",
            badgeText: "#79c0ff",
          }
        : {
            badgeBg: "#dbeafe",
            badgeText: "#1d4ed8",
          };
    case "note":
      return dark
        ? {
            badgeBg: "#9a670033",
            badgeText: "#e3b341",
          }
        : {
            badgeBg: "#fef3c7",
            badgeText: "#b45309",
          };
    case "annotation":
      return dark
        ? {
            badgeBg: "#bc4c0033",
            badgeText: "#ffb77c",
          }
        : {
            badgeBg: "#ffedd5",
            badgeText: "#c2410c",
          };
    case "web":
      return dark
        ? {
            badgeBg: "#0f766e33",
            badgeText: "#5eead4",
          }
        : {
            badgeBg: "#ccfbf1",
            badgeText: "#0f766e",
          };
    case "collection":
      return dark
        ? {
            badgeBg: "#7e22ce33",
            badgeText: "#d8b4fe",
          }
        : {
            badgeBg: "#f3e8ff",
            badgeText: "#7e22ce",
          };
    case "memory":
      return dark
        ? {
            badgeBg: "#16653433",
            badgeText: "#86efac",
          }
        : {
            badgeBg: "#dcfce7",
            badgeText: "#15803d",
          };
    case "library":
    default:
      return dark
        ? {
            badgeBg: "#6e768133",
            badgeText: "#c9d1d9",
          }
        : {
            badgeBg: "#e5e7eb",
            badgeText: "#475569",
          };
  }
}

function formatSourceGroupType(type: string): string {
  const normalized = type.trim().toLowerCase();
  if (!normalized) {
    return "Source";
  }
  return normalized
    .split(/[_\s-]+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function formatSourceGroupTypeLabel(type: string): string {
  const normalized = type.trim().toLowerCase();
  const keys: Record<string, string> = {
    paper: "chat-source-group-type-paper",
    item: "chat-source-group-type-item",
    note: "chat-source-group-type-note",
    annotation: "chat-source-group-type-annotation",
    web: "chat-source-group-type-web",
    collection: "chat-source-group-type-collection",
    library: "chat-source-group-type-library",
    memory: "chat-source-group-type-memory",
  };
  const key = keys[normalized];
  if (!key) {
    return formatSourceGroupType(type);
  }
  try {
    return getString(key);
  } catch {
    return formatSourceGroupType(type);
  }
}

function createSourceGroupIcon(doc: Document, color: string): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "chat-source-group__icon");
  Object.assign(svg.style, {
    flexShrink: "0",
    display: "block",
    color,
  });
  const page = doc.createElementNS(SVG_NS, "path");
  page.setAttribute(
    "d",
    "M4.25 2.4h5.1L12.1 5.15V13.1a.65.65 0 0 1-.65.65H4.9a.65.65 0 0 1-.65-.65V3.05c0-.36.29-.65.65-.65Z",
  );
  page.setAttribute("fill", "none");
  page.setAttribute("stroke", "currentColor");
  page.setAttribute("stroke-width", "1.25");
  page.setAttribute("stroke-linejoin", "round");
  const fold = doc.createElementNS(SVG_NS, "path");
  fold.setAttribute("d", "M9.2 2.5v2.55h2.7");
  fold.setAttribute("fill", "none");
  fold.setAttribute("stroke", "currentColor");
  fold.setAttribute("stroke-width", "1.25");
  fold.setAttribute("stroke-linejoin", "round");
  const line1 = doc.createElementNS(SVG_NS, "path");
  line1.setAttribute("d", "M6 8.15h4.2");
  line1.setAttribute("stroke", "currentColor");
  line1.setAttribute("stroke-width", "1.2");
  line1.setAttribute("stroke-linecap", "round");
  const line2 = doc.createElementNS(SVG_NS, "path");
  line2.setAttribute("d", "M6 10.45h3.2");
  line2.setAttribute("stroke", "currentColor");
  line2.setAttribute("stroke-width", "1.2");
  line2.setAttribute("stroke-linecap", "round");
  svg.appendChild(page);
  svg.appendChild(fold);
  svg.appendChild(line1);
  svg.appendChild(line2);
  return svg;
}

function setSourceGroupCollapsed(
  card: HTMLElement,
  body: HTMLElement,
  toggle: HTMLElement,
  chevron: HTMLElement,
  collapsed: boolean,
): void {
  card.classList.toggle("chat-source-group--collapsed", collapsed);
  card.classList.toggle("chat-source-group--expanded", !collapsed);
  body.hidden = collapsed;
  toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
  setUiChevronExpanded(chevron, !collapsed);
  const label = toggle.querySelector(
    ".chat-source-group__label",
  ) as HTMLElement | null;
  if (label) {
    Object.assign(label.style, {
      whiteSpace: collapsed ? "nowrap" : "normal",
      display: collapsed ? "block" : "-webkit-box",
      webkitBoxOrient: "vertical",
      webkitLineClamp: collapsed ? "unset" : "2",
      lineClamp: collapsed ? "unset" : "2",
    });
  }
}

type SourceGroupCardMode = "default" | "citation-only";

function renderSourceGroupCard(
  doc: Document,
  parent: HTMLElement,
  group: Extract<SourceGroupFragment, { kind: "source-group" }>,
  options: MarkdownRenderOptions = {},
  cardMode: SourceGroupCardMode = "default",
): void {
  const dark = isDarkMode();
  const colors = dark ? sourceGroupStyles.dark : sourceGroupStyles.light;
  const palette = getSourceGroupPalette(group.type, dark);
  const sourceGroupAction = options.sourceGroupAction;
  const actionTitle = sourceGroupAction?.getTitle(group) || null;

  const card = doc.createElementNS(HTML_NS, "div") as HTMLElement;
  card.className = [
    "chat-source-group",
    "chat-source-group--collapsed",
    "chat-source-group--enter",
    cardMode === "citation-only" ? "chat-source-group--citation-only" : "",
  ]
    .filter(Boolean)
    .join(" ");
  card.setAttribute("data-source-group-type", group.type);
  card.setAttribute("data-source-group-theme", dark ? "dark" : "light");
  Object.assign(card.style, {
    margin: "12px 0 8px",
    border: `1px solid ${colors.cardBorder}`,
    borderRadius: "12px",
    background: colors.cardBg,
    overflow: "hidden",
    fontSize: "12px",
    lineHeight: "16px",
    fontFamily: "inherit",
    fontWeight: "400",
    boxShadow: dark ? "none" : "0 1px 2px rgba(15, 23, 42, 0.025)",
    boxSizing: "border-box",
  });

  const header = doc.createElementNS(HTML_NS, "div") as HTMLElement;
  header.className = "chat-source-group__header";
  Object.assign(header.style, {
    display: "flex",
    flexDirection: "row",
    flexWrap: "nowrap",
    alignItems: "stretch",
    gap: "0",
    minWidth: "0",
    width: "100%",
    boxSizing: "border-box",
  });

  const toggle = doc.createElementNS(HTML_NS, "div") as HTMLElement;
  toggle.className = "chat-source-group__toggle";
  toggle.setAttribute("role", "button");
  toggle.tabIndex = 0;
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute(
    "aria-label",
    `${getString("chat-source-group-toggle")}: ${group.label}`,
  );
  Object.assign(toggle.style, {
    display: "flex",
    flexDirection: "row",
    flexWrap: "nowrap",
    alignItems: "center",
    gap: "12px",
    flex: "1 1 auto",
    minWidth: "0",
    margin: "0",
    padding: "8px 12px",
    border: "none",
    background: "transparent",
    cursor: "pointer",
    color: colors.labelText,
    textAlign: "left",
    transition: "background-color 180ms cubic-bezier(0.32, 0.72, 0, 1)",
    boxSizing: "border-box",
  });

  const iconWrap = doc.createElementNS(HTML_NS, "span") as HTMLElement;
  iconWrap.className = "chat-source-group__icon-wrap";
  Object.assign(iconWrap.style, {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "32px",
    height: "32px",
    flexShrink: "0",
    borderRadius: "4px",
    background: dark ? "#272727" : palette.badgeBg,
  });
  iconWrap.appendChild(createSourceGroupIcon(doc, palette.badgeText));
  toggle.appendChild(iconWrap);

  const identity = doc.createElementNS(HTML_NS, "span") as HTMLElement;
  identity.className = "chat-source-group__identity";
  Object.assign(identity.style, {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: "0",
    flex: "1 1 auto",
  });
  const metadata = doc.createElementNS(HTML_NS, "span") as HTMLElement;
  metadata.className = "chat-source-group__metadata";
  Object.assign(metadata.style, {
    display: "flex",
    alignItems: "center",
    gap: "4px",
    color: colors.mutedText,
    fontSize: "12px",
    lineHeight: "16px",
    whiteSpace: "nowrap",
  });

  const kicker = doc.createElementNS(HTML_NS, "span") as HTMLElement;
  kicker.className = "chat-source-group__kicker";
  Object.assign(kicker.style, {
    fontSize: "12px",
    fontWeight: "400",
    color: colors.mutedText,
    whiteSpace: "nowrap",
    flexShrink: "0",
  });
  kicker.textContent = getString("chat-source-group-caption");
  metadata.appendChild(kicker);
  const separator = doc.createElementNS(HTML_NS, "span") as HTMLElement;
  separator.textContent = "·";
  separator.setAttribute("aria-hidden", "true");
  metadata.appendChild(separator);

  const badge = doc.createElementNS(HTML_NS, "span") as HTMLElement;
  badge.className = "chat-source-group__badge";
  Object.assign(badge.style, {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: "0",
    padding: "0",
    height: "16px",
    fontSize: "12px",
    fontWeight: "400",
    lineHeight: "16px",
    whiteSpace: "nowrap",
    background: "transparent",
    color: colors.mutedText,
  });
  badge.textContent = formatSourceGroupTypeLabel(group.type);
  metadata.appendChild(badge);
  identity.appendChild(metadata);

  const label = doc.createElementNS(HTML_NS, "span") as HTMLElement;
  label.className = "chat-source-group__label";
  Object.assign(label.style, {
    minWidth: "0",
    flex: "1 1 auto",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: "14px",
    fontWeight: "600",
    lineHeight: "20px",
    color: colors.labelText,
  });
  label.setAttribute("title", group.label);
  label.textContent = group.label;
  identity.appendChild(label);
  toggle.appendChild(identity);

  if (group.page) {
    const pageEl = doc.createElementNS(HTML_NS, "span") as HTMLElement;
    pageEl.className = "chat-source-group__page";
    Object.assign(pageEl.style, {
      fontSize: "12px",
      fontWeight: "400",
      color: colors.mutedText,
      marginLeft: "4px",
      whiteSpace: "nowrap",
      flexShrink: "0",
    });
    pageEl.textContent = getString("chat-source-group-page", {
      args: { page: String(group.page) },
    });
    metadata.appendChild(pageEl);
  }

  if (cardMode !== "citation-only") {
    const chevron = createUiChevron(doc, {
      className: "chat-source-group__chevron",
      size: 16,
      color: colors.mutedText,
      opacity: 0.7,
    });
    setUiChevronExpanded(chevron, false);
    toggle.appendChild(chevron);
  } else {
    toggle.style.cursor = "default";
    toggle.tabIndex = -1;
    toggle.removeAttribute("role");
    toggle.removeAttribute("aria-expanded");
  }
  header.appendChild(toggle);

  if (actionTitle && sourceGroupAction) {
    const openBtn = doc.createElementNS(HTML_NS, "div") as HTMLElement;
    openBtn.className = "chat-source-group__open";
    openBtn.setAttribute("role", "button");
    openBtn.tabIndex = 0;
    openBtn.setAttribute("title", `${actionTitle}: ${group.label}`);
    openBtn.setAttribute("aria-label", `${actionTitle}: ${group.label}`);
    Object.assign(openBtn.style, {
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      flexShrink: "0",
      width: "32px",
      height: "32px",
      margin: "0 8px 0 0",
      alignSelf: "center",
      padding: "0",
      border: "none",
      borderRadius: "8px",
      background: "transparent",
      cursor: "pointer",
      lineHeight: "1",
      color: colors.mutedText,
      opacity: "0.7",
      boxSizing: "border-box",
    });
    const openIcon = doc.createElementNS(SVG_NS, "svg");
    openIcon.setAttribute("viewBox", "0 0 16 16");
    openIcon.setAttribute("width", "16");
    openIcon.setAttribute("height", "16");
    openIcon.setAttribute("aria-hidden", "true");
    const openPath = doc.createElementNS(SVG_NS, "path");
    openPath.setAttribute("d", "M6 3.5H3.5v9h9V10M8.5 3.5h4v4M7 9l5.5-5.5");
    openPath.setAttribute("fill", "none");
    openPath.setAttribute("stroke", "currentColor");
    openPath.setAttribute("stroke-width", "1.25");
    openPath.setAttribute("stroke-linecap", "round");
    openPath.setAttribute("stroke-linejoin", "round");
    openIcon.appendChild(openPath);
    openBtn.appendChild(openIcon);
    const openSource = (event: Event): void => {
      event.preventDefault();
      event.stopPropagation();
      void Promise.resolve()
        .then(() => sourceGroupAction.onClick(group))
        .catch((error: unknown) => {
          sourceGroupAction.onError?.(
            error instanceof Error ? error : new Error(String(error)),
          );
        });
    };
    openBtn.addEventListener("click", openSource);
    openBtn.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") {
        openSource(event);
      }
    });
    openBtn.addEventListener("mouseenter", () => {
      openBtn.style.background = colors.headerBg;
      openBtn.style.opacity = "1";
    });
    openBtn.addEventListener("mouseleave", () => {
      openBtn.style.background = "transparent";
      openBtn.style.opacity = "0.7";
    });
    header.appendChild(openBtn);
  }

  card.appendChild(header);

  if (cardMode === "default") {
    const body = doc.createElementNS(HTML_NS, "div") as HTMLElement;
    body.className = "chat-source-group__body";
    body.hidden = true;
    Object.assign(body.style, {
      color: colors.bodyText,
      background: "transparent",
      borderTop: `1px solid ${colors.cardBorder}`,
    });

    const content = doc.createElementNS(HTML_NS, "div") as HTMLElement;
    content.className = "chat-source-group__content";
    Object.assign(content.style, {
      padding: "12px 16px",
      maxHeight: "min(200px, 40vh)",
      overflow: "auto",
      scrollbarWidth: "thin",
      scrollbarColor: dark ? "#4b4b4b transparent" : "#d1d5db transparent",
      fontSize: "12px",
      lineHeight: "20px",
      overflowWrap: "anywhere",
      whiteSpace: "normal",
    });
    renderMarkdownFragment(doc, content, group.content, {
      ...options,
      sourceGroupContext: group,
    });
    body.appendChild(content);
    card.appendChild(body);

    const chevron = toggle.querySelector(
      ".chat-source-group__chevron",
    ) as HTMLElement | null;
    const toggleCollapsed = (event: Event): void => {
      event.preventDefault();
      event.stopPropagation();
      const collapsed = card.classList.contains("chat-source-group--collapsed");
      if (body && chevron) {
        setSourceGroupCollapsed(card, body, toggle, chevron, !collapsed);
      }
    };
    toggle.addEventListener("click", toggleCollapsed);
    toggle.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") {
        toggleCollapsed(event);
      }
    });
  }

  toggle.addEventListener("mouseenter", () => {
    if (cardMode === "citation-only") {
      return;
    }
    toggle.style.background = colors.headerBg;
  });
  toggle.addEventListener("mouseleave", () => {
    toggle.style.background = "transparent";
  });
  for (const control of [toggle, ...Array.from(header.children).slice(1)]) {
    const element = control as HTMLElement;
    if (element.tabIndex < 0) continue;
    element.style.outline = "none";
    element.addEventListener("pointerdown", () => {
      element.style.outline = "none";
    });
    element.addEventListener("focus", () => {
      element.style.outline = element.matches(":focus-visible")
        ? `2px solid ${palette.badgeText}`
        : "none";
      element.style.outlineOffset = "-4px";
    });
    element.addEventListener("blur", () => {
      element.style.outline = "none";
    });
  }

  parent.appendChild(card);
}

function sourceGroupMergeKey(
  group: Extract<SourceGroupFragment, { kind: "source-group" }>,
): string {
  const type = group.type.trim().toLowerCase();
  if (group.key) {
    return `${type}::key:${group.key}`;
  }
  if (group.url) {
    return `${type}::url:${group.url}`;
  }
  return `${type}::label:${group.label.trim().toLowerCase()}`;
}

function mergeAdjacentSourceGroupFragments(
  fragments: SourceGroupFragment[],
): SourceGroupFragment[] {
  const merged: SourceGroupFragment[] = [];
  for (const fragment of fragments) {
    if (fragment.kind === "markdown") {
      merged.push(fragment);
      continue;
    }
    const last = merged[merged.length - 1];
    if (
      last?.kind === "source-group" &&
      sourceGroupMergeKey(last) === sourceGroupMergeKey(fragment)
    ) {
      const chunks = [last.content.trim(), fragment.content.trim()].filter(
        Boolean,
      );
      last.content = [...new Set(chunks)].join("\n\n");
      if (last.page !== fragment.page) {
        last.page = undefined;
      }
      continue;
    }
    merged.push({ ...fragment });
  }
  return merged;
}

function renderSourceGroupBlocks(
  doc: Document,
  parent: HTMLElement,
  content: string,
  options: MarkdownRenderOptions = {},
): boolean {
  if (options.suppressSourceGroupCards) {
    const stripped = stripSourceGroupMarkup(content);
    if (!stripped.trim()) {
      return /<source-group\b/i.test(content);
    }
    renderMarkdownFragment(doc, parent, stripped, options);
    return true;
  }

  const fragments = mergeAdjacentSourceGroupFragments(
    extractSourceGroupFragments(content),
  );
  const hasSourceGroups = fragments.some(
    (fragment) => fragment.kind === "source-group",
  );

  if (!hasSourceGroups) {
    return false;
  }

  for (const fragment of fragments) {
    if (fragment.kind === "markdown") {
      renderMarkdownFragment(doc, parent, fragment.content, options);
      continue;
    }

    const hoistMainAnswer = shouldHoistSourceGroupBody(fragments, fragment);
    renderSourceGroupCard(
      doc,
      parent,
      fragment,
      options,
      hoistMainAnswer ? "citation-only" : "default",
    );
    if (hoistMainAnswer) {
      renderMarkdownFragment(doc, parent, fragment.content, {
        ...options,
        sourceGroupContext: fragment,
      });
    }
  }

  return true;
}

interface MarkdownMessageCopyOptions {
  reasoning?: string | null;
  evidenceRecords?: EvidenceRecord[];
}

function formatEvidenceReferencesForMarkdownCopy(
  content: string,
  evidenceRecords: EvidenceRecord[] | undefined,
): {
  content: string;
  referencedRecords: Array<{ record: EvidenceRecord; citationNumber: number }>;
} {
  const { records, byId } = new EvidenceReferenceIndex(evidenceRecords);
  const referencedIds = new Set<string>();
  const formatted = content.replace(
    /<evidence-ref ids="(ev-[a-f0-9]{16}(?:,ev-[a-f0-9]{16})*)"\/>/g,
    (_match, rawIds: string) => {
      const indexes: number[] = [];
      for (const id of rawIds.split(",")) {
        const entry = byId.get(id);
        if (!entry) continue;
        referencedIds.add(id);
        indexes.push(entry.index + 1);
      }
      return indexes.length > 0 ? `[${indexes.join(", ")}]` : "";
    },
  );
  return {
    content: formatted.replace(/<\/?evidence-ref\b[^>]*>/gi, ""),
    referencedRecords: records.flatMap((record, index) =>
      referencedIds.has(record.id)
        ? [{ record, citationNumber: index + 1 }]
        : [],
    ),
  };
}

function formatEvidenceAppendix(
  records: Array<{ record: EvidenceRecord; citationNumber: number }>,
): string {
  if (records.length === 0) return "";
  const entries = records.map(({ record, citationNumber }) => {
    const location = formatEvidenceLocation(record);
    const quote = record.quote.replace(/\n/g, "\n   > ");
    return [
      `${citationNumber}. ${location ? `**${location}**` : "Supporting passage"}`,
      `   > ${quote}`,
    ].join("\n\n");
  });
  return ["### Evidence", ...entries].join("\n\n");
}

function formatToolCallFragmentsForMarkdownCopy(content: string): string {
  return parseToolCallFragments(content)
    .map((fragment) => {
      if (fragment.kind === "markdown") {
        return fragment.content.trim();
      }
      return "";
    })
    .filter(Boolean)
    .join("\n\n");
}

function formatSourceGroupForMarkdownCopy(
  fragment: Extract<SourceGroupFragment, { kind: "source-group" }>,
): string {
  const title = [formatSourceGroupType(fragment.type), fragment.label]
    .filter(Boolean)
    .join(": ");
  const body = formatToolCallFragmentsForMarkdownCopy(fragment.content);
  return [`### ${title}`, body].filter(Boolean).join("\n\n");
}

export function formatMarkdownForMessageCopy(
  content: string,
  options: MarkdownMessageCopyOptions = {},
): string {
  const stableContent = stripIncompleteTrailingToolCall(content);
  const evidenceCopy = formatEvidenceReferencesForMarkdownCopy(
    stableContent,
    options.evidenceRecords,
  );
  const copiedContent = extractSourceGroupFragments(evidenceCopy.content)
    .map((fragment) => {
      if (fragment.kind === "markdown") {
        return formatToolCallFragmentsForMarkdownCopy(fragment.content);
      }
      return formatSourceGroupForMarkdownCopy(fragment);
    })
    .filter(Boolean)
    .join("\n\n")
    .trim();

  const evidenceAppendix = formatEvidenceAppendix(
    evidenceCopy.referencedRecords,
  );
  const answerWithEvidence = [copiedContent, evidenceAppendix]
    .filter(Boolean)
    .join("\n\n")
    .trim();
  const reasoning = options.reasoning?.trim();
  if (!reasoning) {
    return answerWithEvidence;
  }

  return [`## Thinking`, reasoning, answerWithEvidence]
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

/**
 * Parse and render tool call cards from special markup
 * Format: <tool-call status="calling|completed|error">...</tool-call>
 * Features: Collapsible cards with expand/collapse toggle
 */
function renderToolCallCards(
  doc: Document,
  parent: HTMLElement,
  content: string,
  messageId: string | undefined,
  options: MarkdownRenderOptions = {},
  renderedArtifactKeys: Set<string> = new Set(),
): string {
  const fragments = parseToolCallFragments(content);
  if (fragments.length === 1 && fragments[0].kind === "markdown") {
    return fragments[0].content;
  }

  if (options.suppressToolCallCards) {
    let groupIndex = 0;
    for (let i = 0; i < fragments.length; ) {
      const fragment = fragments[i];
      if (fragment.kind === "markdown") {
        if (!renderSourceGroupBlocks(doc, parent, fragment.content, options)) {
          renderMarkdownFragment(doc, parent, fragment.content, options);
        }
        i++;
        continue;
      }

      const entries: ToolCallCardData[] = [];
      while (i < fragments.length && fragments[i].kind === "tool") {
        const entry = (
          fragments[i] as Extract<ToolCallFragment, { kind: "tool" }>
        ).entry;
        if (isPresentationToolCallEntry(entry)) {
          entries.push(entry);
        }
        i++;
      }

      if (entries.length > 0) {
        renderToolCallGroup(
          doc,
          parent,
          entries,
          messageId,
          groupIndex,
          options,
          renderedArtifactKeys,
        );
        groupIndex++;
      }
    }
    return "";
  }

  let groupIndex = 0;
  for (let i = 0; i < fragments.length; ) {
    const fragment = fragments[i];
    if (fragment.kind === "markdown") {
      if (!renderSourceGroupBlocks(doc, parent, fragment.content, options)) {
        renderMarkdownFragment(doc, parent, fragment.content, options);
      }
      i++;
      continue;
    }

    const entries: ToolCallCardData[] = [];
    while (i < fragments.length && fragments[i].kind === "tool") {
      entries.push(
        (fragments[i] as Extract<ToolCallFragment, { kind: "tool" }>).entry,
      );
      i++;
    }

    if (entries.length > 0) {
      renderToolCallGroup(
        doc,
        parent,
        entries,
        messageId,
        groupIndex,
        options,
        renderedArtifactKeys,
      );
      groupIndex++;
    }
  }

  return "";
}

/**
 * Preprocess math delimiters: convert \(...\) and \[...\] to $...$ and $$...$$
 */
function preprocessMathDelimiters(content: string): string {
  const needsCodeProtect = content.includes("`");
  const needsEmphasis = content.includes("*") || content.includes("_");
  const needsDisplayMath = content.includes("\\[");
  const needsInlineParenMath = content.includes("\\(");

  const preserved: string[] = [];
  let processed = repairIncompleteInlineMath(
    normalizeBlockquoteListIndentation(content),
  );

  if (needsCodeProtect) {
    processed = processed.replace(/```[\s\S]*?```/g, (match) => {
      preserved.push(match);
      return `\x00PRESERVE_${preserved.length - 1}\x00`;
    });
    processed = processed.replace(/`[^`]+`/g, (match) => {
      preserved.push(match);
      return `\x00PRESERVE_INLINE_${preserved.length - 1}\x00`;
    });
  }

  if (needsEmphasis) {
    processed = normalizeEmphasisDelimiters(processed);
    processed = preserveStrongEmphasisAsHtml(processed);
  }

  if (needsDisplayMath) {
    processed = processed.replace(
      /\\\[([\s\S]*?)\\\]/g,
      (_, math) => `$$${math}$$`,
    );
  }
  if (needsInlineParenMath) {
    processed = processed.replace(/\\\((.*?)\\\)/g, (_, math) => `$${math}$`);
  }

  if (preserved.length > 0) {
    processed = processed.replace(
      // eslint-disable-next-line no-control-regex
      /\x00PRESERVE_(?:INLINE_)?(\d+)\x00/g,
      (_, idx) => preserved[parseInt(idx)],
    );
  }

  return processed;
}

/**
 * Render math expression to DOM element using KaTeX with MathML output
 * MathML is natively supported by Firefox/Zotero, so no CSS needed
 */
const KATEX_RENDER_OPTIONS = {
  throwOnError: false,
  strict: false as const,
  maxSize: 16,
  maxExpand: 200,
};

// Store detached templates, not live spans, and cap the size of the retained
// MathML. Long answers often repeat the same formulas on each streaming update.
const mathTemplates = new WeakMap<Document, Map<string, Element>>();
const MAX_CACHED_MATH_TEMPLATES = 96;
const MAX_CACHED_MATHML_LENGTH = 8192;

function getMathTemplate(
  doc: Document,
  content: string,
  displayMode: boolean,
): Element | null {
  const key = `${displayMode ? "display" : "inline"}:${content}`;
  let cache = mathTemplates.get(doc);
  const cached = cache?.get(key);
  if (cache && cached) {
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }
  const markup = extractMathMLMarkup(
    katex.renderToString(content, {
      ...KATEX_RENDER_OPTIONS,
      displayMode,
      output: "mathml",
    }),
  );
  if (!markup) return null;
  const math = parseMathMLMarkup(markup);
  if (math && markup.length <= MAX_CACHED_MATHML_LENGTH && key.length <= 1024) {
    if (!cache) mathTemplates.set(doc, (cache = new Map()));
    if (cache.size >= MAX_CACHED_MATH_TEMPLATES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, math);
  }
  return math;
}

function renderMathToElement(
  doc: Document,
  parent: HTMLElement,
  content: string,
  displayMode: boolean,
): void {
  const normalized = normalizeMathContent(content);

  try {
    const math = getMathTemplate(doc, normalized, displayMode);
    if (math) {
      parent.appendChild(doc.importNode(math, true));
      const equationNumbers = displayMode
        ? getMathEquationNumbers(normalized)
        : [];
      if (equationNumbers.length > 0) {
        parent.setAttribute("data-equation-number", equationNumbers.join(" "));
      }
      return;
    }
  } catch {
    // fall through to raw fallback instead of KaTeX HTML, which creates a
    // very large span tree and was a major memory source in long papers.
  }

  renderMathFallback(doc, parent, normalized, displayMode);
}

function renderProseWithInlineMath(
  doc: Document,
  parent: HTMLElement,
  content: string,
  options: MarkdownRenderOptions = {},
): void {
  const paragraph = doc.createElementNS(HTML_NS, "p") as HTMLElement;
  paragraph.style.margin = "4px 0";
  const inlineTokens = md.parseInline(
    preprocessMathDelimiters(content.trim()),
    {},
  );
  renderInlineTokens(doc, paragraph, inlineTokens, options);
  parent.appendChild(paragraph);
}

const DISPLAY_ONLY_MATH_PATTERN =
  /\\tag\*?\s*\{|\\begin\{(?:equation|align|alignat|flalign|gather|multline|eqnarray)\*?\}/;

function shouldPromoteInlineMathToDisplayBlock(
  markup: string,
  content: string,
): boolean {
  if (DISPLAY_ONLY_MATH_PATTERN.test(content)) {
    return true;
  }
  return markup === "$$" && content.includes("\n");
}

function createDisplayMathContainer(
  doc: Document,
  tagName: "div" | "span",
): HTMLElement {
  const container = doc.createElementNS(HTML_NS, tagName) as HTMLElement;
  container.setAttribute("class", "md-math-scroll");
  if (tagName === "span") {
    container.style.display = "block";
  }
  container.style.textAlign = "center";
  container.style.margin = "12px 0";
  container.style.overflowX = "auto";
  container.style.overflowY = "hidden";
  container.style.maxWidth = "100%";
  // macOS overlay scrollbars must sit below, not over, the MathML glyphs.
  container.style.padding = "4px 0 12px";
  container.style.scrollbarWidth = "thin";
  const thumb = isDarkMode()
    ? "rgba(203, 213, 225, 0.3)"
    : "rgba(100, 116, 139, 0.3)";
  container.style.scrollbarColor = `var(--math-scroll-thumb, ${thumb}) transparent`;
  return container;
}

/**
 * Fallback: show raw LaTeX in styled code element
 */
function renderMathFallback(
  doc: Document,
  parent: HTMLElement,
  content: string,
  displayMode: boolean,
): void {
  const code = doc.createElementNS(HTML_NS, "code") as HTMLElement;
  const dark = isDarkMode();
  code.style.background = dark ? "#343942" : "#f0f0f0";
  code.style.color = dark ? "#e6e6e6" : "#24292e";
  code.style.padding = "2px 6px";
  code.style.borderRadius = "3px";
  code.style.fontFamily = "monospace";
  code.style.fontSize = "0.9em";
  code.textContent = displayMode ? `$$${content}$$` : `$${content}$`;
  parent.appendChild(code);
}

/**
 * Render markdown content to DOM elements directly
 * This avoids XHTML parsing issues by building elements programmatically
 */
export function renderMarkdownToElement(
  element: HTMLElement,
  markdownContent: string,
  messageId?: string,
  options: MarkdownRenderOptions = {},
): void {
  const doc = element.ownerDocument;
  if (!doc) return;
  closeActiveEvidencePopover(doc);
  options = withRenderEvidence(options);
  element.textContent = "";

  const preparedContent = options.suppressSourceGroupCards
    ? stripSourceGroupMarkup(markdownContent)
    : markdownContent;

  // First, check for and render tool call cards
  const renderedPresentationArtifactKeys = new Set<string>();
  const remainingContent = renderToolCallCards(
    doc,
    element,
    preparedContent,
    messageId,
    options,
    renderedPresentationArtifactKeys,
  );

  // Presentation artifacts are a privileged, app-owned side channel. Render
  // them independently of assistant-authored markup so copied or fabricated
  // `<presentation-artifact>` tags cannot create or relocate file actions.
  renderPresentationArtifacts(
    doc,
    element,
    options,
    renderedPresentationArtifactKeys,
  );

  if (
    remainingContent &&
    !renderSourceGroupBlocks(doc, element, remainingContent, options)
  ) {
    renderMarkdownFragment(doc, element, remainingContent, options);
  }
  bindMathEquationReferences(element);
}

type MarkdownToken = ReturnType<typeof md.parse>[number];
type RenderedMarkdownBlock = { end: number; node: ChildNode };
interface StreamingPrefix {
  checkpointLength: number;
  offset: number;
  tokenCount: number;
}

interface StreamingFragment {
  prefix?: StreamingPrefix;
  text: string;
  tokens: MarkdownToken[];
  referenceDefinitions?: string;
}

interface StreamingParseState {
  lineMapIntact?: boolean;
  previous?: StreamingFragment;
  referenceDefinitions?: string;
  prefixEnd: number;
}

interface StreamingMarkdownView {
  host: HTMLElement;
  dark?: boolean;
  pendingCode?: MarkdownToken;
  evidence?: EvidenceReferenceIndex;
  fragments: StreamingFragment[];
  tokens: MarkdownToken[];
  blocks: RenderedMarkdownBlock[];
}

const streamingMarkdownViews = new WeakMap<
  HTMLElement,
  StreamingMarkdownView
>();

function getStreamingProseFragments(
  content: string,
  options: MarkdownRenderOptions,
): string[] | null {
  // Interactions and trusted cards depend on data supplied outside the text.
  if (
    options.presentationArtifacts?.size ||
    options.blockquoteAction ||
    options.enableAgentMaxPlanningIterationsSettingsLink ||
    (options.evidenceAction && options.evidenceRecords?.length)
  ) {
    return null;
  }
  if (options.suppressSourceGroupCards) {
    const start = content.lastIndexOf("<");
    if (
      start >= 0 &&
      content.length - start >= 3 &&
      content.length - start < "<source-group".length &&
      "<source-group".startsWith(content.slice(start).toLowerCase())
    )
      content = content.slice(0, start);
  }
  if (/<source-group\b/i.test(content)) {
    if (!options.suppressSourceGroupCards) return null;
    content = stripSourceGroupMarkup(content);
    if (/<source-group\b/i.test(content)) return null;
  }
  if (!content.includes("<tool-call")) return [content];
  if (!options.suppressToolCallCards) return null;
  const fragments = parseToolCallFragments(content);
  const prose: string[] = [];
  for (const fragment of fragments) {
    if (fragment.kind === "markdown") {
      prose.push(fragment.content);
    } else if (isPresentationToolCallEntry(fragment.entry)) {
      return null;
    }
  }
  return prose;
}

// A blank line alone is not a parse boundary inside lists, fences or math.
// Use the full block parser's line map and keep the last block live. Refresh
// the checkpoint occasionally so a long answer does not grow an unbounded tail.
const STREAMING_PREFIX_SIZE = 2048;

function findStreamingPrefix(
  text: string,
  tokens: MarkdownToken[],
): StreamingPrefix | undefined {
  if (text.length < STREAMING_PREFIX_SIZE || text.includes("\r")) return;
  let index = tokens.length - 1;
  while (index > 0 && (tokens[index].level !== 0 || !tokens[index].map))
    index--;
  const line = tokens[index]?.map?.[0];
  if (!index || !line) return;
  const raw = text.trimStart();
  let offset = 0;
  for (let i = 0; i < line; i++) {
    offset = raw.indexOf("\n", offset) + 1;
    if (!offset) return;
  }
  if (
    offset < STREAMING_PREFIX_SIZE ||
    !raw.startsWith("\n\n", offset - 2) ||
    !/^\S/.test(raw.slice(offset))
  )
    return;

  const prefix = raw.slice(0, offset);
  // Multiline transformations and unresolved delimiters may shift line maps
  // or consume a future closing delimiter across this boundary.
  if (
    prefix.includes("\0") ||
    prefix.includes("\\[") ||
    /&lt;evidence-ref|<\/?evidence-ref\b[^>]*$/i.test(prefix)
  )
    return;
  if (
    prefix.includes("`") &&
    prefix
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`[^`]+`/g, " ")
      .includes("`")
  )
    return;
  if (prefix.includes("$$")) {
    let displays = 0;
    for (let i = 0; i < index; i++) {
      if (tokens[i].type === "math_block") displays++;
    }
    if ((prefix.match(/\$\$/g)?.length ?? 0) !== displays * 2) return;
  }
  return {
    offset: text.length - raw.length + offset,
    tokenCount: index,
    checkpointLength: text.length,
  };
}

function parseStreamingFragment(
  text: string,
  options: MarkdownRenderOptions,
  previous?: StreamingFragment,
): StreamingFragment {
  if (previous?.text === text) return previous;
  const prefix = previous?.prefix;
  if (
    previous &&
    prefix &&
    text.length - prefix.checkpointLength < STREAMING_PREFIX_SIZE &&
    text.startsWith(previous.text)
  ) {
    const tail = text.slice(prefix.offset);
    // A definition anywhere in the tail can change links in earlier chapters.
    const tailState: StreamingParseState = { prefixEnd: 0 };
    const parsedTail = parseMarkdownFragment(tail, options, tailState);
    if (!tailState.referenceDefinitions) {
      return {
        text,
        prefix,
        tokens: previous.tokens.slice(0, prefix.tokenCount).concat(parsedTail),
      };
    }
  }
  const stream: StreamingParseState = {
    previous: previous?.prefix ? undefined : previous,
    prefixEnd: 0,
  };
  const tokens = parseMarkdownFragment(text, options, stream);
  return {
    text,
    tokens,
    referenceDefinitions: stream.referenceDefinitions,
    prefix:
      stream.lineMapIntact && !stream.referenceDefinitions
        ? findStreamingPrefix(text, tokens)
        : undefined,
  };
}

function sameBlockToken(left: MarkdownToken, right: MarkdownToken): boolean {
  return (
    left.type === right.type &&
    left.tag === right.tag &&
    left.nesting === right.nesting &&
    left.level === right.level &&
    left.markup === right.markup &&
    left.hidden === right.hidden &&
    left.content === right.content &&
    left.info === right.info &&
    (left.attrs === right.attrs ||
      JSON.stringify(left.attrs) === JSON.stringify(right.attrs))
  );
}

// On full parses and checkpoint refreshes, complete unchanged blocks
// skip the inline, linkify and typography passes. Link definitions are global.
md.core.ruler.after("block", "reuse_streaming_blocks", (state) => {
  const stream: StreamingParseState | undefined = state.env.stream;
  if (!stream) return;
  stream.referenceDefinitions = JSON.stringify(state.env.references);
  const previous = stream.previous;
  if (
    !previous ||
    previous.referenceDefinitions !== stream.referenceDefinitions
  )
    return;
  const limit = Math.min(previous.tokens.length, state.tokens.length);
  for (let index = 0; index < limit; index++) {
    const token = state.tokens[index];
    if (
      previous.tokens[index].map?.[0] !== token.map?.[0] ||
      !sameBlockToken(previous.tokens[index], token)
    )
      break;
    if (token.level === 0 && token.nesting !== 1) stream.prefixEnd = index + 1;
  }
  if (stream.prefixEnd) state.tokens = state.tokens.slice(stream.prefixEnd);
});

function sameMarkdownToken(left: MarkdownToken, right: MarkdownToken): boolean {
  if (left === right) return true;
  if (!sameBlockToken(left, right)) return false;
  if (
    left.type === "evidence_ref" &&
    JSON.stringify(left.meta.ids) !== JSON.stringify(right.meta.ids)
  )
    return false;
  const children = left.children;
  const nextChildren = right.children;
  return children && nextChildren
    ? children.length === nextChildren.length &&
        children.every((child, index) =>
          sameMarkdownToken(child, nextChildren[index]),
        )
    : children === nextChildren;
}

// A paragraph may contain already-typeset math and links before its growing
// text node. Only append when the parsed inlines and the actual DOM agree.
function appendParagraphTail(
  node: ChildNode,
  previous: MarkdownToken[],
  next: MarkdownToken[],
  start: number,
): boolean {
  if (
    previous[start].type !== "paragraph_open" ||
    next[start].type !== "paragraph_open"
  )
    return false;
  const before = previous[start + 1].children;
  const after = next[start + 1].children;
  if (!before?.length || before.length !== after?.length) return false;
  const last = before.length - 1;
  const oldText = before[last];
  const newText = after[last];
  const text = node.lastChild;
  if (
    oldText.type !== "text" ||
    newText.type !== "text" ||
    text?.nodeType !== 3 ||
    text.nodeValue !== oldText.content ||
    !newText.content.startsWith(oldText.content) ||
    /<evidence-ref\b/i.test(newText.content)
  )
    return false;
  for (let i = 0; i < last; i++) {
    if (!sameMarkdownToken(before[i], after[i])) return false;
  }
  (text as Text).appendData(newText.content.slice(oldText.content.length));
  return true;
}

// Reuse only complete direct children. A changed header, list style or
// earlier reference definition must still invalidate the affected rows.
function patchStreamingRows(
  node: ChildNode,
  previous: MarkdownToken[],
  next: MarkdownToken[],
  start: number,
  oldEnd: number,
  end: number,
  options: MarkdownRenderOptions,
): boolean {
  const kind = next[start].type;
  const table = kind === "table_open";
  if (!table && kind !== "bullet_list_open" && kind !== "ordered_list_open")
    return false;
  if (previous[start].type !== kind) return false;
  const parent = table
    ? (node as HTMLElement).querySelector("tbody")
    : (node as HTMLElement);
  if (!parent) return false;
  const rowType = table ? "tr_close" : "list_item_close";
  const level = table ? 2 : 1;
  const stop = end - level;
  let cursor = start;
  let retained = 0;
  let inBody = !table;
  for (let i = start; i < Math.min(oldEnd - level, stop); i++) {
    const token = next[i];
    if (!sameMarkdownToken(previous[i], token)) break;
    if (token.type === "tbody_open") inBody = true;
    if (inBody && token.type === rowType && token.level === level) {
      cursor = i + 1;
      retained++;
    }
  }
  if (!retained || parent.children.length < retained) return false;
  while (parent.children.length > retained) parent.lastElementChild!.remove();
  appendMarkdownTokens(
    parent.ownerDocument,
    parent,
    next.slice(cursor, stop),
    options,
  );
  return true;
}

export function finishStreamingMarkdown(
  element: HTMLElement,
  content: string,
  messageId: string,
  options: MarkdownRenderOptions = {},
): void {
  const view = streamingMarkdownViews.get(element);
  if (!view || view.host.parentNode !== element) {
    renderMarkdownToElement(element, content, messageId, options);
    return;
  }
  options = withRenderEvidence(options);
  // Reconcile the final delta before attaching actions to validated references.
  renderStreamingMarkdownToElement(element, content, messageId, options, true);
  streamingMarkdownViews.delete(element);
  if (view.evidence && options.evidenceAction) {
    view.host
      .querySelectorAll<HTMLElement>("span[data-evidence-ref]")
      .forEach((citation) => {
        const wrapper = citation.parentElement!;
        const replacement = element.ownerDocument.createElementNS(
          HTML_NS,
          "div",
        ) as HTMLElement;
        appendEvidenceReference(
          element.ownerDocument,
          replacement,
          [citation.getAttribute("data-evidence-ref")!],
          options,
        );
        if (replacement.firstChild) wrapper.replaceWith(replacement.firstChild);
        else wrapper.remove();
      });
  }
}

/**
 * Keep unchanged blocks mounted while reconciling the live Markdown tail.
 */
export function renderStreamingMarkdownToElement(
  element: HTMLElement,
  content: string,
  messageId?: string,
  options: MarkdownRenderOptions = {},
  finishing = false,
): void {
  const doc = element.ownerDocument;
  if (!doc) return;
  let view = streamingMarkdownViews.get(element);
  if (!view || view.host.parentNode !== element) {
    const host = doc.createElementNS(HTML_NS, "div") as HTMLElement;
    element.textContent = "";
    element.appendChild(host);
    view = { host, fragments: [], tokens: [], blocks: [] };
    streamingMarkdownViews.set(element, view);
  }
  const { host } = view;
  options = withRenderEvidence(options);
  const prose = getStreamingProseFragments(
    content,
    finishing ? { ...options, evidenceAction: undefined } : options,
  );
  if (prose === null) {
    view.fragments = [];
    view.tokens = [];
    view.blocks = [];
    view.evidence = undefined;
    view.pendingCode = undefined;
    renderMarkdownToElement(host, content, messageId, options);
    return;
  }
  const evidence = options[renderEvidenceIndex] ?? emptyEvidenceIndex;
  const priorEvidence = view.evidence;
  const sameEvidence =
    priorEvidence === evidence ||
    (priorEvidence?.records.length === evidence.records.length &&
      evidence.records.every(
        (record, index) =>
          record.id === priorEvidence.records[index].id &&
          record.quote === priorEvidence.records[index].quote,
      ));
  view.evidence = evidence;

  // Each tool boundary is also a Markdown parse boundary in the final answer.
  const fragments = prose.map((text, index) => {
    const previous = sameEvidence ? view.fragments[index] : undefined;
    return parseStreamingFragment(text, options, previous);
  });
  view.fragments = fragments;
  const tokens =
    fragments.length === 1
      ? fragments[0].tokens
      : fragments.flatMap((fragment) => fragment.tokens);

  // Auto-detection tries every language. Run it once when the code block
  // leaves the live tail or when the turn finishes.
  const last = tokens[tokens.length - 1];
  const deferred =
    !finishing &&
    (last?.type === "fence" || last?.type === "code_block") &&
    !hljs.getLanguage(last.info.trim())
      ? last
      : undefined;
  if (deferred) options = { ...options, [pendingCode]: deferred };
  const dark = isDarkMode();
  const blockEnds: number[] = [];
  let depth = 0;
  tokens.forEach((token, index) => {
    depth += token.nesting;
    if (depth === 0) blockEnds.push(index + 1);
  });

  let keep = 0;
  let unchangedBlocks = 0;
  let start = 0;
  if (
    sameEvidence &&
    view.dark === dark &&
    host.childNodes.length === view.blocks.length
  ) {
    for (const block of view.blocks) {
      const end = blockEnds[keep];
      if (!end || host.childNodes[keep] !== block.node) break;
      let index = start;
      while (
        index < Math.min(end, block.end) &&
        (view.tokens[index] === view.pendingCode) ===
          (tokens[index] === deferred) &&
        sameMarkdownToken(view.tokens[index], tokens[index])
      )
        index++;
      if (index < block.end || end !== block.end) {
        if (
          (block.end === start + 3 &&
            end === block.end &&
            appendParagraphTail(block.node, view.tokens, tokens, start)) ||
          patchStreamingRows(
            block.node,
            view.tokens,
            tokens,
            start,
            block.end,
            end,
            options,
          )
        ) {
          start = end;
          keep++;
        }
        break;
      }
      start = block.end;
      keep++;
      unchangedBlocks = keep;
    }
  }

  if (keep === 0) host.textContent = "";
  else while (host.childNodes.length > keep) host.removeChild(host.lastChild!);

  appendMarkdownTokens(doc, host, tokens.slice(start), options);
  bindMathEquationReferences(host, unchangedBlocks);
  view.dark = dark;
  view.tokens = tokens;
  view.pendingCode = deferred;
  // Some ignored tokens produce no node. Rebuild those snapshots without
  // inferring a token-to-node mapping.
  view.blocks =
    host.childNodes.length === blockEnds.length
      ? blockEnds.map((end, index) => ({ end, node: host.childNodes[index] }))
      : [];
}

function appendBlockquoteAction(
  doc: Document,
  blockquote: HTMLElement,
  action: NonNullable<MarkdownRenderOptions["blockquoteAction"]>,
  sourceGroup?: SourceGroupActionContext,
): void {
  const quoteText = getBlockquoteActionText(blockquote).trim();
  if (!quoteText) {
    return;
  }

  const dark = isDarkMode();
  const button = doc.createElementNS(HTML_NS, "button") as HTMLElement;
  button.setAttribute("type", "button");
  button.setAttribute("title", action.title);
  button.setAttribute("data-blockquote-action", "true");
  button.textContent = action.label;
  Object.assign(button.style, {
    display: "inline-flex",
    alignItems: "center",
    marginTop: "6px",
    padding: "2px 7px",
    border: `1px solid ${dark ? "#4b5563" : "#d0d7de"}`,
    borderRadius: "6px",
    background: dark ? "#21262d" : "#f6f8fa",
    color: dark ? "#c9d1d9" : "#57606a",
    cursor: "pointer",
    fontSize: "11px",
    lineHeight: "1.4",
  });
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    void action.onClick(quoteText, sourceGroup);
  });
  blockquote.appendChild(button);
}

function getBlockquoteActionText(node: Node): string {
  if (
    node.nodeType === node.ELEMENT_NODE &&
    (node as Element).getAttribute("data-blockquote-action") === "true"
  ) {
    return "";
  }

  if (node.nodeType === node.TEXT_NODE) {
    return node.textContent || "";
  }

  let text = "";
  for (const child of Array.from(node.childNodes)) {
    if (child) {
      text += getBlockquoteActionText(child);
    }
  }
  return text;
}

function formatEvidenceLocation(record: EvidenceRecord): string {
  return [
    record.page
      ? getEvidenceLocaleString(
          "chat-evidence-page",
          { page: record.page },
          `Page ${record.page}`,
        )
      : "",
    record.section
      ? getEvidenceLocaleString(
          "chat-evidence-section",
          { section: record.section },
          `Section: ${record.section}`,
        )
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function getEvidenceLocaleString(
  key: string,
  args: Record<string, unknown>,
  fallback: string,
): string {
  try {
    const value = getString(key, { args });
    if (value && value !== key && !value.endsWith(`-${key}`)) return value;
  } catch {
    // A missing Fluent message can return its key instead of throwing.
  }
  return fallback;
}

function createEvidencePopover(
  doc: Document,
  record: EvidenceRecord,
  index: number,
  action: NonNullable<MarkdownRenderOptions["evidenceAction"]>,
): HTMLElement {
  const dark = isDarkMode();
  const border = dark ? "#3c4149" : "#e1e5eb";
  const muted = dark ? "#a4acb8" : "#697586";
  const card = doc.createElementNS(HTML_NS, "div") as HTMLElement;
  card.setAttribute("data-evidence-card", record.id);
  card.setAttribute("role", "dialog");
  const title = getEvidenceLocaleString(
    "chat-evidence-preview-title",
    { number: index + 1 },
    `Evidence [${index + 1}]`,
  );
  card.setAttribute("aria-label", title);
  card.setAttribute("tabindex", "-1");
  Object.assign(card.style, {
    display: "none",
    position: "fixed",
    zIndex: "2147483000",
    flexDirection: "column",
    width: "400px",
    maxWidth: "calc(100vw - 24px)",
    maxHeight: "min(460px, 65vh)",
    overflow: "hidden",
    boxSizing: "border-box",
    border: `1px solid ${border}`,
    borderRadius: "12px",
    background: dark ? "#25282e" : "#ffffff",
    color: dark ? "#e3e7ed" : "#303947",
    boxShadow: dark
      ? "0 12px 36px rgba(0,0,0,0.38)"
      : "0 10px 32px rgba(15,23,42,0.14)",
    fontFamily: "system-ui, sans-serif",
    fontSize: "13px",
    fontWeight: "400",
    lineHeight: "1.65",
    textAlign: "left",
    whiteSpace: "normal",
    outline: "none",
  });

  const header = doc.createElementNS(HTML_NS, "div") as HTMLElement;
  Object.assign(header.style, {
    flex: "0 0 auto",
    padding: "12px 14px 10px",
    borderBottom: `1px solid ${border}`,
  });
  const heading = doc.createElementNS(HTML_NS, "div") as HTMLElement;
  Object.assign(heading.style, {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
  });
  const label = doc.createElementNS(HTML_NS, "span") as HTMLElement;
  label.textContent = title;
  Object.assign(label.style, { fontSize: "13px", fontWeight: "650" });
  heading.appendChild(label);

  const close = doc.createElementNS(HTML_NS, "button") as HTMLElement;
  close.setAttribute("type", "button");
  close.setAttribute("data-evidence-close", record.id);
  close.setAttribute("aria-label", getString("chat-close"));
  Object.assign(close.style, {
    appearance: "none",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flex: "0 0 26px",
    width: "26px",
    height: "26px",
    minHeight: "0",
    maxHeight: "none",
    margin: "-3px -4px -3px 0",
    padding: "0",
    border: "none",
    borderRadius: "6px",
    background: "transparent",
    color: muted,
    cursor: "pointer",
  });
  const closeIcon = doc.createElementNS(SVG_NS, "svg");
  closeIcon.setAttribute("width", "14");
  closeIcon.setAttribute("height", "14");
  closeIcon.setAttribute("viewBox", "0 0 16 16");
  closeIcon.setAttribute("aria-hidden", "true");
  const closePath = doc.createElementNS(SVG_NS, "path");
  closePath.setAttribute("d", "m4 4 8 8M12 4l-8 8");
  closePath.setAttribute("stroke", "currentColor");
  closePath.setAttribute("stroke-width", "1.5");
  closePath.setAttribute("stroke-linecap", "round");
  closeIcon.appendChild(closePath);
  close.appendChild(closeIcon);
  close.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    closeActiveEvidencePopover(doc, true);
  });
  heading.appendChild(close);
  header.appendChild(heading);
  const location = formatEvidenceLocation(record);
  if (location) {
    const locationElement = doc.createElementNS(HTML_NS, "div") as HTMLElement;
    locationElement.setAttribute("data-evidence-location", record.id);
    locationElement.setAttribute("title", location);
    locationElement.textContent = location;
    Object.assign(locationElement.style, {
      marginTop: "3px",
      color: muted,
      fontSize: "11px",
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
    });
    header.appendChild(locationElement);
  }
  card.appendChild(header);

  const body = doc.createElementNS(HTML_NS, "div") as HTMLElement;
  body.setAttribute("data-evidence-body", record.id);
  Object.assign(body.style, {
    flex: "1 1 auto",
    minHeight: "0",
    overflowY: "auto",
    overscrollBehavior: "contain",
    scrollbarWidth: "thin",
    scrollbarColor: `${dark ? "#555d69" : "#c2c8d1"} transparent`,
    padding: "14px",
    background: dark ? "#202329" : "#fafbfc",
  });
  const quote = doc.createElementNS(HTML_NS, "blockquote") as HTMLElement;
  quote.setAttribute("data-evidence-quote", record.id);
  const { needsSourcePreview } = renderEvidenceExcerpt(
    quote,
    record.quote,
    muted,
  );
  Object.assign(quote.style, {
    margin: "0",
    padding: "0 0 0 11px",
    borderLeft: `2px solid ${dark ? "#515b6b" : "#d8dfe9"}`,
    overflowWrap: "anywhere",
    whiteSpace: "normal",
    fontSize: "13px",
    lineHeight: "1.75",
  });
  body.appendChild(quote);
  if (record.page && action.loadPagePreview) {
    const preview = doc.createElementNS(
      HTML_NS,
      "details",
    ) as HTMLDetailsElement;
    preview.setAttribute("data-evidence-page-preview", record.id);
    Object.assign(preview.style, {
      marginTop: "14px",
      borderTop: `1px solid ${border}`,
      paddingTop: "10px",
    });
    const summary = doc.createElementNS(HTML_NS, "summary") as HTMLElement;
    summary.textContent = getEvidenceLocaleString(
      "chat-evidence-page-preview",
      {},
      "Preview original PDF page",
    );
    Object.assign(summary.style, {
      cursor: "pointer",
      color: dark ? "#9abffd" : "#315f9b",
      fontSize: "12px",
    });
    preview.appendChild(summary);
    const content = doc.createElementNS(HTML_NS, "div") as HTMLElement;
    content.setAttribute("data-evidence-preview-content", record.id);
    content.setAttribute("aria-live", "polite");
    Object.assign(content.style, { marginTop: "10px", overflowX: "auto" });
    preview.appendChild(content);
    let loaded = false;
    let pending = false;
    const load = async (): Promise<void> => {
      if (!preview.open || loaded || pending || !card.parentNode) return;
      pending = true;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let cleanupImage = (): void => {};
      let failure: unknown;
      let timedOut = false;
      content.textContent = getEvidenceLocaleString(
        "chat-evidence-preview-loading",
        {},
        "Loading original page…",
      );
      try {
        const controller = createAbortController();
        evidencePreviewControllers.set(card, controller);
        const deadline = new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => {
            timedOut = true;
            reject(new Error("Page preview timed out"));
            controller.abort();
          }, 6000);
        });
        const withinDeadline = <T>(operation: () => Promise<T>): Promise<T> =>
          raceWithAbort(
            () => Promise.race([operation(), deadline]),
            controller.signal,
          );
        const src = await withinDeadline(() =>
          action.loadPagePreview!(record, controller.signal),
        );
        if (controller.aborted || !card.parentNode) return;
        if (!src?.startsWith("data:image/png;base64,"))
          throw new Error("PDF page unavailable");
        const image = doc.createElementNS(HTML_NS, "img") as HTMLImageElement;
        image.setAttribute(
          "alt",
          getEvidenceLocaleString(
            "chat-evidence-page",
            { page: record.page! },
            `Page ${record.page}`,
          ),
        );
        image.setAttribute("tabindex", "0");
        image.setAttribute("role", "button");
        const zoomLabel = getEvidenceLocaleString(
          "chat-evidence-preview-zoom",
          {},
          "Pinch to zoom, scroll with two fingers to pan, or click to toggle zoom",
        );
        image.setAttribute("aria-label", zoomLabel);
        image.setAttribute("title", zoomLabel);
        image.setAttribute("aria-pressed", "false");
        Object.assign(image.style, {
          display: "none",
          width: "100%",
          height: "auto",
          maxWidth: "none",
          background: "#fff",
          cursor: "zoom-in",
        });
        const imageReady = new Promise<void>((resolve, reject) => {
          const onLoad = (): void => resolve();
          const onError = (): void =>
            reject(new Error("PDF page image failed to load"));
          image.addEventListener("load", onLoad, { once: true });
          image.addEventListener("error", onError, { once: true });
          cleanupImage = () => {
            image.removeEventListener("load", onLoad);
            image.removeEventListener("error", onError);
          };
        });
        content.appendChild(image);
        image.setAttribute("src", src);
        await withinDeadline(() => imageReady);
        if (controller.aborted || !card.parentNode) return;
        content.textContent = "";
        image.style.display = "block";
        content.appendChild(image);
        setupEvidencePreviewZoom(content, image);
        loaded = true;
      } catch (error) {
        failure = error;
        // Keep the quote and its source action usable when a reader is unavailable.
      } finally {
        if (timeout !== undefined) clearTimeout(timeout);
        cleanupImage();
        pending = false;
        if (!loaded && card.parentNode) {
          content.textContent = "";
          const message = doc.createElementNS(HTML_NS, "span") as HTMLElement;
          const reason = timedOut
            ? "timeout"
            : failure instanceof PdfEvidencePreviewError
              ? failure.code
              : undefined;
          message.textContent = reason
            ? getEvidenceLocaleString(
                `chat-evidence-preview-error-${reason}`,
                {},
                {
                  attachment: "The source PDF attachment could not be found.",
                  reader: "Open this PDF in the reader, then retry.",
                  initializing:
                    "The PDF reader is still loading. Please retry shortly.",
                  page: "The cited page is outside this PDF's page range.",
                  render:
                    "The original PDF page could not be rendered. Retry or use View source.",
                  timeout: "Loading the original page timed out. Please retry.",
                }[reason],
              )
            : getEvidenceLocaleString(
                "chat-evidence-preview-unavailable",
                {},
                "Page preview unavailable. Use View source to inspect the original formula.",
              );
          content.appendChild(message);
          const retry = doc.createElementNS(HTML_NS, "button") as HTMLElement;
          retry.setAttribute("type", "button");
          retry.setAttribute("data-evidence-preview-retry", record.id);
          retry.textContent = getEvidenceLocaleString(
            "chat-evidence-preview-retry",
            {},
            "Retry",
          );
          Object.assign(retry.style, {
            display: "block",
            margin: "8px 0 0",
            padding: "4px 9px",
            maxHeight: "none",
            border: `1px solid ${border}`,
            borderRadius: "6px",
            background: "transparent",
            color: dark ? "#9abffd" : "#315f9b",
            cursor: "pointer",
            fontSize: "12px",
          });
          retry.addEventListener("click", () => {
            void load();
          });
          content.appendChild(retry);
        }
      }
    };
    preview.addEventListener("toggle", () => {
      void load();
    });
    body.appendChild(preview);
    if (needsSourcePreview) preview.open = true;
  }
  card.appendChild(body);

  const footer = doc.createElementNS(HTML_NS, "div") as HTMLElement;
  Object.assign(footer.style, {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "10px",
    flex: "0 0 auto",
    borderTop: `1px solid ${border}`,
    padding: "9px 14px",
  });
  const sourceKind = doc.createElementNS(HTML_NS, "span") as HTMLElement;
  sourceKind.textContent = getEvidenceLocaleString(
    "chat-evidence-pdf-source",
    {},
    "PDF passage",
  );
  Object.assign(sourceKind.style, { color: muted, fontSize: "11px" });
  footer.appendChild(sourceKind);
  const viewSource = doc.createElementNS(HTML_NS, "button") as HTMLElement;
  viewSource.setAttribute("type", "button");
  viewSource.setAttribute("data-evidence-source-action", record.id);
  Object.assign(viewSource.style, {
    appearance: "none",
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    height: "auto",
    minHeight: "28px",
    maxHeight: "none",
    margin: "0",
    padding: "4px 9px",
    border: `1px solid ${border}`,
    borderRadius: "6px",
    background: "transparent",
    color: dark ? "#9abffd" : "#315f9b",
    cursor: "pointer",
    fontSize: "12px",
    fontWeight: "550",
    lineHeight: "1.4",
  });
  viewSource.textContent = action.viewSourceLabel;
  viewSource.appendChild(createUiChevron(doc, { kind: "right", size: 12 }));
  viewSource.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    closeActiveEvidencePopover(doc);
    void Promise.resolve()
      .then(() => action.onClick(record))
      .catch((error: unknown) => {
        action.onError?.(
          error instanceof Error ? error : new Error(String(error)),
        );
      });
  });
  footer.appendChild(viewSource);
  card.appendChild(footer);
  return card;
}

const EVIDENCE_REF_INLINE_PATTERN = /<evidence-ref\b([^>]*?)\s*\/>/gi;

function appendInlineTextWithEvidenceRefs(
  doc: Document,
  parent: HTMLElement,
  content: string,
  options: MarkdownRenderOptions,
): void {
  if (!content) return;
  if (!EVIDENCE_REF_INLINE_PATTERN.test(content)) {
    parent.appendChild(doc.createTextNode(content));
    return;
  }

  EVIDENCE_REF_INLINE_PATTERN.lastIndex = 0;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = EVIDENCE_REF_INLINE_PATTERN.exec(content)) !== null) {
    if (match.index > lastIndex) {
      parent.appendChild(
        doc.createTextNode(content.slice(lastIndex, match.index)),
      );
    }
    appendEvidenceReference(
      doc,
      parent,
      parseEvidenceRefAttributeBody(match[1]),
      options,
    );
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < content.length) {
    parent.appendChild(doc.createTextNode(content.slice(lastIndex)));
  }
}

function appendEvidenceReference(
  doc: Document,
  parent: HTMLElement,
  ids: string[],
  options: MarkdownRenderOptions,
): void {
  const recordIndex = (options[renderEvidenceIndex] ?? emptyEvidenceIndex).byId;
  const resolved = ids
    .map((id) => recordIndex.get(id))
    .filter(
      (
        entry,
      ): entry is {
        record: EvidenceRecord;
        index: number;
      } => !!entry,
    );
  if (resolved.length === 0) return;

  const dark = isDarkMode();
  for (const { record, index } of resolved) {
    const wrapper = doc.createElementNS(HTML_NS, "span") as HTMLElement;
    wrapper.style.display = "inline-block";
    wrapper.style.position = "relative";
    wrapper.style.margin = "0 1px";
    wrapper.style.lineHeight = "1";
    wrapper.style.verticalAlign = "super";

    const citation = doc.createElementNS(
      HTML_NS,
      options.evidenceAction ? "button" : "span",
    ) as HTMLElement;
    citation.setAttribute("data-evidence-ref", record.id);
    citation.setAttribute(
      "title",
      options.evidenceAction?.citationTitle ||
        truncateInlineText(record.quote.replace(/\s+/g, " "), 180),
    );
    citation.style.display = "inline";
    citation.style.padding = "0 2px";
    citation.style.border = "none";
    citation.style.borderRadius = "4px";
    citation.style.background = "transparent";
    citation.style.color = dark ? "#79c0ff" : "#2563eb";
    citation.style.fontSize = "0.72em";
    citation.style.fontWeight = "650";
    citation.style.lineHeight = "1";
    citation.style.verticalAlign = "baseline";
    citation.textContent = `[${index + 1}]`;
    wrapper.appendChild(citation);

    const action = options.evidenceAction;
    if (action) {
      citation.setAttribute("type", "button");
      citation.setAttribute("aria-expanded", "false");
      citation.setAttribute("aria-haspopup", "dialog");
      citation.style.cursor = "pointer";

      citation.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const active = activeEvidencePopoverByDocument.get(doc);
        if (active?.citation === citation) {
          closeActiveEvidencePopover(doc);
          return;
        }

        closeActiveEvidencePopover(doc);
        const card = createEvidencePopover(doc, record, index, action);
        const host = doc.body || doc.documentElement || wrapper;
        host.appendChild(card);
        card.style.display = "flex";
        citation.setAttribute("aria-expanded", "true");
        activeEvidencePopoverByDocument.set(doc, { card, citation });
        ensureEvidencePopoverDismissListeners(doc);
        positionEvidencePopover(doc, citation, card);
        card.focus?.({ preventScroll: true });
      });
    }

    parent.appendChild(wrapper);
  }
}

/**
 * Build DOM elements from markdown-it tokens
 */
export function buildDOMFromTokens(
  doc: Document,
  tokens: ReturnType<typeof md.parse>,
  options: MarkdownRenderOptions = {},
): HTMLElement {
  const container = doc.createElementNS(HTML_NS, "div") as HTMLElement;
  const stack: HTMLElement[] = [container];

  for (const token of tokens) {
    const parent = stack[stack.length - 1];

    switch (token.type) {
      case "paragraph_open": {
        const p = doc.createElementNS(HTML_NS, "p") as HTMLElement;
        parent.appendChild(p);
        stack.push(p);
        break;
      }
      case "paragraph_close":
        stack.pop();
        break;

      case "heading_open": {
        const h = doc.createElementNS(HTML_NS, token.tag) as HTMLElement;
        parent.appendChild(h);
        stack.push(h);
        break;
      }
      case "heading_close":
        stack.pop();
        break;

      case "bullet_list_open": {
        const ul = doc.createElementNS(HTML_NS, "ul") as HTMLElement;
        parent.appendChild(ul);
        stack.push(ul);
        break;
      }
      case "bullet_list_close":
        stack.pop();
        break;

      case "ordered_list_open": {
        const ol = doc.createElementNS(HTML_NS, "ol") as HTMLElement;
        parent.appendChild(ol);
        stack.push(ol);
        break;
      }
      case "ordered_list_close":
        stack.pop();
        break;

      case "list_item_open": {
        const li = doc.createElementNS(HTML_NS, "li") as HTMLElement;
        parent.appendChild(li);
        stack.push(li);
        break;
      }
      case "list_item_close":
        stack.pop();
        break;

      case "blockquote_open": {
        const bq = doc.createElementNS(HTML_NS, "blockquote") as HTMLElement;
        const darkBq = isDarkMode();
        bq.style.borderLeft = `3px solid ${darkBq ? "#444" : chatColors.blockquoteBorder}`;
        bq.style.paddingLeft = "10px";
        bq.style.margin = "10px 0";
        bq.style.color = darkBq ? "#a0a0a0" : chatColors.blockquoteText;
        parent.appendChild(bq);
        stack.push(bq);
        break;
      }
      case "blockquote_close": {
        const blockquote = stack.pop();
        if (blockquote && options.blockquoteAction) {
          appendBlockquoteAction(
            doc,
            blockquote,
            options.blockquoteAction,
            options.sourceGroupContext,
          );
        }
        break;
      }

      case "code_block":
      case "fence": {
        const lang = token.info?.trim() || "";
        if (!lang && containsInlineMathDelimiters(token.content)) {
          renderProseWithInlineMath(doc, parent, token.content, options);
          break;
        }

        const pre = doc.createElementNS(HTML_NS, "pre") as HTMLElement;
        const code = doc.createElementNS(HTML_NS, "code") as HTMLElement;

        // Apply dark/light theme styles
        const dark = isDarkMode();
        pre.style.background = dark ? "#1e1e1e" : "#f6f8fa";
        pre.style.color = dark ? "#d4d4d4" : "#24292e";
        pre.style.padding = "12px";
        pre.style.borderRadius = "6px";
        pre.style.overflow = "auto";
        pre.style.fontSize = "13px";
        pre.style.fontFamily =
          "'SF Mono', Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace";
        pre.style.lineHeight = "1.45";
        pre.style.margin = "8px 0";

        if (token === options[pendingCode]) {
          code.textContent = token.content;
        } else {
          try {
            let highlighted: string;
            if (lang && hljs.getLanguage(lang)) {
              highlighted = hljs.highlight(token.content, {
                language: lang,
              }).value;
            } else {
              highlighted = hljs.highlightAuto(token.content).value;
            }
            // Safely convert highlight.js HTML to DOM elements
            renderHighlightedCode(doc, code, highlighted, dark);
          } catch {
            // Fallback to plain text if highlighting fails
            code.textContent = token.content;
          }
        }
        pre.appendChild(code);
        parent.appendChild(pre);
        break;
      }

      case "hr": {
        const hr = doc.createElementNS(HTML_NS, "hr") as HTMLElement;
        const darkHr = isDarkMode();
        hr.style.border = "none";
        hr.style.borderTop = `1px solid ${darkHr ? "#444" : chatColors.hrBorder}`;
        hr.style.margin = "15px 0";
        parent.appendChild(hr);
        break;
      }

      case "table_open": {
        const wrapper = doc.createElementNS(HTML_NS, "div") as HTMLElement;
        wrapper.setAttribute("class", "md-table-scroll");
        Object.assign(wrapper.style, {
          display: "block",
          width: "100%",
          maxWidth: "100%",
          minWidth: "0",
          boxSizing: "border-box",
          overflowX: "auto",
          margin: "10px 0",
        });

        const table = doc.createElementNS(HTML_NS, "table") as HTMLElement;
        table.setAttribute("class", "md-table");
        table.style.borderCollapse = "collapse";
        table.style.width = "100%";
        // MathML cannot wrap: let intrinsic cell widths expand inside the scroller.
        table.style.maxWidth = "none";
        table.style.tableLayout = "auto";
        table.style.fontSize = "12px";
        wrapper.appendChild(table);
        parent.appendChild(wrapper);
        stack.push(table);
        break;
      }
      case "table_close":
        stack.pop();
        break;

      case "thead_open": {
        const thead = doc.createElementNS(HTML_NS, "thead") as HTMLElement;
        parent.appendChild(thead);
        stack.push(thead);
        break;
      }
      case "thead_close":
        stack.pop();
        break;

      case "tbody_open": {
        const tbody = doc.createElementNS(HTML_NS, "tbody") as HTMLElement;
        parent.appendChild(tbody);
        stack.push(tbody);
        break;
      }
      case "tbody_close":
        stack.pop();
        break;

      case "tr_open": {
        const tr = doc.createElementNS(HTML_NS, "tr") as HTMLElement;
        parent.appendChild(tr);
        stack.push(tr);
        break;
      }
      case "tr_close":
        stack.pop();
        break;

      case "th_open": {
        const th = doc.createElementNS(HTML_NS, "th") as HTMLElement;
        const darkTh = isDarkMode();
        th.style.border = `1px solid ${darkTh ? "#444" : chatColors.tableBorder}`;
        th.style.padding = "8px";
        th.style.background = darkTh ? "#2d2d2d" : chatColors.tableBg;
        th.style.fontWeight = "bold";
        th.style.textAlign = "left";
        th.style.verticalAlign = "top";
        th.style.wordBreak = "break-word";
        th.style.overflowWrap = "anywhere";
        th.style.whiteSpace = "normal";
        parent.appendChild(th);
        stack.push(th);
        break;
      }
      case "th_close":
        stack.pop();
        break;

      case "td_open": {
        const td = doc.createElementNS(HTML_NS, "td") as HTMLElement;
        const darkTd = isDarkMode();
        td.style.border = `1px solid ${darkTd ? "#444" : chatColors.tableBorder}`;
        td.style.padding = "8px";
        td.style.verticalAlign = "top";
        td.style.wordBreak = "break-word";
        td.style.overflowWrap = "anywhere";
        td.style.whiteSpace = "normal";
        parent.appendChild(td);
        stack.push(td);
        break;
      }
      case "td_close":
        stack.pop();
        break;

      case "inline":
        if (token.children) {
          renderInlineTokens(doc, parent, token.children, options);
        }
        break;

      case "softbreak":
        parent.appendChild(doc.createTextNode(" "));
        break;

      case "hardbreak":
        parent.appendChild(doc.createElementNS(HTML_NS, "br"));
        break;

      case "math_block": {
        const mathDiv = createDisplayMathContainer(doc, "div");
        renderMathToElement(doc, mathDiv, token.content, true);
        parent.appendChild(mathDiv);
        break;
      }
    }
  }

  return container;
}

/**
 * Render inline tokens (text, bold, italic, code, links, etc.)
 */
export function renderInlineTokens(
  doc: Document,
  parent: HTMLElement,
  tokens: ReturnType<typeof md.parse>,
  options: MarkdownRenderOptions = {},
): void {
  options = withRenderEvidence(options);
  const stack: HTMLElement[] = [parent];

  for (const token of tokens) {
    const current = stack[stack.length - 1];

    switch (token.type) {
      case "text":
        appendInlineTextWithEvidenceRefs(doc, current, token.content, options);
        break;

      case "html_inline": {
        const markup = token.content.trim().toLowerCase();
        if (markup === "<strong>") {
          const strong = doc.createElementNS(HTML_NS, "strong") as HTMLElement;
          current.appendChild(strong);
          stack.push(strong);
          break;
        }
        if (markup === "</strong>") {
          const top = stack[stack.length - 1];
          if (top && top.tagName?.toLowerCase() === "strong") {
            stack.pop();
          }
          break;
        }
        if (markup === "<em>") {
          const em = doc.createElementNS(HTML_NS, "em") as HTMLElement;
          current.appendChild(em);
          stack.push(em);
          break;
        }
        if (markup === "</em>") {
          const top = stack[stack.length - 1];
          if (top && top.tagName?.toLowerCase() === "em") {
            stack.pop();
          }
          break;
        }
        break;
      }

      case "strong_open": {
        const strong = doc.createElementNS(HTML_NS, "strong") as HTMLElement;
        current.appendChild(strong);
        stack.push(strong);
        break;
      }
      case "strong_close":
        stack.pop();
        break;

      case "em_open": {
        const em = doc.createElementNS(HTML_NS, "em") as HTMLElement;
        current.appendChild(em);
        stack.push(em);
        break;
      }
      case "em_close":
        stack.pop();
        break;

      case "s_open": {
        const s = doc.createElementNS(HTML_NS, "s") as HTMLElement;
        current.appendChild(s);
        stack.push(s);
        break;
      }
      case "s_close":
        stack.pop();
        break;

      case "code_inline": {
        const codeInline = doc.createElementNS(HTML_NS, "code") as HTMLElement;
        const darkInline = isDarkMode();
        codeInline.style.background = darkInline ? "#343942" : "#f0f0f0";
        codeInline.style.color = darkInline ? "#e6e6e6" : "#24292e";
        codeInline.style.padding = "2px 6px";
        codeInline.style.borderRadius = "3px";
        codeInline.style.fontFamily = "monospace";
        codeInline.style.fontSize = "0.9em";
        codeInline.textContent = token.content;
        current.appendChild(codeInline);
        break;
      }

      case "link_open": {
        const a = doc.createElementNS(HTML_NS, "a") as HTMLAnchorElement;
        const href = token.attrGet("href");
        const tokenTitle = token.attrGet("title");
        if (href === AGENT_MAX_PLANNING_ITERATIONS_SETTINGS_HREF) {
          a.href = "#";
          if (options.enableAgentMaxPlanningIterationsSettingsLink) {
            a.setAttribute(
              "data-paperchat-settings-target",
              "agent-max-planning-iterations",
            );
            a.style.cursor = "pointer";
            a.addEventListener("click", (event) => {
              event.preventDefault();
              event.stopPropagation();
              openAgentMaxPlanningIterationsSettings();
            });
          } else {
            // Internal app actions are inert in untrusted model markdown.
            a.addEventListener("click", (event) => event.preventDefault());
          }
        } else {
          const safeHref = resolveSafeExternalMarkdownHref(href);
          if (safeHref) {
            a.href = safeHref;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            a.title = tokenTitle || safeHref;
            a.style.cursor = "pointer";
            a.addEventListener("click", (event) => {
              event.preventDefault();
              event.stopPropagation();
              const selectedText = doc.defaultView
                ?.getSelection?.()
                ?.toString()
                .trim();
              if (selectedText) {
                return;
              }
              openExternalMarkdownHref(safeHref);
            });
          } else {
            a.href = "#";
            a.addEventListener("click", (event) => event.preventDefault());
          }
        }
        const darkLink = isDarkMode();
        a.style.color = darkLink ? "#58a6ff" : chatColors.markdownLink;
        a.style.textDecoration = "underline";
        current.appendChild(a);
        stack.push(a);
        break;
      }
      case "link_close":
        stack.pop();
        break;

      case "math_inline": {
        const isInTableCell = ["td", "th"].includes(
          parent.tagName.toLowerCase(),
        );
        if (
          !isInTableCell &&
          shouldPromoteInlineMathToDisplayBlock(token.markup, token.content)
        ) {
          const mathBlock = createDisplayMathContainer(doc, "span");
          renderMathToElement(doc, mathBlock, token.content, true);
          current.appendChild(mathBlock);
          break;
        }
        const mathSpan = doc.createElementNS(HTML_NS, "span") as HTMLElement;
        if (isInTableCell) {
          // Keep cell wrapping rules from shrinking MathML's intrinsic width.
          Object.assign(mathSpan.style, {
            display: "inline-block",
            whiteSpace: "nowrap",
            overflowWrap: "normal",
            wordBreak: "normal",
          });
        }
        // Keep ordinary inline math in displayMode: false to avoid
        // <math display="block"> breaking paragraph flow in Firefox.
        const forceDisplayMode = DISPLAY_ONLY_MATH_PATTERN.test(token.content);
        renderMathToElement(doc, mathSpan, token.content, forceDisplayMode);
        current.appendChild(mathSpan);
        break;
      }

      case "evidence_ref": {
        const ids = Array.isArray((token.meta as { ids?: unknown })?.ids)
          ? ((token.meta as { ids: unknown[] }).ids.filter(
              (id): id is string => typeof id === "string",
            ) as string[])
          : [];
        appendEvidenceReference(doc, current, ids, options);
        break;
      }

      case "softbreak":
        current.appendChild(doc.createTextNode(" "));
        break;

      case "hardbreak":
        current.appendChild(doc.createElementNS(HTML_NS, "br"));
        break;
    }
  }
}

/**
 * Highlight.js color themes for syntax highlighting
 */
const highlightColors = {
  light: {
    keyword: "#d73a49", // red - if, const, return
    string: "#032f62", // dark blue - "strings"
    number: "#005cc5", // blue - 123
    comment: "#6a737d", // gray - // comments
    function: "#6f42c1", // purple - function names
    class: "#6f42c1", // purple - class names
    variable: "#e36209", // orange - variables
    operator: "#d73a49", // red - =, +, -
    punctuation: "#24292e", // black - {, }, (, )
    property: "#005cc5", // blue - object properties
    builtin: "#005cc5", // blue - built-in functions
    attr: "#22863a", // green - attributes
    tag: "#22863a", // green - HTML tags
    selector: "#6f42c1", // purple - CSS selectors
    type: "#d73a49", // red - type names
    literal: "#005cc5", // blue - true, false, null
    meta: "#6a737d", // gray - meta info
    regexp: "#032f62", // dark blue - regex
    symbol: "#e36209", // orange - symbols
  },
  dark: {
    keyword: "#ff7b72", // red - if, const, return
    string: "#a5d6ff", // light blue - "strings"
    number: "#79c0ff", // blue - 123
    comment: "#8b949e", // gray - // comments
    function: "#d2a8ff", // purple - function names
    class: "#d2a8ff", // purple - class names
    variable: "#ffa657", // orange - variables
    operator: "#ff7b72", // red - =, +, -
    punctuation: "#c9d1d9", // light gray - {, }, (, )
    property: "#79c0ff", // blue - object properties
    builtin: "#79c0ff", // blue - built-in functions
    attr: "#7ee787", // green - attributes
    tag: "#7ee787", // green - HTML tags
    selector: "#d2a8ff", // purple - CSS selectors
    type: "#ff7b72", // red - type names
    literal: "#79c0ff", // blue - true, false, null
    meta: "#8b949e", // gray - meta info
    regexp: "#a5d6ff", // light blue - regex
    symbol: "#ffa657", // orange - symbols
  },
} as const;

/**
 * Map highlight.js class names to color keys
 */
const classToColorKey: Record<string, keyof typeof highlightColors.light> = {
  "hljs-keyword": "keyword",
  "hljs-string": "string",
  "hljs-number": "number",
  "hljs-comment": "comment",
  "hljs-function": "function",
  "hljs-class": "class",
  "hljs-variable": "variable",
  "hljs-operator": "operator",
  "hljs-punctuation": "punctuation",
  "hljs-property": "property",
  "hljs-built_in": "builtin",
  "hljs-attr": "attr",
  "hljs-tag": "tag",
  "hljs-selector-tag": "selector",
  "hljs-selector-class": "selector",
  "hljs-selector-id": "selector",
  "hljs-type": "type",
  "hljs-literal": "literal",
  "hljs-meta": "meta",
  "hljs-regexp": "regexp",
  "hljs-symbol": "symbol",
  "hljs-title": "function",
  "hljs-title.function_": "function",
  "hljs-title.class_": "class",
  "hljs-params": "variable",
  "hljs-name": "tag",
  "hljs-attribute": "attr",
  "hljs-doctag": "keyword",
  "hljs-template-variable": "variable",
  "hljs-template-tag": "tag",
  "hljs-subst": "variable",
  "hljs-section": "function",
  "hljs-link": "string",
  "hljs-bullet": "punctuation",
  "hljs-addition": "attr",
  "hljs-deletion": "keyword",
  "hljs-quote": "comment",
  "hljs-selector-attr": "attr",
  "hljs-selector-pseudo": "selector",
  "hljs-strong": "keyword",
  "hljs-emphasis": "comment",
  "hljs-code": "string",
};

/**
 * Safely render highlight.js HTML output to DOM elements
 * This parses the HTML string and builds DOM elements manually to avoid innerHTML
 */
function renderHighlightedCode(
  doc: Document,
  parent: HTMLElement,
  html: string,
  dark: boolean,
): void {
  const colors = dark ? highlightColors.dark : highlightColors.light;

  // Simple regex-based parser for highlight.js output
  // highlight.js only outputs: text, <span class="hljs-xxx">text</span>, and nested spans
  let pos = 0;
  const len = html.length;

  while (pos < len) {
    // Check for span tag
    if (html.startsWith("<span", pos)) {
      const classMatch = html.slice(pos).match(/^<span class="([^"]+)">/);
      if (classMatch) {
        const className = classMatch[1];
        const openTagEnd = pos + classMatch[0].length;

        // Find the matching closing tag (handle nesting)
        let depth = 1;
        let closePos = openTagEnd;
        while (depth > 0 && closePos < len) {
          if (html.startsWith("<span", closePos)) {
            depth++;
            const innerMatch = html.slice(closePos).match(/^<span[^>]*>/);
            closePos += innerMatch ? innerMatch[0].length : 5;
          } else if (html.startsWith("</span>", closePos)) {
            depth--;
            if (depth > 0) closePos += 7;
          } else {
            closePos++;
          }
        }

        // Extract inner content and create span
        const innerHtml = html.slice(openTagEnd, closePos);
        const span = doc.createElementNS(HTML_NS, "span") as HTMLElement;

        // Apply color based on class
        const colorKey = classToColorKey[className];
        if (colorKey && colors[colorKey]) {
          span.style.color = colors[colorKey];
        }

        // Recursively render inner content
        renderHighlightedCode(doc, span, innerHtml, dark);
        parent.appendChild(span);

        pos = closePos + 7; // Skip past </span>
        continue;
      }
    }

    // Check for HTML entities
    if (html[pos] === "&") {
      const entityMatch = html
        .slice(pos)
        .match(/^&(amp|lt|gt|quot|#39|#x27|nbsp);/);
      if (entityMatch) {
        const entity = entityMatch[1];
        let char = "";
        switch (entity) {
          case "amp":
            char = "&";
            break;
          case "lt":
            char = "<";
            break;
          case "gt":
            char = ">";
            break;
          case "quot":
            char = '"';
            break;
          case "#39":
          case "#x27":
            char = "'";
            break;
          case "nbsp":
            char = "\u00A0";
            break;
          default:
            char = entityMatch[0];
        }
        parent.appendChild(doc.createTextNode(char));
        pos += entityMatch[0].length;
        continue;
      }
    }

    // Regular text - collect until next tag or entity
    let textEnd = pos;
    while (textEnd < len && html[textEnd] !== "<" && html[textEnd] !== "&") {
      textEnd++;
    }
    if (textEnd > pos) {
      parent.appendChild(doc.createTextNode(html.slice(pos, textEnd)));
      pos = textEnd;
    } else {
      // Single character that's not part of a tag or entity
      parent.appendChild(doc.createTextNode(html[pos]));
      pos++;
    }
  }
}
