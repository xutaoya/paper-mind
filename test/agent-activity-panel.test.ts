import { assert } from "chai";
import {
  buildAgentActivityItems,
  createAgentActivityPanel,
  createLiveTurnTokenTracker,
  finalizeAgentActivityPanel,
  splitReasoningIntoLines,
  updateAgentActivityPanel,
} from "../src/modules/ui/chat-panel/AgentActivityPanel.ts";
import type { ThemeColors } from "../src/modules/ui/chat-panel/types.ts";
import { formatTokenCount } from "../src/utils/tokens.ts";

class FakeNode {
  readonly style: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly children: FakeNode[] = [];
  readonly classes = new Set<string>();
  parentNode: FakeNode | null = null;
  isConnected = true;
  scrollHeight = 0;
  clientHeight = 0;
  offsetHeight = 0;
  scrollTop = 0;
  type = "";
  title = "";
  private _textContent = "";

  constructor(
    readonly ownerDocument: FakeDoc,
    readonly tagName: string,
  ) {}

  get className(): string {
    return [...this.classes].join(" ");
  }

  set className(val: string) {
    this.classes.clear();
    for (const part of val.split(/\s+/).filter(Boolean)) {
      this.classes.add(part);
    }
  }

  get classList() {
    return {
      add: (...names: string[]) => names.forEach((n) => this.classes.add(n)),
      remove: (...names: string[]) =>
        names.forEach((n) => this.classes.delete(n)),
      contains: (n: string) => this.classes.has(n),
      toggle: (n: string, force?: boolean) => {
        const next = force ?? !this.classes.has(n);
        if (next) this.classes.add(n);
        else this.classes.delete(n);
        return next;
      },
    };
  }

  get textContent(): string {
    return this._textContent;
  }

