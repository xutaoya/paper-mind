import { assert } from "chai";
import type { ChatMessage } from "../src/modules/chat/index.ts";
import { providerSupportsToolCalling } from "../src/modules/providers/provider-capabilities.ts";
import { darkTheme } from "../src/modules/ui/chat-panel/ChatPanelTheme.ts";
import {
  createMessageElement,
  collapseDockedExecutionPlan,
  cancelPendingHistoryRender,
  ensureRenderedMessage,
  findRenderedMessageElement,
  renderMessages,
  scrollToAndHighlightMessage,
  updateUserInputRequestView,
  updateExecutionPlanView,
} from "../src/modules/ui/chat-panel/MessageRenderer.ts";
import {
  buildNoteSummaryDestinationRequestArgs,
  createNoteSummaryContext,
} from "../src/modules/chat/note-summary-destination.ts";
import {
  buildReplyNoteSummaryPrompt,
  canSummarizeAssistantReply,
  collectNoteSummarySourceItemKeys,
  hasConversationMessages,
  resolveNoteSummarySourceItem,
  shouldResetSummaryButtonBusyState,
} from "../src/modules/ui/chat-panel/NoteSummaryActions.ts";
import {
  syncSessionNavigationState,
  updateAttachmentsPreviewDisplay,
} from "../src/modules/ui/chat-panel/ChatPanelEvents.ts";

interface RectInit {
  top: number;
  height: number;
}

class FakeElement {
  readonly style: Record<string, string> = {
    backgroundColor: "",
    borderRadius: "",
    boxShadow: "",
    position: "",
    transition: "",
  };
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  readonly listeners = new Map<string, Array<(event: any) => void>>();
  parentElement: FakeElement | null = null;
  readonly dataset: Record<string, string> = {};
  readonly classList = {
    add: (...names: string[]) =>
      this.setAttribute(
        "class",
        [...new Set([...this.classNames(), ...names])].join(" "),
      ),
    remove: (...names: string[]) =>
      this.setAttribute(
        "class",
        this.classNames()
          .filter((name) => !names.includes(name))
          .join(" "),
      ),
    contains: (name: string) => this.classNames().includes(name),
  };

  private classNames(): string[] {
    return (this.getAttribute("class") || "").split(/\s+/).filter(Boolean);
  }

  get className(): string {
    return this.getAttribute("class") || "";
  }

  set className(value: string) {
    this.setAttribute("class", value);
  }
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  offsetHeight = 0;
  disabled = false;
  value = "";
  checked = false;
  type = "";
  name = "";
  placeholder = "";
  autocomplete = "";
  private textValue = "";
  private rect: RectInit = { top: 0, height: 0 };

  constructor(
    readonly ownerDocument: FakeDocument,
    readonly tagName: string,
  ) {}

  get childElementCount(): number {
    return this.children.length;
  }

  get childNodes(): FakeElement[] {
    return this.children;
  }

  get textContent(): string {
    return this.textValue;
  }

  set textContent(value: string) {
    this.textValue = value;
    if (value === "") {
      this.children.length = 0;
    }
  }

  setRect(rect: RectInit): void {
    this.rect = rect;
  }

  getBoundingClientRect(): DOMRect {
    return {
      top: this.rect.top,
      bottom: this.rect.top + this.rect.height,
      height: this.rect.height,
      left: 0,
      right: 0,
      width: 0,
      x: 0,
      y: this.rect.top,
      toJSON: () => ({}),
    };
  }

  appendChild(child: FakeElement): FakeElement {
    // Mirror DOM DocumentFragment semantics: appending a fragment moves its
    // children into this node and leaves the fragment empty.
    if (child.tagName === "#fragment") {
      for (const grandChild of [...child.children]) {
        this.appendChild(grandChild);
      }
      child.children.length = 0;
      return child;
    }
    child.remove();
    child.parentElement = this;
    this.children.push(child);
    if (
      this.tagName === "select" &&
      !this.value &&
      child.tagName === "option"
    ) {
      this.value = child.value;
    }
    return child;
  }

  get firstChild(): FakeElement | null {
    return this.children[0] || null;
  }

  insertBefore(child: FakeElement, reference: FakeElement | null): FakeElement {
    if (child.tagName === "#fragment") {
      for (const item of [...child.children])
        this.insertBefore(item, reference);
      return child;
    }
    child.remove();
    const index = reference ? this.children.indexOf(reference) : -1;
    child.parentElement = this;
    if (index < 0) this.children.push(child);
    else this.children.splice(index, 0, child);
    return child;
  }

  replaceChildren(...children: FakeElement[]): void {
    for (const child of this.children) child.parentElement = null;
    this.children.length = 0;
    for (const child of children) this.appendChild(child);
  }

