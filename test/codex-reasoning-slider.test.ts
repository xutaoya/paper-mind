import { assert } from "chai";
import {
  createCodexReasoningSlider,
  sortCodexReasoningEfforts,
} from "../src/modules/ui/chat-panel/CodexReasoningSlider.ts";
import type { ThemeColors } from "../src/modules/ui/chat-panel/types.ts";

class FakeNode {
  readonly style: Record<string, string> & {
    setProperty: (k: string, v: string) => void;
    getPropertyValue: (k: string) => string;
  };
  readonly attrs = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly children: FakeNode[] = [];
  readonly listeners = new Map<string, Array<(e: any) => void>>();
  readonly classes = new Set<string>();
  parentNode: FakeNode | null = null;
  isConnected = true;
  hidden = false;
  value = "0";
  private _textContent = "";

  constructor(
    readonly ownerDocument: FakeDoc,
    readonly tagName: string,
  ) {
    const props: Record<string, string> = {};
    this.style = Object.assign(props, {
      setProperty: (k: string, v: string) => {
        props[k] = v;
      },
      getPropertyValue: (k: string) => props[k] || "",
    });
  }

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

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === "class") this.className = value;
    if (name === "hidden") this.hidden = true;
    if (name === "value") this.value = value;
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  appendChild(child: FakeNode): FakeNode {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: FakeNode[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  removeChild(child: FakeNode): FakeNode {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentNode = null;
    return child;
  }

  addEventListener(type: string, fn: (e: any) => void): void {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  dispatch(type: string, extra: Record<string, unknown> = {}): void {
    for (const fn of this.listeners.get(type) || []) {
      fn({
        button: 0,
        pointerId: 1,
        pointerType: "mouse",
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
        ...extra,
      });
    }
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, width: 226, height: 28 };
  }

  focus(): void {
    return undefined;
  }

  findAll(predicate: (node: FakeNode) => boolean): FakeNode[] {
    const out: FakeNode[] = [];
    const walk = (node: FakeNode) => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) walk(child);
    };
    walk(this);
    return out;
  }
}

class FakeDoc {
  readonly head: FakeNode;
  readonly documentElement: FakeNode;
  readonly hidden = false;
  readonly defaultView = {
    matchMedia: () => ({ matches: true }),
  };

  constructor() {
    this.documentElement = new FakeNode(this, "html");
    this.head = new FakeNode(this, "head");
    this.documentElement.appendChild(this.head);
  }

  createElementNS(_ns: string, tag: string): FakeNode {
    return new FakeNode(this, tag);
  }

  createElement(tag: string): FakeNode {
    return new FakeNode(this, tag);
  }

  elementFromPoint(): null {
    return null;
  }
}

const dummyTheme = {
  borderColor: "#d9d9dc",
  textSecondary: "#686d7b",
} as ThemeColors;