  set textContent(v: string) {
    this._textContent = v;
    if (v === "") this.children.length = 0;
  }

  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.children.indexOf(this);
    return idx >= 0 ? (this.parentNode.children[idx + 1] ?? null) : null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === "class") this.className = value;
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  appendChild(child: FakeNode): FakeNode {
    if (child.parentNode) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore(child: FakeNode, ref: FakeNode | null): FakeNode {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) {
      const prevIdx = child.parentNode.children.indexOf(child);
      if (prevIdx >= 0) child.parentNode.children.splice(prevIdx, 1);
    }
    const idx = this.children.indexOf(ref);
    child.parentNode = this;
    if (idx < 0) this.children.push(child);
    else this.children.splice(idx, 0, child);
    return child;
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  addEventListener(): void {}

  matches(selector: string): boolean {
    return selector
      .split(",")
      .map((part) => part.trim())
      .some((part) => {
        if (part.startsWith(".")) return this.classes.has(part.slice(1));
        const attrMatch = part.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
        if (attrMatch) {
          const [, key, expected] = attrMatch;
          const actual = this.attrs.get(key);
          return expected === undefined
            ? actual !== undefined
            : actual === expected;
        }
        return false;
      });
  }

  querySelectorAll(selector: string): FakeNode[] {
    const out: FakeNode[] = [];
    const walk = (node: FakeNode) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  closest(selector: string): FakeNode | null {
    if (this.matches(selector)) return this;
    let cur = this.parentNode;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
}

class FakeDoc {
  readonly head = new FakeNode(this, "head");
  readonly body = new FakeNode(this, "body");
  readonly documentElement = this.body;
  readonly defaultView = {
    matchMedia: () => ({ matches: false }),
    setTimeout: () => 0,
  };

  createElementNS(_ns: string, tag: string): FakeNode {
    return new FakeNode(this, tag);
  }

  createTextNode(text: string): FakeNode {
    const node = new FakeNode(this, "#text");
    node.textContent = text;
    return node;
  }
}

const dummyTheme = {
  textPrimary: "#222",
  textSecondary: "#555",
  textMuted: "#888",
  borderColor: "#ddd",
  toolbarBg: "#fff",
  buttonBg: "#f5f5f5",
  buttonHoverBg: "#eee",
} as unknown as ThemeColors;

describe("agent activity panel", function () {
  it("keeps growing after a stale usage report from an earlier tool round", function () {
    const track = createLiveTurnTokenTracker();
    const usage = { totalTokens: 265 };
    assert.equal(track(usage, "x".repeat(40), ""), 265);
    assert.equal(track(usage, "x".repeat(80), ""), 275);
    assert.equal(track(usage, "x".repeat(120), ""), 285);
    assert.deepEqual(usage, { totalTokens: 265 });
  });

  it("counts newly generated text even when prompt usage exceeds its estimate", function () {
    const track = createLiveTurnTokenTracker();
    const usage = { inputTokens: 300_000, outputTokens: 265 };
    assert.equal(track(usage, "x".repeat(40), ""), 300_265);
    assert.equal(track(usage, "x".repeat(44), ""), 300_266);
    assert.equal(track(usage, "x".repeat(44), "abcd"), 300_267);
    assert.equal(formatTokenCount(300_267), (300_267).toLocaleString());
  });

  it("anchors to each new API report without counting the same text twice", function () {
    const track = createLiveTurnTokenTracker();
    assert.equal(track({ totalTokens: 265 }, "x".repeat(40), ""), 265);
    assert.equal(track({ totalTokens: 265 }, "x".repeat(80), ""), 275);
    assert.equal(track({ totalTokens: 550 }, "x".repeat(80), ""), 550);
    assert.equal(track({ totalTokens: 550 }, "x".repeat(120), ""), 560);
  });

  it("estimates both reasoning and answer output without billing tool-result cards", function () {
    const track = createLiveTurnTokenTracker();
    assert.equal(track(undefined, "abcd", "efgh"), 2);
    const card = `<tool-call status="completed"><tool-result>${"x".repeat(10_000)}</tool-result></tool-call>`;
    assert.equal(track(undefined, "abcd", `efgh${card}`), 2);
    assert.equal(track(undefined, "abcd", `efgh${card}ijkl`), 3);
  });

  it("handles split tool markers, corrections and resumed prose", function () {
    const track = createLiveTurnTokenTracker();
    const prefix = "abcd<tool-ca";
    track(undefined, "", prefix);
    const open = prefix + 'll status="calling">';
    track(undefined, "", open);
    track(undefined, "", open + "x".repeat(5000));
    assert.equal(
      track(
        undefined,
        "",
        open + "x".repeat(5000) + "</tool-call>" + "y".repeat(40),
      ),
      11,
    );
    assert.equal(track(undefined, "", "z".repeat(64)), 16);
  });

  it("does not freeze at rounded large-number display boundaries", function () {
    const track = createLiveTurnTokenTracker();
    for (const base of [10_000, 100_000, 1_000_000]) {
      assert.equal(track({ totalTokens: base }, "", ""), base);
      const next = track({ totalTokens: base }, "abcd", "");
      assert.equal(next, base + 1);
      assert.notEqual(formatTokenCount(next!), formatTokenCount(base));
    }
  });

  it("does not invent progress when neither text nor provider usage changes", function () {
    const track = createLiveTurnTokenTracker();
    const count = track({ totalTokens: 265 }, "abcd", "");
    for (let index = 0; index < 10; index++) {
      assert.equal(track({ totalTokens: 265 }, "abcd", ""), count);
    }
  });

  it("preserves a live estimate on correction and isolates a new turn", function () {
    const track = createLiveTurnTokenTracker();
    assert.equal(track(undefined, "x".repeat(8000), ""), 2000);
    assert.equal(track({ totalTokens: 265 }, "x".repeat(8000), ""), 2000);
    assert.equal(track({ totalTokens: 265 }, "replaced", ""), 2000);
    assert.isUndefined(createLiveTurnTokenTracker()(undefined, "", ""));
  });

  it("splits long single-paragraph reasoning into sentence lines", function () {
    const reasoning =
      "First sentence here with enough words to make the paragraph longer than the threshold. " +
      "Second sentence follows with additional detail about the same topic. " +
      "Third sentence ends the reasoning block for this test case.";
    const lines = splitReasoningIntoLines(reasoning);
    assert.isAtLeast(lines.length, 2);
    assert.include(lines[0], "First sentence");
  });

  it("builds mixed items with reasoning lines before tool calls", function () {
    const content = [
      '<tool-call status="completed" expand-key="ws-1">',
      "<tool-name>web_search</tool-name>",
      '<tool-args>{"query":"transformer attention"}</tool-args>',
      "<tool-status>Done</tool-status>",
      "<tool-result>query: transformer attention\nsources:\n- Attention Is All You Need — https://example.com</tool-result>",
      "</tool-call>",
    ].join("");

    const items = buildAgentActivityItems("Line one\nLine two", content);
    assert.equal(items.length, 3);
    assert.equal(items[0].kind, "text");
    assert.equal(items[1].kind, "text");
    assert.equal(items[2].kind, "tool");
    if (items[2].kind === "tool") {
      assert.equal(items[2].entry.toolName, "web_search");
      assert.equal(items[2].status, "complete");
    }
  });

  it("caps reasoning lines while working", function () {
    const reasoning = Array.from(
      { length: 20 },
      (_, index) => `line ${index + 1}`,
    ).join("\n");
    const items = buildAgentActivityItems(reasoning, "", { isWorking: true });
    assert.equal(items.filter((item) => item.kind === "text").length, 12);
    if (items[0].kind === "text") {
      assert.equal(items[0].content, "line 9");
    }
  });

  it("omits tool rows when execution plan already lists steps", function () {
    const content = [
      '<tool-call status="completed" expand-key="ra-1">',
      "<tool-name>read_artifact</tool-name>",
      "<tool-status>Done</tool-status>",
      "</tool-call>",
    ].join("");

    const items = buildAgentActivityItems("Thinking line", content, {
      hideToolActivityRows: true,
    });
    assert.deepEqual(
      items.map((item) => item.kind),
      ["text"],
    );
  });

  it("collapses empty working viewport instead of reserving a 180px blank gap and grows to auto once items arrive", function () {
    const prevZotero = (globalThis as { Zotero?: unknown }).Zotero;
    const prevAddon = (globalThis as { addon?: unknown }).addon;
    (globalThis as { Zotero?: unknown }).Zotero = {
      getMainWindow: () => null,
    };
    (globalThis as { addon?: unknown }).addon = {
      data: {
        locale: {
          current: {
            formatMessagesSync: (keys: Array<{ id: string }>) =>
              keys.map((k) => ({ value: k.id, attributes: null })),
          },
        },
      },
    };
    try {
      const doc = new FakeDoc();
      const host = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
      const panel = createAgentActivityPanel(
        doc as unknown as Document,
        dummyTheme,
        {
          messageId: "msg-codex-1",
          reasoning: "",
          content: "我先核对原文里的公式和图。",
          isWorking: true,
          turnUsage: { totalTokens: 29133 },
        },
      ) as unknown as FakeNode;
      host.appendChild(panel);

      const disclosure = panel.querySelector(
        "[data-agent-activity-disclosure]",
      )!;
      const viewport = panel.querySelector(
        ".paperchat-agent-activity-viewport",
      )!;
      assert.equal(disclosure.style.display, "none");
      assert.equal(viewport.style.height, "0px");

      // Streaming updates without reasoning or visible tools must stay collapsed
      updateAgentActivityPanel(
        host as unknown as HTMLElement,
        "msg-codex-1",
        "",
        "我先核对原文里的公式和图。",
        true,
        { totalTokens: 29133 },
        false,
      );
      assert.equal(disclosure.style.display, "none");
      assert.equal(viewport.style.height, "0px");

      // Once reasoning arrives while working, disclosure opens with height: auto (capped by maxHeight)
      updateAgentActivityPanel(
        host as unknown as HTMLElement,
        "msg-codex-1",
        "Inspecting equation 4 in the paper.",
        "我先核对原文里的公式和图。",
        true,
        { totalTokens: 29200 },
        false,
      );
      assert.equal(disclosure.style.display, "block");
      assert.equal(viewport.style.height, "auto");

      // Finalizing a turn with no reasoning and no tool calls hides the panel
      finalizeAgentActivityPanel(
        host as unknown as HTMLElement,
        "msg-codex-1",
        "",
        "最终回答。",
        { totalTokens: 29500 },
      );
      assert.equal(panel.style.display, "none");
      assert.equal(disclosure.style.display, "none");
      assert.equal(viewport.style.height, "0px");
    } finally {
      (globalThis as { Zotero?: unknown }).Zotero = prevZotero;
      (globalThis as { addon?: unknown }).addon = prevAddon;
    }
  });

  it("shows a non-expandable summary with reasoning tokens when the model thought without summary text", function () {
    const prevZotero = (globalThis as { Zotero?: unknown }).Zotero;
    const prevAddon = (globalThis as { addon?: unknown }).addon;
    (globalThis as { Zotero?: unknown }).Zotero = {
      getMainWindow: () => null,
    };
    (globalThis as { addon?: unknown }).addon = {
      data: {
        locale: {
          current: {
            formatMessagesSync: (
              keys: Array<{ id: string; args?: Record<string, unknown> }>,
            ) =>
              keys.map((k) => {
                if (k.id === "paperchat-chat-agent-activity-duration-sec") {
                  return { value: `${k.args?.n}s`, attributes: null };
                }
                if (k.id === "paperchat-chat-agent-activity-summary-thought") {
                  return {
                    value: `Thought for ${k.args?.duration}`,
                    attributes: null,
                  };
                }
                if (
                  k.id ===
                  "paperchat-chat-agent-activity-reasoning-token-suffix"
                ) {
                  return {
                    value: `· ${k.args?.tokens} reasoning tokens`,
                    attributes: null,
                  };
                }
                if (k.id === "paperchat-chat-agent-activity-token-suffix") {
                  return {
                    value: `· ${k.args?.tokens} tokens`,
                    attributes: null,
                  };
                }
                return { value: k.id, attributes: null };
              }),
          },
        },
      },
    };
    try {
      const doc = new FakeDoc();
      const host = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
      const panel = createAgentActivityPanel(
        doc as unknown as Document,
        dummyTheme,
        {
          messageId: "msg-codex-meta",
          reasoning: "",
          content: "Final answer.",
          isWorking: false,
          activityStartedAt: 1000,
          activityEndedAt: 4000,
          turnUsage: { reasoningTokens: 139, totalTokens: 19369 },
        },
      ) as unknown as FakeNode;
      host.appendChild(panel);

      const summaryBtn = panel.querySelector(
        ".paperchat-agent-activity-summary",
      )! as FakeNode & { disabled?: boolean };
      const summaryText = panel.querySelector(
        "[data-agent-activity-summary-text]",
      )!;
      const disclosure = panel.querySelector(
        "[data-agent-activity-disclosure]",
      )!;
      const chevron = summaryBtn.children[1];

      assert.equal(summaryBtn.style.display, "inline-flex");
      assert.equal(summaryBtn.disabled, true);
      assert.equal(
        summaryBtn.getAttribute("data-agent-activity-static"),
        "true",
      );
      assert.equal(chevron.style.display, "none");
      assert.equal(disclosure.style.display, "none");
      assert.equal(
        summaryText.textContent,
        "Thought for 3s · 139 reasoning tokens · 19k tokens",
      );

      // Finalizing a working panel with reasoningTokens keeps the static status visible
      const workingPanel = createAgentActivityPanel(
        doc as unknown as Document,
        dummyTheme,
        {
          messageId: "msg-codex-working-meta",
          reasoning: "",
          content: "",
          isWorking: true,
          activityStartedAt: 1000,
        },
      ) as unknown as FakeNode;
      host.appendChild(workingPanel);
      finalizeAgentActivityPanel(
        host as unknown as HTMLElement,
        "msg-codex-working-meta",
        "",
        "Final answer.",
        { reasoningTokens: 250, totalTokens: 5000 },
      );
      assert.equal(workingPanel.style.display, "block");
      const finalizedBtn = workingPanel.querySelector(
        ".paperchat-agent-activity-summary",
      )! as FakeNode & { disabled?: boolean };
      assert.equal(finalizedBtn.disabled, true);
      assert.include(
        workingPanel.querySelector("[data-agent-activity-summary-text]")!
          .textContent,
        "250 reasoning tokens",
      );
    } finally {
      (globalThis as { Zotero?: unknown }).Zotero = prevZotero;
      (globalThis as { addon?: unknown }).addon = prevAddon;
    }
  });
});