  remove(): void {
    if (!this.parentElement) return;
    const index = this.parentElement.children.indexOf(this);
    if (index >= 0) this.parentElement.children.splice(index, 1);
    this.parentElement = null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  closest(selector: string): FakeElement | null {
    if (
      selector.startsWith(".") &&
      this.classNames().includes(selector.slice(1))
    )
      return this;
    return this.parentElement?.closest(selector) ?? null;
  }

  addEventListener(type: string, listener: (event: any) => void): void {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: (event: any) => void): void {
    const listeners = this.listeners.get(type) || [];
    this.listeners.set(
      type,
      listeners.filter((entry) => entry !== listener),
    );
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] || null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const matches = (element: FakeElement): boolean => {
      if (selector.startsWith("#")) {
        return element.getAttribute("id") === selector.slice(1);
      }
      if (selector.startsWith(".")) {
        return (element.getAttribute("class") || "")
          .split(/\s+/)
          .includes(selector.slice(1));
      }
      if (selector.startsWith("[")) {
        const attrOnly = selector.match(/^\[([^=\]]+)\]$/);
        if (attrOnly) {
          return element.hasAttribute(attrOnly[1]);
        }
        const attributes = [...selector.matchAll(/\[([^=\]]+)="([^"]*)"\]/g)];
        return attributes.every(
          (match) => element.getAttribute(match[1]) === match[2],
        );
      }
      return element.tagName === selector.toLowerCase();
    };
    const found: FakeElement[] = [];
    const visit = (element: FakeElement) => {
      for (const child of element.children) {
        if (matches(child)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }
}

class FakeDocument {
  readonly head: FakeElement;
  readonly documentElement: FakeElement;

  constructor() {
    this.head = new FakeElement(this, "head");
    this.documentElement = new FakeElement(this, "html");
  }

  createElementNS(_namespace: string, tagName: string): FakeElement {
    return new FakeElement(this, tagName.toLowerCase());
  }

  createElement(tagName: string): FakeElement {
    return new FakeElement(this, tagName.toLowerCase());
  }

  createDocumentFragment(): FakeElement {
    return new FakeElement(this, "#fragment");
  }

  createComment(value: string): FakeElement {
    const node = new FakeElement(this, "#comment");
    node.textContent = value;
    return node;
  }

  createTextNode(value: string): FakeElement {
    const node = new FakeElement(this, "#text");
    node.textContent = value;
    return node;
  }

  querySelector(selector: string): FakeElement | null {
    return this.documentElement.querySelector(selector);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.documentElement.querySelectorAll(selector);
  }
}

class AttachmentPreviewContainer extends FakeElement {
  constructor(
    doc: FakeDocument,
    private readonly preview: FakeElement,
  ) {
    super(doc, "div");
  }

  override querySelector(selector: string): FakeElement | null {
    return selector === "#chat-attachments-preview" ? this.preview : null;
  }
}

class FrameDocument extends FakeDocument {
  readonly frames = new Map<number, () => void>();
  private frameId = 0;
  readonly defaultView = {
    requestAnimationFrame: (callback: () => void) => {
      const id = ++this.frameId;
      this.frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      this.frames.delete(id);
    },
  };

  flushFrame(): void {
    const frames = [...this.frames];
    this.frames.clear();
    for (const [, callback] of frames) callback();
  }

  flushFrames(): void {
    for (let count = 0; this.frames.size > 0 && count < 20; count++)
      this.flushFrame();
    assert.equal(this.frames.size, 0, "frame work must remain bounded");
  }
}

function asElement(element: FakeElement): HTMLElement {
  return element as unknown as HTMLElement;
}

function message(
  id: string,
  overrides: Partial<ChatMessage> = {},
): ChatMessage {
  return {
    id,
    role: "user",
    content: "hello",
    timestamp: 1,
    ...overrides,
  };
}

describe("chat message exact navigation", function () {
  let originalAddon: unknown;
  let originalZotero: unknown;

  beforeEach(function () {
    originalZotero = (globalThis as { Zotero?: unknown }).Zotero;
    (globalThis as { Zotero?: unknown }).Zotero = { getMainWindow: () => null };
    originalAddon = (globalThis as { addon?: unknown }).addon;
    (globalThis as { addon?: unknown }).addon = {
      data: {
        locale: {
          current: {
            formatMessagesSync: ([request]: Array<{ id: string }>) => [
              { value: request.id, attributes: null },
            ],
          },
        },
      },
    };
  });

  afterEach(function () {
    (globalThis as { Zotero?: unknown }).Zotero = originalZotero;
    (globalThis as { addon?: unknown }).addon = originalAddon;
  });

  it("lets users reopen the docked checklist while answer updates continue", function () {
    const doc = new FakeDocument();
    const container = new FakeElement(doc, "div");
    const panel = new FakeElement(doc, "div");
    panel.setAttribute("id", "chat-execution-plan-panel");
    container.appendChild(panel);
    const plan = {
      id: "plan-1",
      summary: "Read the paper and answer",
      status: "in_progress" as const,
      steps: [
        { id: "read", title: "Read paper", status: "completed" as const },
        { id: "answer", title: "Write answer", status: "in_progress" as const },
      ],
      createdAt: 1,
      updatedAt: 2,
    };

    // An answer callback may arrive before the checklist has mounted.
    collapseDockedExecutionPlan(asElement(container), "answer-1");
    updateExecutionPlanView(asElement(panel), darkTheme, plan);
    const root = panel.querySelector(".paperchat-todo-list-root")!;
    const trigger = root.querySelector(".paperchat-todo-list-trigger")!;
    const body = root.querySelector(".paperchat-todo-list-body")!;
    const click = () => {
      for (const listener of trigger.listeners.get("click") || []) {
        listener({ preventDefault() {}, stopPropagation() {} });
      }
    };

    collapseDockedExecutionPlan(
      asElement(container),
      "answer-1",
      '<tool-call status="calling">',
    );
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    collapseDockedExecutionPlan(asElement(container), "answer-1", "第一章");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(body.style.maxHeight, "0px");

    click();
    for (let i = 0; i < 5; i++) {
      collapseDockedExecutionPlan(asElement(container), "answer-1");
      updateExecutionPlanView(asElement(panel), darkTheme, {
        ...plan,
        updatedAt: 3 + i,
      });
      assert.equal(trigger.getAttribute("aria-expanded"), "true");
      assert.equal(body.style.maxHeight, "248px");
    }

    click();
    collapseDockedExecutionPlan(asElement(container), "answer-1");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    click();

    collapseDockedExecutionPlan(asElement(container), "answer-2");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    click();
    collapseDockedExecutionPlan(asElement(container), "answer-2");
    assert.equal(trigger.getAttribute("aria-expanded"), "true");

    updateExecutionPlanView(asElement(panel), darkTheme);
    updateExecutionPlanView(asElement(panel), darkTheme, plan);
    collapseDockedExecutionPlan(asElement(container), "answer-2");
    assert.equal(
      panel
        .querySelector(".paperchat-todo-list-trigger")!
        .getAttribute("aria-expanded"),
      "false",
    );
  });

  describe("target-first lazy history", function () {
    let doc: FrameDocument;
    let history: FakeElement;
    let messages: ChatMessage[];
    const ids = () =>
      history
        .querySelectorAll("[data-message-id]")
        .map((element) => element.getAttribute("data-message-id"));

    beforeEach(function () {
      doc = new FrameDocument();
      history = new FakeElement(doc, "div");
      history.scrollHeight = 1000;
      history.clientHeight = 300;
      history.setRect({ top: 0, height: 300 });
      messages = Array.from({ length: 200 }, (_, index) =>
        message(`message-${index}`),
      );
      renderMessages(asElement(history), null, messages, darkTheme);
    });

    afterEach(function () {
      cancelPendingHistoryRender(asElement(history));
    });

    it("paints a distant target before its neighbours without rendering intervening messages", function () {
      assert.deepEqual(ids(), ["message-198", "message-199"]);
      const tail = findRenderedMessageElement(
        asElement(history),
        "message-199",
      );
      let ready = false;
      ensureRenderedMessage(asElement(history), "message-20", (element) => {
        ready = !!element;
        assert.deepEqual(ids(), ["message-20", "message-198", "message-199"]);
      });
      assert.isFalse(ready);
      doc.flushFrame();
      assert.isTrue(ready);
      doc.flushFrames();
      assert.deepEqual(ids(), [
        "message-19",
        "message-20",
        "message-21",
        "message-198",
        "message-199",
      ]);
      assert.strictEqual(
        findRenderedMessageElement(asElement(history), "message-199"),
        tail,
      );
      assert.lengthOf(history.querySelectorAll(".paperchat-history-gap"), 2);
    });

    it("keeps only the last jump, including a jump to an already-rendered message", function () {
      const results: unknown[] = [];
      for (const id of ["message-20", "message-50", "message-199"]) {
        ensureRenderedMessage(asElement(history), id, (element, cancelled) => {
          results.push([
            id,
            element?.getAttribute("data-message-id") ?? null,
            !!cancelled,
          ]);
        });
      }
      doc.flushFrames();
      assert.deepEqual(results, [
        ["message-20", null, true],
        ["message-50", null, true],
        ["message-199", "message-199", false],
      ]);
      assert.deepEqual(ids(), ["message-198", "message-199"]);
    });

    it("cancels stale neighbour preloads after the target has painted", function () {
      let calls = 0;
      ensureRenderedMessage(asElement(history), "message-20", () => {
        calls++;
      });
      doc.flushFrame();
      ensureRenderedMessage(asElement(history), "message-50", () => {
        calls++;
      });
      doc.flushFrames();
      assert.equal(calls, 2);
      assert.deepEqual(ids(), [
        "message-20",
        "message-49",
        "message-50",
        "message-51",
        "message-198",
        "message-199",
      ]);
    });

    it("fills gaps in chronological order without duplicates and removes completed loaders", function () {
      messages = messages.slice(0, 12);
      renderMessages(asElement(history), null, messages, darkTheme);
      ensureRenderedMessage(asElement(history), "message-3", () => {});
      doc.flushFrames();
      for (let count = 0; count < messages.length; count++) {
        const control = history.querySelector(".paperchat-history-gap");
        if (!control) break;
        control.listeners.get("click")![0]({
          preventDefault() {},
          stopPropagation() {},
        });
        doc.flushFrames();
      }
      assert.deepEqual(
        ids(),
        messages.map((entry) => entry.id),
      );
      assert.isNull(history.querySelector(".paperchat-history-gap"));
      assert.lengthOf(history.listeners.get("scroll") || [], 0);
    });

    it("does not walk history for a missing ID", function () {
      let result: unknown = "pending";
      ensureRenderedMessage(asElement(history), "missing", (element) => {
        result = element;
      });
      assert.isNull(result);
      assert.equal(doc.frames.size, 0);
      assert.lengthOf(ids(), 2);
    });

    it("settles cancelled requests and releases frame work on rerender or panel close", function () {
      let cancelled = 0;
      const onReady = (
        _element: HTMLElement | null,
        wasCancelled?: boolean,
      ) => {
        if (wasCancelled) cancelled++;
      };
      ensureRenderedMessage(asElement(history), "message-20", onReady);
      renderMessages(
        asElement(history),
        null,
        [message("new-session")],
        darkTheme,
      );
      doc.flushFrames();
      assert.equal(cancelled, 1);
      assert.deepEqual(ids(), ["new-session"]);
      renderMessages(asElement(history), null, messages, darkTheme);
      ensureRenderedMessage(asElement(history), "message-10", onReady);
      cancelPendingHistoryRender(asElement(history));
      doc.flushFrames();
      assert.equal(cancelled, 2);
      assert.lengthOf(ids(), 2);
      assert.lengthOf(history.listeners.get("scroll") || [], 0);
    });

    it("loads one visible gap per frame when scrolling, not the entire history", function () {
      const scroll = history.listeners.get("scroll")![0];
      history.scrollTop = 10;
      for (let index = 0; index < 20; index++) scroll({});
      assert.equal(doc.frames.size, 1);
      assert.lengthOf(ids(), 2);
      doc.flushFrame();
      assert.deepEqual(ids(), ["message-197", "message-198", "message-199"]);
      assert.equal(doc.frames.size, 0);
    });

    it("reveals a batch of earlier messages when clicking Load earlier messages at the top and resists passive scroll clobbering", function () {
      history.scrollTop = 0;
      const control = history.querySelector(".paperchat-history-gap")!;
      assert.equal(control.getAttribute("data-gap-remaining"), "198");
      control.listeners.get("click")![0]({
        preventDefault() {},
        stopPropagation() {},
      });
      assert.equal(history.getAttribute("data-auto-scroll"), "false");
      // Passive scroll on the same frame must not override the explicit click load.
      const scroll = history.listeners.get("scroll")![0];
      history.scrollTop = 2;
      scroll({});
      doc.flushFrame();
      assert.deepEqual(ids(), [
        "message-192",
        "message-193",
        "message-194",
        "message-195",
        "message-196",
        "message-197",
        "message-198",
        "message-199",
      ]);
      // Scroll reveals the newly loaded batch at the top and updates remaining count.
      assert.equal(history.scrollTop, 0);
      const nextControl = history.querySelector(".paperchat-history-gap")!;
      assert.equal(nextControl.getAttribute("data-gap-remaining"), "192");
    });

    it("loads earlier messages when wheeling upward at scrollTop 0 and cleans up wheel listener", function () {
      history.scrollTop = 0;
      const wheel = history.listeners.get("wheel")?.[0];
      assert.isFunction(wheel);
      wheel!({ deltaY: -40 });
      doc.flushFrame();
      assert.deepEqual(ids(), ["message-197", "message-198", "message-199"]);
      cancelPendingHistoryRender(asElement(history));
      assert.lengthOf(history.listeners.get("wheel") || [], 0);
    });

    it("preserves user's loaded earlier messages when same session re-renders while scrolled up", function () {
      messages = messages.slice(0, 12);
      renderMessages(asElement(history), null, messages, darkTheme);
      history.scrollTop = 0;
      const control = history.querySelector(".paperchat-history-gap")!;
      control.listeners.get("click")![0]({
        preventDefault() {},
        stopPropagation() {},
      });
      doc.flushFrame();
      // Messages 4..11 are now rendered while user is scrolled up.
      const beforeIds = ids();
      assert.isAbove(beforeIds.length, 2);
      // Same session finishes streaming and triggers renderMessages again.
      renderMessages(asElement(history), null, messages, darkTheme);
      assert.deepEqual(ids(), beforeIds);
    });
  });

  it("clears only session-bound quotes and refreshes the target send state", function () {
    let attachmentState = {
      pendingImages: [
        {
          type: "base64" as const,
          data: "YWJj",
          mimeType: "image/png",
          name: "figure.png",
        },
      ],
      pendingFiles: [
        {
          type: "text" as const,
          name: "notes.txt",
          content: "keep me",
          mimeType: "text/plain",
        },
      ],
      pendingSelectedText: "keep selected text",
      pendingQuotedMessages: [
        {
          sessionId: "old-session",
          messageId: "old-assistant",
          role: "assistant" as const,
          preview: "old quote",
          contentSnapshot: "old quote",
          timestamp: 1,
        },
      ],
    };
    let previewUpdates = 0;
    const icon = {
      tagName: "span",
      style: {} as Record<string, string>,
      textContent: "■",
    };
    const attributes = new Map<string, string>();
    const root = {
      querySelector: (selector: string) =>
        selector === "#chat-message-input" ? { value: "" } : null,
    };
    const sendButton = {
      disabled: true,
      style: {} as Record<string, string>,
      title: "",
      querySelector: (selector: string) =>
        selector === "#chat-send-icon" ? icon : null,
      closest: () => root,
      setAttribute: (name: string, value: string) =>
        attributes.set(name, value),
    };
    const context = {
      getAttachmentState: () => attachmentState,
      setAttachmentState: (nextState: typeof attachmentState) => {
        attachmentState = nextState;
      },
      updateAttachmentsPreview: () => {
        previewUpdates += 1;
      },
    };
    const manager = {
      getActiveSession: () => ({ id: "presentation-target-session" }),
    };

    syncSessionNavigationState(
      context as any,
      sendButton as unknown as HTMLButtonElement,
      manager as any,
    );

    assert.deepEqual(attachmentState.pendingQuotedMessages, []);
    assert.lengthOf(attachmentState.pendingImages, 1);
    assert.lengthOf(attachmentState.pendingFiles, 1);
    assert.equal(attachmentState.pendingSelectedText, "keep selected text");
    assert.equal(previewUpdates, 1);
    assert.equal(icon.textContent, "↑");
    assert.equal(attributes.get("aria-label"), "paperchat-chat-send");
  });

  it("adds stable IDs to ordinary and system message wrappers", function () {
    const doc = new FakeDocument();
    const ordinary = createMessageElement(
      doc as unknown as Document,
      message('ordinary"] > *'),
      darkTheme,
    );
    const notice = createMessageElement(
      doc as unknown as Document,
      message("notice:id", {
        role: "system",
        isSystemNotice: true,
      }),
      darkTheme,
    );

    assert.equal(ordinary.getAttribute("data-message-id"), 'ordinary"] > *');
    assert.equal(notice.getAttribute("data-message-id"), "notice:id");
  });

  it("fires the render-complete callback after message wrappers exist", function () {
    const doc = new FakeDocument();
    const history = new FakeElement(doc, "div");
    history.scrollHeight = 100;
    history.clientHeight = 100;
    let renderedId: string | null = null;

    renderMessages(
      asElement(history),
      null,
      [message("rendered", { role: "system", isSystemNotice: true })],
      darkTheme,
      undefined,
      undefined,
      undefined,
      {
        onRenderComplete: () => {
          renderedId =
            history
              .querySelector("[data-message-id]")
              ?.getAttribute("data-message-id") ?? null;
        },
      },
    );

    assert.equal(renderedId, "rendered");
  });

  it("groups an adjacent failure into the interrupted assistant footer", async function () {
    const doc = new FakeDocument();
    const history = new FakeElement(doc, "div");
    history.scrollHeight = 100;
    history.clientHeight = 100;
    let retried = false;
    let rerolled = false;

    renderMessages(
      asElement(history),
      null,
      [
        message("assistant-1", {
          role: "assistant",
          content: "Partial answer",
          streamingState: "interrupted",
        }),
        message("notice-1", {
          role: "system",
          content: "Switched provider",
          isSystemNotice: true,
        }),
        message("error-1", {
          role: "error",
          content: "provider failed",
        }),
      ],
      darkTheme,
      "error-1",
      () => {
        rerolled = true;
      },
      undefined,
      {
        onRetry: () => {
          retried = true;
        },
      },
    );

    assert.lengthOf(history.querySelectorAll("[data-message-id]"), 1);
    const wrapper = history.querySelector("[data-message-id]")!;
    assert.equal(wrapper.getAttribute("data-message-id"), "assistant-1");
    const bubble = wrapper.children[0];
    const footer = bubble.children.at(-1)!;
    assert.equal(footer.getAttribute("data-interrupted-footer"), "true");
    assert.isNull(footer.getAttribute("aria-live"));
    assert.equal(footer.getAttribute("data-attached-error-id"), "error-1");
    assert.equal(
      footer.children[0].getAttribute("data-attached-system-notice-id"),
      "notice-1",
    );
    assert.lengthOf(footer.children, 2);
    assert.equal(footer.children[1].textContent, "⚠️ provider failed");

    const actions = wrapper.children[1];
    assert.lengthOf(actions.children, 3);
    assert.equal(
      actions.children[1].getAttribute("class"),
      "message-action-btn retry-btn",
    );
    assert.equal(
      actions.children[1].getAttribute("aria-label"),
      "paperchat-chat-retry",
    );
    assert.equal(
      actions.children[1].children[0].getAttribute("src"),
      "chrome://paperchat/content/icons/refresh.svg",
    );
    actions.children[1].listeners.get("click")?.[0]?.({
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    assert.isTrue(retried);
    assert.equal(actions.children[1].getAttribute("data-busy"), "true");
    assert.equal(actions.children[2].getAttribute("data-busy"), "true");
    assert.equal(actions.children[1].getAttribute("aria-busy"), "true");
    assert.equal(actions.children[2].getAttribute("aria-busy"), "true");
    assert.equal(
      actions.children[2].getAttribute("class"),
      "message-action-btn reroll-btn",
    );
    assert.equal(
      actions.children[2].getAttribute("aria-label"),
      "paperchat-chat-reroll-model",
    );
    assert.equal(
      actions.children[2].children[0].getAttribute("src"),
      "chrome://paperchat/content/icons/change.svg",
    );
    actions.children[2].listeners.get("click")?.[0]?.({
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    assert.isFalse(rerolled);

    await Promise.resolve();
    await Promise.resolve();
    assert.isNull(actions.children[1].getAttribute("data-busy"));
    assert.isNull(actions.children[2].getAttribute("data-busy"));

    actions.children[2].listeners.get("click")?.[0]?.({
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    assert.isTrue(rerolled);
  });

  it("shows an interrupted footer after restart without an error row", function () {
    const doc = new FakeDocument();
    const history = new FakeElement(doc, "div");
    history.scrollHeight = 100;
    history.clientHeight = 100;

    renderMessages(
      asElement(history),
      null,
      [
        message("assistant-after-restart", {
          role: "assistant",
          content: "Partial answer preserved after restart",
          streamingState: "interrupted",
        }),
      ],
      darkTheme,
    );

    const footer = history
      .querySelector("[data-message-id]")!
      .children[0].children.at(-1)!;
    assert.equal(footer.getAttribute("data-interrupted-footer"), "true");
    assert.isNull(footer.getAttribute("aria-live"));
    assert.equal(footer.children[0].textContent, "paperchat-chat-interrupted");
    assert.lengthOf(footer.children, 1);
  });

  it("projects a still-calling presentation card from an interrupted message", function () {
    const originalZotero = (globalThis as { Zotero?: unknown }).Zotero;
    (globalThis as { Zotero?: unknown }).Zotero = {
      getMainWindow: () => null,
    };
    const doc = new FakeDocument();
    const history = new FakeElement(doc, "div");
    history.scrollHeight = 100;
    history.clientHeight = 100;
    const startedAt = 1_000_000;
    const interruptedAt = startedAt + 45_000;

    try {
      renderMessages(
        asElement(history),
        null,
        [
          message("assistant-presentation-interrupted", {
            role: "assistant",
            timestamp: interruptedAt,
            content: `<tool-call status="calling" expand-key="presentation-interrupted" presentation-phase="rendering" presentation-stage="drafting" presentation-message="正在生成幻灯片" presentation-started-at="${startedAt}" presentation-stage-started-at="${startedAt + 10_000}" presentation-updated-at="${startedAt + 20_000}">
<tool-name>⏳ presentation</tool-name>
<tool-status>调用中...</tool-status>
</tool-call>`,
            presentationArtifacts: [
              {
                toolCallId: "presentation-interrupted-tool-call",
                localId: "presentation-interrupted",
                isDraft: true,
              },
            ],
            streamingState: "interrupted",
          }),
        ],
        darkTheme,
        undefined,
        undefined,
        undefined,
        {
          markdown: {
            presentationResumeAction: {
              label: "重新制作",
              busyLabel: "正在重新制作…",
              onResume: async () => undefined,
            },
          },
        },
      );

      const card = history.querySelector(
        '[data-presentation-progress-card="true"]',
      );
      const elapsed = history.querySelector(
        '[data-presentation-elapsed="true"]',
      );
      const resume = history.querySelector('[data-presentation-resume="true"]');
      assert.equal(
        card?.getAttribute("data-presentation-card-status"),
        "interrupted",
      );
      assert.equal(elapsed?.textContent, "Elapsed 00:45");
      assert.equal(resume?.textContent, "重新制作");
      assert.isNull(
        history.querySelector(
          '[data-presentation-indeterminate-progress="true"]',
        ),
      );
    } finally {
      (globalThis as { Zotero?: unknown }).Zotero = originalZotero;
    }
  });

  it("binds presentation resume to the clicked assistant message", async function () {
    const originalZotero = (globalThis as { Zotero?: unknown }).Zotero;
    (globalThis as { Zotero?: unknown }).Zotero = {
      getMainWindow: () => null,
    };
    const doc = new FakeDocument();
    const history = new FakeElement(doc, "div");
    history.scrollHeight = 100;
    history.clientHeight = 100;
    let resumedMessageId: string | null = null;

    try {
      renderMessages(
        asElement(history),
        null,
        [
          message("assistant-presentation-resume-target", {
            role: "assistant",
            timestamp: 1_045_000,
            content: `<tool-call status="calling" expand-key="presentation-resume-target" presentation-phase="rendering" presentation-stage="drafting" presentation-message="正在生成幻灯片" presentation-started-at="1000000" presentation-stage-started-at="1010000" presentation-updated-at="1020000">
<tool-name>⏳ presentation</tool-name>
<tool-status>调用中...</tool-status>
</tool-call>`,
            presentationArtifacts: [
              {
                toolCallId: "presentation-resume-target-tool-call",
                localId: "presentation-resume-target",
                isDraft: true,
              },
            ],
            streamingState: "interrupted",
          }),
        ],
        darkTheme,
        undefined,
        undefined,
        undefined,
        {
          markdown: {
            presentationResumeAction: {
              label: "重新制作",
              busyLabel: "正在重新制作…",
              onResume: async () => undefined,
            },
          },
          onResumePresentation: async (assistantMessageId) => {
            resumedMessageId = assistantMessageId;
          },
        },
      );

      const resume = history.querySelector('[data-presentation-resume="true"]');
      resume?.listeners.get("click")?.[0]?.({
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      });
      await Promise.resolve();
      assert.equal(resumedMessageId, "assistant-presentation-resume-target");
    } finally {
      (globalThis as { Zotero?: unknown }).Zotero = originalZotero;
    }
  });

  it("keeps the card cancel action during streaming message renders", async function () {
    const originalZotero = (globalThis as { Zotero?: unknown }).Zotero;
    (globalThis as { Zotero?: unknown }).Zotero = {
      getMainWindow: () => null,
    };
    const doc = new FakeDocument();
    const history = new FakeElement(doc, "div");
    history.scrollHeight = 100;
    history.clientHeight = 100;
    let cancelledMessageId: string | null = null;

    try {
      renderMessages(
        asElement(history),
        null,
        [
          message("assistant-presentation-cancel-target", {
            role: "assistant",
            content: `<tool-call status="calling" expand-key="presentation-cancel-target" presentation-phase="rendering" presentation-stage="drafting" presentation-message="正在生成幻灯片" presentation-started-at="1000000" presentation-stage-started-at="1010000" presentation-updated-at="1020000">
<tool-name>⏳ presentation</tool-name>
<tool-status>调用中...</tool-status>
</tool-call>`,
            presentationArtifacts: [
              {
                toolCallId: "presentation-cancel-target-tool-call",
                localId: "presentation-cancel-target",
                isDraft: true,
              },
            ],
            streamingState: "in_progress",
          }),
        ],
        darkTheme,
        undefined,
        undefined,
        undefined,
        {
          markdown: {
            presentationActiveToolCallIds: new Set([
              "presentation-cancel-target",
            ]),
            presentationCancelAction: {
              label: "取消制作",
              busyLabel: "正在取消…",
              onCancel: async () => undefined,
            },
          },
          onCancelPresentation: async (assistantMessageId) => {
            cancelledMessageId = assistantMessageId;
          },
        },
      );

      const cancel = history.querySelector('[data-presentation-cancel="true"]');
      cancel?.listeners.get("click")?.[0]?.({
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      });
      await Promise.resolve();
      assert.equal(cancelledMessageId, "assistant-presentation-cancel-target");
    } finally {
      (globalThis as { Zotero?: unknown }).Zotero = originalZotero;
    }
  });

  it("keeps the interrupted error footer after a later conversation turn", function () {
    const doc = new FakeDocument();
    const history = new FakeElement(doc, "div");
    history.scrollHeight = 100;
    history.clientHeight = 100;

    renderMessages(
      asElement(history),
      null,
      [
        message("assistant-1", {
          role: "assistant",
          content: "Partial answer",
          streamingState: "interrupted",
        }),
        message("error-1", { role: "error", content: "provider failed" }),
        message("user-2", { role: "user", content: "继续" }),
        message("assistant-2", {
          role: "assistant",
          content: "Completed continuation",
        }),
      ],
      darkTheme,
    );

    const footer = history
      .querySelector("[data-message-id]")!
      .children[0].children.at(-1)!;
    assert.equal(footer.getAttribute("data-interrupted-footer"), "true");
    assert.equal(footer.getAttribute("data-attached-error-id"), "error-1");
    assert.lengthOf(footer.children, 1);
    assert.equal(footer.children[0].textContent, "⚠️ provider failed");
  });

  it("keeps a standalone error bubble when there is no partial response", function () {
    const doc = new FakeDocument();
    const history = new FakeElement(doc, "div");
    history.scrollHeight = 100;
    history.clientHeight = 100;

    renderMessages(
      asElement(history),
      null,
      [message("error-1", { role: "error", content: "provider failed" })],
      darkTheme,
    );

    assert.lengthOf(history.querySelectorAll("[data-message-id]"), 1);
    assert.equal(
      history
        .querySelector("[data-message-id]")!
        .getAttribute("data-message-id"),
      "error-1",
    );
    assert.equal(
      history.querySelector("[data-message-id]")!.getAttribute("class"),
      "chat-message error-message",
    );
  });

  it("keeps external quota errors in the interrupted footer without upstream top-up actions", function () {
    const doc = new FakeDocument();
    const history = new FakeElement(doc, "div");
    history.scrollHeight = 100;
    history.clientHeight = 100;

    renderMessages(
      asElement(history),
      null,
      [
        message("assistant-1", {
          role: "assistant",
          content: "Partial answer",
          streamingState: "interrupted",
        }),
        message("quota-error-1", {
          role: "error",
          content: JSON.stringify({
            error: {
              code: "insufficient_user_quota",
              message: "quota exceeded",
            },
          }),
        }),
      ],
      darkTheme,
      "quota-error-1",
      () => undefined,
    );

    assert.lengthOf(history.querySelectorAll("[data-message-id]"), 1);
    const wrapper = history.querySelector("[data-message-id]")!;
    const footer = wrapper.children[0].children.at(-1)!;
    assert.equal(
      footer.children[0].textContent,
      '⚠️ {"error":{"code":"insufficient_user_quota","message":"quota exceeded"}}',
    );
    assert.lengthOf(footer.children, 1);
    assert.isNull(footer.querySelector(".paperchat-topup-btn"));
    const actions = wrapper.children[1];
    assert.lengthOf(actions.children, 2);
    assert.equal(
      actions.children[0].getAttribute("class"),
      "message-action-btn copy-message-btn",
    );
    assert.equal(
      actions.children[1].getAttribute("class"),
      "message-action-btn reroll-btn",
    );
  });

  it("offers add-to-item-note and restores its note-plus icon after success", async function () {
    const doc = new FakeDocument();
    const history = new FakeElement(doc, "div");
    history.scrollHeight = 100;
    history.clientHeight = 100;
    let summarizedMessageId: string | null = null;

    renderMessages(
      asElement(history),
      null,
      [
        message("assistant-to-summarize", {
          role: "assistant",
          content: "A completed answer",
        }),
      ],
      darkTheme,
      undefined,
      undefined,
      undefined,
      {
        onSummarizeReply: (messageId) => {
          summarizedMessageId = messageId;
          return "Added to item note";
        },
      },
    );

    const actions = history.querySelector("[data-message-id]")!.children[1];
    assert.lengthOf(actions.children, 2);
    const summaryButton = actions.children[1];
    assert.equal(
      summaryButton.getAttribute("class"),
      "message-action-btn summarize-reply-note-btn",
    );
    assert.equal(
      summaryButton.getAttribute("aria-label"),
      "paperchat-chat-summarize-reply-note",
    );
    assert.equal(
      summaryButton.children[0].getAttribute("src"),
      "chrome://paperchat/content/icons/note-plus.svg",
    );

    const originalSetTimeout = globalThis.setTimeout;
    let restoreIcon: (() => void) | undefined;
    globalThis.setTimeout = ((callback: () => void) => {
      restoreIcon = callback;
      return 1;
    }) as unknown as typeof setTimeout;
    try {
      summaryButton.listeners.get("click")?.[0]?.({
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      });
      assert.equal(summarizedMessageId, "assistant-to-summarize");
      assert.equal(summaryButton.getAttribute("aria-busy"), "true");

      await Promise.resolve();
      await Promise.resolve();
      assert.isNull(summaryButton.getAttribute("aria-busy"));
      assert.equal(summaryButton.getAttribute("title"), "Added to item note");
      assert.isFunction(restoreIcon);
      restoreIcon!();
      assert.equal(
        summaryButton.children[0].getAttribute("src"),
        "chrome://paperchat/content/icons/note-plus.svg",
      );
      assert.equal(
        summaryButton.getAttribute("title"),
        "paperchat-chat-summarize-reply-note",
      );
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }
  });

  it("unlocks the bookmark launcher when the dialog is presented, even before cancellation settles", async function () {
    const doc = new FakeDocument();
    const pending: Array<{ present: () => void; finish: () => void }> = [];
    const element = createMessageElement(
      doc as unknown as Document,
      message("bookmark-to-cancel", { role: "assistant", content: "Answer" }),
      darkTheme,
      false,
      false,
      undefined,
      undefined,
      {
        onBookmarkMessage: (_id, onPresent) =>
          new Promise<void>((resolve) => {
            pending.push({ present: onPresent!, finish: resolve });
          }),
      },
    ) as unknown as FakeElement;
    const button = element.querySelector(".bookmark-message-btn")!;
    const click = () =>
      button.listeners.get("click")![0]({
        preventDefault() {},
        stopPropagation() {},
      });
    click();
    assert.isTrue(button.disabled);
    click();
    assert.lengthOf(pending, 1);
    pending[0].present();
    assert.isFalse(button.disabled);
    assert.isNull(button.getAttribute("data-busy"));
    click();
    assert.lengthOf(pending, 2);
    assert.isTrue(button.disabled);
    pending[0].finish();
    await Promise.resolve();
    await Promise.resolve();
    assert.isTrue(
      button.disabled,
      "old cancellation must not unlock a newer launch",
    );
    pending[1].present();
    assert.isFalse(button.disabled);
    pending[1].finish();
    await Promise.resolve();
    assert.isNull(button.getAttribute("aria-busy"));
  });

  it("shows reply actions only after an active stream ends", function () {
    const doc = new FakeDocument();
    const reply = message("assistant-copy", {
      role: "assistant",
      content: "Partial answer",
      streamingState: "in_progress",
    });
    const render = (msg: ChatMessage) =>
      createMessageElement(
        doc as unknown as Document,
        msg,
        darkTheme,
        true,
      ) as unknown as FakeElement;

    assert.isNull(render(reply).querySelector(".message-actions"));
    assert.isNotNull(
      render({
        ...reply,
        content: "Complete answer",
        streamingState: undefined,
      }).querySelector(".copy-message-btn"),
    );
  });

  it("offers quoting for completed assistant replies", function () {
    const doc = new FakeDocument();
    const history = new FakeElement(doc, "div");
    history.scrollHeight = 100;
    history.clientHeight = 100;
    let quotedMessageId: string | null = null;

    renderMessages(
      asElement(history),
      null,
      [
        message("assistant-to-quote", {
          role: "assistant",
          content: "A completed answer",
        }),
      ],
      darkTheme,
      undefined,
      undefined,
      undefined,
      {
        onQuoteReply: (messageId) => {
          quotedMessageId = messageId;
        },
      },
    );

    const actions = history.querySelector("[data-message-id]")!.children[1];
    assert.lengthOf(actions.children, 2);
    const quoteButton = actions.children[1];
    assert.equal(
      quoteButton.getAttribute("class"),
      "message-action-btn quote-reply-btn",
    );
    assert.equal(
      quoteButton.getAttribute("aria-label"),
      "paperchat-chat-quote-reply",
    );
    assert.equal(
      quoteButton.children[0].getAttribute("src"),
      "chrome://paperchat/content/icons/quote.svg",
    );

    quoteButton.listeners.get("click")?.[0]?.({
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    assert.equal(quotedMessageId, "assistant-to-quote");
  });

  it("renders sent quote indicators in order and navigates by exact message ID", function () {
    const doc = new FakeDocument();
    const navigated: string[] = [];
    const userMessage = message("user-with-quotes", {
      quotedMessages: [
        {
          sessionId: "session-1",
          messageId: "assistant-1",
          role: "assistant",
          preview: "First answer",
          contentSnapshot: "First answer",
          timestamp: 1,
        },
        {
          sessionId: "session-1",
          messageId: "assistant-2",
          role: "assistant",
          preview: "Second answer",
          contentSnapshot: "Second answer",
          timestamp: 2,
        },
      ],
    });

    const wrapper = createMessageElement(
      doc as unknown as Document,
      userMessage,
      darkTheme,
      false,
      false,
      undefined,
      undefined,
      {
        onNavigateToQuotedMessage: (quote) => {
          navigated.push(quote.messageId);
        },
      },
    );

    const quotedReplies = wrapper.children[0].children[0];
    assert.equal(quotedReplies.getAttribute("class"), "message-quoted-replies");
    assert.deepEqual(
      quotedReplies.children.map((row) =>
        row.getAttribute("data-quoted-message-id"),
      ),
      ["assistant-1", "assistant-2"],
    );
    quotedReplies.children[1].listeners.get("click")?.[0]?.({
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    assert.deepEqual(navigated, ["assistant-2"]);
  });

  it("renders pending quotes as removable tags and images as thumbnails", function () {
    const doc = new FakeDocument();
    const preview = new FakeElement(doc, "div");
    const container = new AttachmentPreviewContainer(doc, preview);
    const removedQuotes: number[] = [];
    const removedImages: number[] = [];
    const navigated: string[] = [];

    updateAttachmentsPreviewDisplay(
      asElement(container),
      {
        pendingQuotedMessages: [
          {
            sessionId: "session-1",
            messageId: "assistant-1",
            role: "assistant",
            preview: "Quoted answer",
            contentSnapshot: "Quoted answer",
            timestamp: 1,
          },
        ],
        pendingImages: [
          {
            type: "base64",
            data: "YWJj",
            mimeType: "image/png",
            name: "figure.png",
          },
        ],
        pendingFiles: [],
        pendingSelectedText: null,
      },
      {
        onRemoveQuote: (index) => removedQuotes.push(index),
        onRemoveImage: (index) => removedImages.push(index),
        onNavigateQuote: (quote) => navigated.push(quote.messageId),
      },
    );

    assert.equal(preview.style.display, "flex");
    assert.lengthOf(preview.children, 2);
    const quoteTag = preview.children[0];
    assert.equal(quoteTag.getAttribute("class"), "pending-quoted-message");
    assert.equal(
      quoteTag.getAttribute("data-quoted-message-id"),
      "assistant-1",
    );
    quoteTag.listeners.get("click")?.[0]?.({});
    quoteTag.listeners.get("keydown")?.[0]?.({
      key: "Enter",
      target: quoteTag.children[1],
      currentTarget: quoteTag,
      preventDefault: () => assert.fail("nested keydown was prevented"),
    });
    quoteTag.children[1].listeners.get("click")?.[0]?.({
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    assert.deepEqual(navigated, ["assistant-1"]);
    assert.deepEqual(removedQuotes, [0]);

    const imageTag = preview.children[1];
    assert.equal(imageTag.getAttribute("class"), "pending-image-attachment");
    assert.equal(imageTag.children[0].tagName, "img");
    assert.equal(imageTag.children[0].style.width, "32px");
    assert.equal(imageTag.children[0].style.objectFit, "contain");
    assert.equal(imageTag.children[1].textContent, "figure.png");
    assert.equal(imageTag.style.width, "auto");
    assert.equal(
      imageTag.children[0].getAttribute("src"),
      "data:image/png;base64,YWJj",
    );
    imageTag.listeners.get("mouseenter")?.[0]?.({});
    assert.lengthOf(
      doc.documentElement.querySelectorAll(
        "[data-paperchat-image-hover-preview]",
      ),
      1,
    );
    imageTag.children[2].listeners.get("click")?.[0]?.({
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    assert.lengthOf(
      doc.documentElement.querySelectorAll(
        "[data-paperchat-image-hover-preview]",
      ),
      0,
    );
    assert.deepEqual(removedImages, [0]);
  });

  it("labels PDF screenshots by page, preserves uploaded names, and restores the composer fade when cleared", function () {
    (globalThis as any).addon.data.locale.current.formatMessagesSync = ([
      request,
    ]: Array<{ id: string; args?: { page: string } }>) => [
      {
        value: request.id.endsWith("chat-image-screenshot")
          ? `Page ${request.args?.page} screenshot`
          : request.id,
        attributes: null,
      },
    ];
    const doc = new FakeDocument();
    const preview = new FakeElement(doc, "div");
    const container = new AttachmentPreviewContainer(doc, preview);
    const state = {
      pendingImages: [
        {
          type: "base64" as const,
          data: "YWJj",
          mimeType: "image/png",
          name: "figure-screenshot-page-2.png",
        },
        {
          type: "url" as const,
          data: "https://example.com/image.jpg",
          mimeType: "image/jpeg",
          name: "Uploaded experiment comparison.jpg",
        },
      ],
      pendingFiles: [],
      pendingQuotedMessages: [],
      pendingSelectedText: null,
    };
    const removed: number[] = [];
    updateAttachmentsPreviewDisplay(asElement(container), state, {
      onRemoveImage: (index) => removed.push(index),
    });

    assert.equal(preview.getAttribute("data-has-attachments"), "true");
    const screenshot = preview.children[0];
    assert.equal(screenshot.children[1].textContent, "Page 2 screenshot");
    assert.equal(
      screenshot.children[0].getAttribute("alt"),
      "figure-screenshot-page-2.png",
    );
    const uploaded = preview.children[1];
    assert.equal(
      uploaded.children[1].textContent,
      "Uploaded experiment comparison.jpg",
    );
    assert.equal(
      uploaded.children[0].getAttribute("src"),
      "https://example.com/image.jpg",
    );
    uploaded.children[2].listeners.get("click")?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    assert.deepEqual(removed, [1]);

    updateAttachmentsPreviewDisplay(asElement(container), {
      ...state,
      pendingImages: [],
    });
    assert.equal(preview.style.display, "none");
    assert.equal(preview.getAttribute("data-has-attachments"), "false");
    assert.isEmpty(preview.children);
  });

  it("renders pending selected text with preview and remove button", function () {
    const doc = new FakeDocument();
    const preview = new FakeElement(doc, "div");
    const container = new AttachmentPreviewContainer(doc, preview);
    let removedSelectedText = false;
    const selectedText =
      "This is a long selected passage from the PDF that should be previewed.";

    updateAttachmentsPreviewDisplay(
      asElement(container),
      {
        pendingQuotedMessages: [],
        pendingImages: [],
        pendingFiles: [],
        pendingSelectedText: selectedText,
      },
      {
        onRemoveSelectedText: () => {
          removedSelectedText = true;
        },
      },
    );

    assert.equal(preview.style.display, "flex");
    assert.lengthOf(preview.children, 1);
    const selectedTag = preview.children[0];
    assert.equal(selectedTag.getAttribute("class"), "pending-selected-text");
    assert.equal(selectedTag.getAttribute("title"), selectedText);
    assert.lengthOf(selectedTag.children, 2);
    assert.include(
      selectedTag.children[0].textContent,
      selectedText.slice(0, 20),
    );
    selectedTag.children[1].listeners.get("click")?.[0]?.({
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    assert.isTrue(removedSelectedText);
  });

  it("summarizes only usable conversation messages", function () {
    const user = message("user-1", { role: "user" });
    const completedAssistant = message("assistant-1", {
      role: "assistant",
      content: "Answer",
    });
    const streamingAssistant = message("assistant-streaming", {
      role: "assistant",
      content: "Partial",
      streamingState: "in_progress",
    });
    const apiOnlyAssistant = message("assistant-api-only", {
      role: "assistant",
      content: "Hidden",
      apiOnly: true,
    });

    assert.isFalse(hasConversationMessages([]));
    assert.isFalse(hasConversationMessages([apiOnlyAssistant]));
    assert.isTrue(hasConversationMessages([user]));
    assert.isTrue(canSummarizeAssistantReply(completedAssistant));
    assert.isFalse(canSummarizeAssistantReply(streamingAssistant));
    assert.isFalse(canSummarizeAssistantReply(apiOnlyAssistant));
    assert.equal(
      buildReplyNoteSummaryPrompt("Summarize", "Answer"),
      "Summarize\n\n---\nAnswer\n---",
    );
    assert.deepEqual(
      collectNoteSummarySourceItemKeys([
        message("assistant-sourced", {
          role: "assistant",
          sourceItemKeys: ["paper002"],
        }),
      ]),
      ["PAPER002"],
    );
    assert.deepEqual(
      collectNoteSummarySourceItemKeys([completedAssistant]),
      [],
    );
    const parentItem = {
      key: "PAPER002",
      getDisplayTitle: () => "Paper B",
      isAttachment: () => false,
      isNote: () => false,
    } as Zotero.Item;
    const attachment = {
      key: "ATTACH01",
      parentItemID: 42,
      getDisplayTitle: () => "Preprint PDF",
      isAttachment: () => true,
      isNote: () => false,
    } as Zotero.Item;
    assert.deepEqual(
      resolveNoteSummarySourceItem(
        "ATTACH01",
        (key) => (key === "ATTACH01" ? attachment : null),
        (id) => (id === 42 ? parentItem : null),
      ),
      { itemKey: "PAPER002", title: "Paper B" },
    );
    assert.isFalse(shouldResetSummaryButtonBusyState(null, "session-1"));
    assert.isFalse(shouldResetSummaryButtonBusyState("session-1", "session-1"));
    assert.isTrue(shouldResetSummaryButtonBusyState("session-1", "session-2"));
    assert.isFalse(providerSupportsToolCalling(null));
    assert.isFalse(providerSupportsToolCalling({} as any));
    assert.isTrue(
      providerSupportsToolCalling({
        chatCompletionWithTools: async () => ({ content: "" }),
      } as any),
    );
  });

  it("renders destination radios up to four choices and a paper select above four", function () {
    const renderDestination = (paperCount: number) => {
      const doc = new FakeDocument();
      const panel = new FakeElement(doc, "div");
      const context = createNoteSummaryContext(
        Array.from({ length: paperCount }, (_, index) => ({
          itemKey: `PAPER${String(index + 1).padStart(3, "0")}`,
          title: `Paper ${index + 1}`,
        })),
      );
      let response: any;
      updateUserInputRequestView(
        asElement(panel),
        darkTheme,
        {
          pendingRequests: [
            {
              id: "destination-request",
              sessionId: "session",
              assistantMessageId: "assistant",
              toolCallId: "request-user-input",
              toolName: "request_user_input",
              args: buildNoteSummaryDestinationRequestArgs(context),
              status: "pending",
              createdAt: 1,
              updatedAt: 1,
            },
          ],
          updatedAt: 1,
        },
        {
          onResolveUserInput: (_requestId, value) => {
            response = value;
          },
        },
      );
      return { panel, getResponse: () => response };
    };

    const fourChoices = renderDestination(3).panel;
    assert.lengthOf(fourChoices.querySelectorAll("input"), 4);
    assert.lengthOf(fourChoices.querySelectorAll("select"), 0);

    const fiveChoices = renderDestination(4);
    const radios = fiveChoices.panel.querySelectorAll("input");
    const selects = fiveChoices.panel.querySelectorAll("select");
    assert.lengthOf(radios, 2);
    assert.lengthOf(selects, 1);
    assert.isTrue(radios[0].checked);
    assert.isFalse(radios[1].checked);

    const select = selects[0];
    select.value = "paper:PAPER004";
    select.listeners.get("change")?.[0]?.({});
    assert.isTrue(radios[1].checked);
    assert.equal(radios[1].value, "paper:PAPER004");

    const form = fiveChoices.panel.querySelector("form")!;
    form.listeners.get("submit")?.[0]?.({
      preventDefault: () => undefined,
    });
    assert.deepEqual(
      fiveChoices.getResponse().answers.note_summary_destination.answers,
      ["paper:PAPER004"],
    );
  });

  it("matches opaque message IDs without CSS selector escaping", function () {
    const doc = new FakeDocument();
    const history = new FakeElement(doc, "div");
    const first = new FakeElement(doc, "div");
    const target = new FakeElement(doc, "div");
    const opaqueId = 'message"]:not(*) \\ / 漢字';
    first.setAttribute("data-message-id", "first");
    target.setAttribute("data-message-id", opaqueId);
    history.appendChild(first);
    history.appendChild(target);

    assert.strictEqual(
      findRenderedMessageElement(asElement(history), opaqueId),
      asElement(target),
    );
    assert.isNull(findRenderedMessageElement(asElement(history), "missing"));
  });

  it("centers the message and briefly flashes only its bubble", async function () {
    const doc = new FakeDocument();
    const history = new FakeElement(doc, "div");
    const target = new FakeElement(doc, "div");
    const bubble = new FakeElement(doc, "div");
    history.scrollTop = 20;
    history.scrollHeight = 600;
    history.clientHeight = 200;
    history.setRect({ top: 100, height: 200 });
    target.setRect({ top: 350, height: 40 });
    target.setAttribute("data-message-id", "target");
    bubble.setAttribute("class", "chat-bubble");
    bubble.style.backgroundColor = "navy";
    target.appendChild(bubble);
    history.appendChild(target);

    const found = scrollToAndHighlightMessage(asElement(history), "target", 5);

    assert.strictEqual(found, asElement(target));
    assert.equal(history.scrollTop, 190);
    assert.equal(history.getAttribute("data-auto-scroll"), "false");
    assert.equal(target.style.backgroundColor, "");
    assert.equal(bubble.style.backgroundColor, "navy");
    assert.lengthOf(bubble.children, 1);
    assert.equal(
      bubble.children[0].getAttribute("class"),
      "paperchat-message-highlight-overlay",
    );
    assert.equal(
      bubble.children[0].style.backgroundColor,
      "rgba(59, 130, 246, 0.18)",
    );
    assert.equal(bubble.children[0].style.opacity, "0.72");
    assert.equal(bubble.children[0].style.animation, undefined);
    assert.equal(bubble.children[0].style.boxShadow, "");

    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.lengthOf(bubble.children, 0);
    assert.equal(bubble.style.backgroundColor, "navy");
    assert.equal(bubble.style.position, "");
  });

  it("pulses the bubble background twice before removing the overlay", async function () {
    const doc = new FakeDocument();
    const history = new FakeElement(doc, "div");
    const target = new FakeElement(doc, "div");
    const bubble = new FakeElement(doc, "div");
    history.clientHeight = 200;
    history.scrollHeight = 600;
    history.setRect({ top: 0, height: 200 });
    target.setRect({ top: 100, height: 40 });
    target.setAttribute("data-message-id", "double-pulse");
    bubble.setAttribute("class", "chat-bubble");
    target.appendChild(bubble);
    history.appendChild(target);

    scrollToAndHighlightMessage(asElement(history), "double-pulse", 300);
    const overlay = bubble.children[0];
    assert.equal(overlay.style.opacity, "0.72");

    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(overlay.style.opacity, "0");

    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(overlay.style.opacity, "0.58");

    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(overlay.style.opacity, "0");

    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.lengthOf(bubble.children, 0);
  });

  it("does not let an earlier render lease clear a newer highlight", async function () {
    const doc = new FakeDocument();
    const history = new FakeElement(doc, "div");
    history.clientHeight = 200;
    history.scrollHeight = 600;
    history.setRect({ top: 0, height: 200 });

    const firstRender = new FakeElement(doc, "div");
    const firstBubble = new FakeElement(doc, "div");
    firstRender.setAttribute("data-message-id", "same-id");
    firstRender.setRect({ top: 100, height: 40 });
    firstBubble.setAttribute("class", "chat-bubble");
    firstRender.appendChild(firstBubble);
    history.appendChild(firstRender);
    scrollToAndHighlightMessage(asElement(history), "same-id", 5);

    history.children.length = 0;
    const secondRender = new FakeElement(doc, "div");
    const secondBubble = new FakeElement(doc, "div");
    secondRender.setAttribute("data-message-id", "same-id");
    secondRender.setRect({ top: 100, height: 40 });
    secondBubble.setAttribute("class", "chat-bubble");
    secondRender.appendChild(secondBubble);
    history.appendChild(secondRender);
    scrollToAndHighlightMessage(asElement(history), "same-id", 30);

    await new Promise((resolve) => setTimeout(resolve, 12));
    assert.lengthOf(secondBubble.children, 1);

    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.lengthOf(secondBubble.children, 0);
  });
});