describe("CodexReasoningSlider (OpenMotion Ultra Slider)", function () {
  it("orders and deduplicates supported reasoning effort tiers", function () {
    assert.deepEqual(
      sortCodexReasoningEfforts(["xhigh", "low", "high", "low", "medium"]),
      ["", "low", "medium", "high", "xhigh"],
    );
  });

  it("renders pure-CSS Ultra slider without canvas and handles drag, keyboard, and triggers", function () {
    const prevAddon = (globalThis as { addon?: unknown }).addon;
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
      const changes: string[] = [];
      let modelClicks = 0;
      let refreshClicks = 0;
      let settingsClicks = 0;

      const panel = createCodexReasoningSlider(
        doc as unknown as Document,
        dummyTheme,
        {
          supported: ["low", "medium", "high", "xhigh"],
          selected: "medium",
          modelName: "GPT-6.2-Sol",
          tierName: "ChatGPT Plus",
          onChange: (val) => changes.push(val),
          onModelTriggerClick: () => modelClicks++,
          onRefreshClick: () => refreshClicks++,
          onSettingsClick: () => settingsClicks++,
        },
      ) as unknown as FakeNode;

      // Must never create <canvas> (Zotero 7 Gecko safety)
      assert.equal(
        panel.findAll((n) => n.tagName.toLowerCase() === "canvas").length,
        0,
      );

      // 5 ticks: ["", "low", "medium", "high", "xhigh"]
      const ticks = panel.findAll((n) =>
        n.classList.contains("paperchat-codex-ultra-tick"),
      );
      assert.equal(ticks.length, 5);
      assert.isFalse(panel.classList.contains("is-maximum"));

      // Keyboard End jumps to max tier ("xhigh") and activates cosmic maximum state
      const input = panel.findAll(
        (n) => n.tagName.toLowerCase() === "input",
      )[0];
      input.dispatch("keydown", { key: "End" });
      assert.isTrue(panel.classList.contains("is-maximum"));
      assert.equal(changes[changes.length - 1], "xhigh");

      const maxFill = panel.findAll((n) =>
        n.classList.contains("paperchat-codex-ultra-maxfill"),
      )[0];
      assert.isFalse(maxFill.hidden);

      // Pointer drag to left edge snaps back to default ("")
      const control = panel.findAll((n) =>
        n.classList.contains("paperchat-codex-ultra-control"),
      )[0];
      control.dispatch("pointerdown", { clientX: 13 });
      control.dispatch("pointermove", { clientX: 13 });
      control.dispatch("lostpointercapture", { clientX: 13 });
      assert.isFalse(panel.classList.contains("is-maximum"));
      assert.isTrue(maxFill.hidden);
      assert.equal(changes[changes.length - 1], "");

      // Header/model buttons invoke callbacks
      const modelBtn = panel.findAll((n) =>
        n.classList.contains("paperchat-codex-ultra-model-btn"),
      )[0];
      const settingsBtn = panel.findAll((n) =>
        n.classList.contains("paperchat-codex-ultra-icon-btn--left"),
      )[0];
      const refreshBtn = panel.findAll((n) =>
        n.classList.contains("paperchat-codex-ultra-icon-btn--right"),
      )[0];
      modelBtn.dispatch("click");
      settingsBtn.dispatch("click");
      refreshBtn.dispatch("click");

      assert.equal(modelClicks, 1);
      assert.equal(settingsClicks, 1);
      assert.equal(refreshClicks, 1);
    } finally {
      (globalThis as { addon?: unknown }).addon = prevAddon;
    }
  });

  it("keeps knob spring scale bounded even when rAF timestamps differ from Date.now()", function () {
    const prevAddon = (globalThis as { addon?: unknown }).addon;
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
      const frames: Array<(now: number) => void> = [];
      const doc = new FakeDoc();
      (doc as unknown as { defaultView: unknown }).defaultView = {
        matchMedia: () => ({ matches: false }),
        requestAnimationFrame: (cb: (now: number) => void) => {
          frames.push(cb);
          return frames.length;
        },
        cancelAnimationFrame: () => undefined,
      };

      const panel = createCodexReasoningSlider(
        doc as unknown as Document,
        dummyTheme,
        {
          supported: ["low", "medium", "high"],
          selected: "medium",
          onChange: () => undefined,
        },
      ) as unknown as FakeNode;

      const knob = panel.findAll((n) =>
        n.classList.contains("paperchat-codex-ultra-knob"),
      )[0];
      knob.dispatch("pointerenter", { pointerType: "mouse" });
      assert.equal(frames.length, 1);

      // Feed small monotonic rAF timestamps (16ms, 32ms, ...) unlike Date.now()
      let ts = 16;
      for (let i = 0; i < 60 && frames.length > 0; i++) {
        const next = frames.shift()!;
        next(ts);
        ts += 16;
      }

      const match = knob.style.transform.match(/^scale\(([0-9.]+)\)$/);
      assert.isNotNull(
        match,
        `unexpected knob transform: ${knob.style.transform}`,
      );
      const scale = Number(match![1]);
      assert.isAtLeast(scale, 1);
      assert.isAtMost(scale, 1.25);
    } finally {
      (globalThis as { addon?: unknown }).addon = prevAddon;
    }
  });
});
