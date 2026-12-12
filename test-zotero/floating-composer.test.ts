import { assert } from "chai";
import { config } from "../package.json";
import { getString } from "../src/utils/locale";
import { createChatContainer } from "../src/modules/ui/chat-panel/ChatPanelBuilder";
import {
  lightTheme,
  darkTheme,
} from "../src/modules/ui/chat-panel/ChatPanelTheme";
import { applyComposerChromeTheme } from "../src/modules/ui/chat-panel/ComposerTheme";
import { unmonitorChatPanelRoot } from "../src/modules/ui/chat-panel/chatUIFontScale";
import {
  setupFloatingWindowPin,
  setFloatingWindowPinned,
} from "../src/modules/ui/chat-panel/FloatingWindowPin";
import {
  renderMarkdownToElement,
  renderStreamingMarkdownToElement,
} from "../src/modules/ui/chat-panel/MarkdownRenderer";

describe("floating composer styles in Zotero", function () {
  this.timeout(10000);
  let addonDescriptor: PropertyDescriptor | undefined;
  let win: Window;
  let container: HTMLElement;

  before(function () {
    addonDescriptor = Object.getOwnPropertyDescriptor(globalThis, "addon");
    Object.defineProperty(globalThis, "addon", {
      configurable: true,
      get: () => Zotero[config.addonInstance],
    });
  });

  after(function () {
    if (addonDescriptor)
      Object.defineProperty(globalThis, "addon", addonDescriptor);
    else delete (globalThis as any).addon;
  });

  beforeEach(async function () {
    win = (
      Zotero.getMainWindow() as unknown as {
        openDialog: (...args: unknown[]) => Window;
      }
    ).openDialog(
      `chrome://${config.addonRef}/content/chatWindow.xhtml`,
      "paperchat-floating-composer-test",
      "chrome,dialog=no,resizable=yes,width=420,height=600",
    );
    await new Promise<void>((resolve) =>
      win.addEventListener("load", () => resolve(), { once: true }),
    );
    container = createChatContainer(win.document, lightTheme);
    win.document.getElementById("chat-window-root")!.appendChild(container);
    Object.assign(container.style, {
      display: "block",
      position: "relative",
      width: "100%",
      height: "100%",
    });
    (container.querySelector("#chat-drag-bar") as HTMLElement).style.display =
      "none";
  });

  afterEach(function () {
    unmonitorChatPanelRoot(
      container.querySelector(".chat-panel-root") as HTMLElement,
    );
    win.close();
  });

  it("loads the focus layer without intercepting pointer input", function () {
    const effect = container.querySelector(".chat-composer-focus-fx")!;
    assert.equal(win.getComputedStyle(effect).position, "absolute");
    assert.equal(win.getComputedStyle(effect).pointerEvents, "none");
    assert.equal(win.getComputedStyle(effect).opacity, "0");
    assert.equal(effect.getAttribute("aria-hidden"), "true");
  });

  it("reuses streamed MathML across tool calls and resolves forward, replaced and ambiguous equation references", function () {
    const doc = win.document;
    const host = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div",
    ) as HTMLElement;
    container.appendChild(host);
    const options = { suppressToolCallCards: true };
    const paint = (text: string) =>
      renderStreamingMarkdownToElement(host, text, "turn", options);
    const ref = () =>
      host.querySelector<HTMLElement>('[data-equation-reference="2"]');
    const intro = "见式 (2)。\n\n";
    const card =
      '<tool-call status="completed"><tool-name>read</tool-name><tool-status>Done</tool-status></tool-call>\n\n';
    const formula = "$$\nx = 2 \\tag{2}\n$$\n\n";
    paint(intro + card + "下一段");
    const firstParagraph = host.querySelector("p");
    assert.isNull(ref());
    const body = intro + card + formula;
    paint(body + "见式 (2)");
    const math = host.querySelector("math");
    const firstReference = ref();
    assert.exists(firstReference);
    assert.exists(math);
    paint(body + "见式 (2) 的定义。");
    assert.strictEqual(host.querySelector("p"), firstParagraph);
    assert.strictEqual(host.querySelector("math"), math);
    assert.strictEqual(ref(), firstReference);
    assert.lengthOf(host.querySelectorAll("[data-equation-reference]"), 2);
    paint(body + formula);
    assert.isNull(ref());
    paint(intro + card + formula.replace("x = 2", "y = 3"));
    assert.exists(ref());
    ref()!.dispatchEvent(new win.FocusEvent("focusin", { bubbles: true }));
    const preview = doc.querySelector("#paperchat-math-formula-preview math");
    assert.include(preview?.textContent, "y");
    paint(intro);
    assert.isNull(ref());
    assert.include(host.textContent, "见式 (2)");
  });

  it("appends prose inside the live paragraph and matches a fresh render as Markdown closes", function () {
    const doc = win.document;
    const el = () =>
      doc.createElementNS("http://www.w3.org/1999/xhtml", "div") as HTMLElement;
    const host = el();
    container.appendChild(host);
    const intro = "# 方法\n\n见 [定义][def]。\n\n$$\nx=2 \\tag{2}\n$$\n\n";
    const options = {
      suppressSourceGroupCards: true,
      suppressToolCallCards: true,
    };
    let text = intro + "**推导** $x$ 随时间变化";
    const paint = () => {
      renderStreamingMarkdownToElement(host, text, "turn", options);
      const full = el();
      renderMarkdownToElement(full, text, "turn", options);
      assert.equal(host.firstElementChild!.innerHTML, full.innerHTML);
    };
    paint();
    const paragraph = host.firstElementChild!.lastElementChild!;
    const math = paragraph.querySelector("math");
    assert.exists(math);
    text += "，如式 (2)";
    paint();
    assert.strictEqual(host.firstElementChild!.lastElementChild, paragraph);
    assert.strictEqual(paragraph.querySelector("math"), math);
    assert.exists(paragraph.querySelector('[data-equation-reference="2"]'));
    for (const delta of [
      " 所示。\n\n步骤",
      "\n---",
      "\n\n- 开始",
      "\n\n- **结束**",
      "\n\n| 输入 | 输出 |",
      "\n| --- | --- |\n| $x$ | $y$ |",
      "\n\n```ts\nconst x = 2;",
      "\n```",
      "\n\n[def]: https://example.com/definition",
    ]) {
      text += delta;
      paint();
    }
    text = text.replace(
      "https://example.com/definition",
      "https://example.com/revised",
    );
    paint();
    assert.equal(
      host.querySelector("a")?.getAttribute("href"),
      "https://example.com/revised",
    );

    text = "**见式 (2)** 得到结果。\n\n$$x=2 \\tag{2}$$";
    paint();
    assert.exists(host.querySelector('[data-equation-reference="2"]'));
    text = "**见式 (2)** 得到结果。追加说明。";
    paint();
    assert.isNull(host.querySelector('[data-equation-reference="2"]'));
  });

  it("keeps long stream checkpoints equivalent to cold renders across markup boundaries", function () {
    const el = () =>
      win.document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "div",
      ) as HTMLElement;
    const host = el();
    const options = { suppressSourceGroupCards: true };
    const prefix =
      "## 引言\n\n见 [结果][ref]。\n\n" +
      "背景说明。".repeat(480) +
      "\n\n$$x=1 \\tag{1}$$\n\n";
    let text = prefix + "末段";
    const paint = () => {
      const full = el();
      renderStreamingMarkdownToElement(host, text, "turn", options);
      renderMarkdownToElement(full, text, "turn", options);
      assert.equal(host.firstElementChild!.innerHTML, full.innerHTML);
    };
    paint();
    for (const delta of [
      " **结果",
      "** $x$",
      "\n\n- 说明",
      "\n- 补充",
      "\n\n新的章节。".repeat(350),
      "\n\n结尾",
      "追加",
      "\n\n[ref]: https://example.com",
    ]) {
      text += delta;
      paint();
    }
    assert.exists(host.querySelector("a"));
    text =
      prefix +
      '正文\n\n<source-group label="A" type="paper">一</source-group>\n\n更多正文';
    paint();
    const math = host.querySelector("math");
    const lead = host.textContent;
    renderStreamingMarkdownToElement(host, text + "\n\n<sour", "turn", options);
    assert.equal(host.textContent, lead);
    text += '\n\n<source-group label="B" type="paper">未完成';
    paint();
    assert.strictEqual(host.querySelector("math"), math);
    text = prefix + "$$\na+b\n\n第二行";
    paint();
    text += "\n$$";
    paint();
  });

  it("retains unchanged list items and table rows during appends and corrections", function () {
    const doc = win.document;
    const el = () =>
      doc.createElementNS("http://www.w3.org/1999/xhtml", "div") as HTMLElement;
    for (const [prefix, row, selector] of [
      ["| A | B |\n| --- | --- |\n", "| $x$ | 1 |", "tbody tr"],
      ["", "- $x$ 1", "li"],
      ["", "1. $x$ 1", "li"],
    ]) {
      const host = el();
      const paint = (text: string) => {
        renderStreamingMarkdownToElement(host, text);
        const full = el();
        renderMarkdownToElement(full, text);
        assert.equal(host.firstElementChild!.innerHTML, full.innerHTML);
      };
      const start = prefix + row;
      paint(start);
      const first = host.querySelector(selector);
      assert.exists(first);
      paint(start + "\n" + row);
      paint(start + "\n" + row.replace("1", "2"));
      paint(start);
      assert.strictEqual(host.querySelector(selector), first);
    }
  });

  it("keeps long MathML above a thin scrollbar in floating and sidebar modes", function () {
    const main = Zotero.getMainWindow();
    const sidebar = createChatContainer(main.document, lightTheme);
    Object.assign(sidebar.style, { display: "block", width: "320px" });
    const formula = String.raw`$$q(x_t\mid x_{t-1}),\quad q(x_t\mid x_{t-1})=\mathcal{N}\left(x_t;\sqrt{1-\beta_t}\,x_{t-1},\beta_t\mathbf{I}\right)\tag{3}$$`;
    try {
      for (const panel of [container, sidebar]) {
        panel.classList.add("chat-container");
        const doc = panel.ownerDocument;
        const view = doc.defaultView!;
        const host = doc.createElementNS(
          "http://www.w3.org/1999/xhtml",
          "div",
        ) as HTMLElement;
        host.className = "chat-content";
        host.style.width = "240px";
        panel.querySelector("#chat-history")!.appendChild(host);
        renderMarkdownToElement(host, formula);
        const scroll = host.querySelector<HTMLElement>(".md-math-scroll")!;
        const math = scroll.querySelector("math")!;
        assert.isNotNull(math, "real MathML, not a raw LaTeX fallback");
        for (const theme of ["light", "dark"]) {
          panel.dataset.theme = theme;
          const style = view.getComputedStyle(scroll);
          assert.equal(style.scrollbarWidth, "thin");
          assert.equal(style.paddingBottom, "12px");
          assert.include(
            style.scrollbarColor,
            theme === "dark" ? "203, 213, 225" : "100, 116, 139",
          );
          assert.isAbove(
            scroll.scrollWidth,
            scroll.clientWidth,
            "long formula can scroll",
          );
          for (const left of [0, scroll.scrollWidth]) {
            scroll.scrollLeft = left;
            const rect = scroll.getBoundingClientRect();
            const mathRect = math.getBoundingClientRect();
            assert.isAtLeast(
              rect.bottom - mathRect.bottom,
              11,
              "reserved gap below every glyph",
            );
            assert.isAtLeast(
              mathRect.top - rect.top,
              3,
              "top of tall formulas is not clipped",
            );
          }
          assert.isAbove(scroll.scrollLeft, 0);
          const glyphs = math.querySelectorAll("mo, mi, mn, mtext");
          const lastGlyph = glyphs[glyphs.length - 1];
          assert.isAtMost(
            lastGlyph.getBoundingClientRect().right,
            scroll.getBoundingClientRect().right + 1,
            "equation number remains reachable",
          );
        }
      }
    } catch (error) {
      const failure = new Error(String(error));
      Object.defineProperty(failure, "message", {
        value: String(error),
        enumerable: true,
      });
      throw failure;
    } finally {
      unmonitorChatPanelRoot(
        sidebar.querySelector(".chat-panel-root") as HTMLElement,
      );
      sidebar.remove();
    }
  });

  it("uses identical heading sizes and spacing in floating and sidebar documents", function () {
    const main = Zotero.getMainWindow();
    const sidebar = createChatContainer(main.document, lightTheme);
    sidebar.style.display = "block";
    const markdown =
      "# 一级标题\n\n正文保持原样。\n\n## 二级标题\n\n### 三级标题\n\n#### 四级标题\n\n##### 五级标题\n\n###### 六级标题";
    const addContent = (panel: HTMLElement) => {
      const host = panel.ownerDocument.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "div",
      ) as HTMLElement;
      host.setAttribute("class", "chat-content");
      host.style.lineHeight = "1.6";
      panel.querySelector("#chat-history")!.appendChild(host);
      renderMarkdownToElement(host, markdown);
      return host;
    };
    try {
      const floatingContent = addContent(container);
      const sidebarContent = addContent(sidebar);
      // Reasoning uses Markdown outside the main answer's .chat-content.
      const floatingReasoning = win.document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "div",
      ) as HTMLElement;
      container.querySelector("#chat-history")!.appendChild(floatingReasoning);
      renderMarkdownToElement(floatingReasoning, "# 思考中的标题");
      for (const theme of [lightTheme, darkTheme]) {
        applyComposerChromeTheme(container, theme);
        applyComposerChromeTheme(sidebar, theme);
        for (let level = 1; level <= 6; level++) {
          const floatingHeading = floatingContent.querySelector(`h${level}`)!;
          const sidebarHeading = sidebarContent.querySelector(`h${level}`)!;
          const baselineHeading = sidebarHeading.cloneNode(true) as HTMLElement;
          baselineHeading.removeAttribute("class");
          sidebarContent.appendChild(baselineHeading);
          const floatingStyle = win.getComputedStyle(floatingHeading);
          const sidebarStyle = main.getComputedStyle(sidebarHeading);
          const baselineStyle = main.getComputedStyle(baselineHeading);
          const properties = [
            "font-size",
            "font-weight",
            "line-height",
            "margin-top",
            "margin-bottom",
          ];
          const snapshot = (style: CSSStyleDeclaration) =>
            Object.fromEntries(
              properties.map((name) => [name, style.getPropertyValue(name)]),
            );
          assert.deepEqual(
            snapshot(floatingStyle),
            snapshot(baselineStyle),
            `h${level} must follow the original sidebar: ${JSON.stringify(snapshot(baselineStyle))}`,
          );
          assert.deepEqual(
            snapshot(sidebarStyle),
            snapshot(baselineStyle),
            `h${level} sidebar must not be redesigned`,
          );
          baselineHeading.remove();
        }
        assert.equal(
          win.getComputedStyle(floatingContent.querySelector("p")!).fontSize,
          "13px",
        );
        assert.equal(
          main.getComputedStyle(sidebarContent.querySelector("p")!).fontSize,
          "13px",
        );
        assert.equal(
          win.getComputedStyle(floatingReasoning.querySelector("h1")!).fontSize,
          main.getComputedStyle(sidebarContent.querySelector("h1")!).fontSize,
        );
      }
    } catch (error) {
      const failure = new Error(String(error));
      Object.defineProperty(failure, "message", {
        value: String(error),
        enumerable: true,
      });
      throw failure;
    } finally {
      unmonitorChatPanelRoot(
        sidebar.querySelector(".chat-panel-root") as HTMLElement,
      );
      sidebar.remove();
    }
  });

  it("pins the existing native window and unpins without losing a draft or conversation", async function () {
    // GTK can realize the native window after the chrome document's load event.
    // Wait for that lifecycle boundary before testing the user's click action.
    const Ci = Components.interfaces;
    const nativeWindow = (win as any).docShell.treeOwner
      .QueryInterface(Ci.nsIInterfaceRequestor)
      .getInterface(Ci.nsIAppWindow)
      .QueryInterface(Ci.nsIBaseWindow);
    const deadline = Date.now() + 2000;
    const isReady = () =>
      /^0x[0-9a-f]+$/i.test(nativeWindow.nativeHandle) &&
      !/^0x0+$/i.test(nativeWindow.nativeHandle);
    while (!isReady() && Date.now() < deadline) {
      await new Promise<void>((resolve) => win.setTimeout(resolve, 20));
    }
    assert.isTrue(
      isReady(),
      `Native handle after load: ${JSON.stringify(nativeWindow.nativeHandle)}`,
    );
    try {
      setFloatingWindowPinned(win, true);
      setFloatingWindowPinned(win, false);
    } catch (error) {
      const failure = new Error(String(error));
      Object.defineProperty(failure, "message", {
        value: String(error),
        enumerable: true,
      });
      throw failure;
    }
    const button = container.querySelector<HTMLButtonElement>(
      "#chat-window-pin-btn",
    )!;
    assert.equal(win.getComputedStyle(button).display, "none");
    setupFloatingWindowPin(container, win);
    assert.equal(win.getComputedStyle(button).display, "flex");
    const input = container.querySelector<HTMLTextAreaElement>(
      "#chat-message-input",
    )!;
    input.value = "unsent draft";
    const history = container.querySelector("#chat-history")!;
    const originalDoc = win.document;
    try {
      for (const theme of [lightTheme, darkTheme]) {
        applyComposerChromeTheme(container, theme);
        const idleColor = win.getComputedStyle(button).color;
        button.click();
        assert.equal(button.getAttribute("aria-pressed"), "true");
        assert.notEqual(win.getComputedStyle(button).color, idleColor);
        assert.equal(button.title, getString("chat-unpin-window"));
        assert.strictEqual(win.document, originalDoc);
        assert.strictEqual(container.querySelector("#chat-history"), history);
        assert.equal(input.value, "unsent draft");
        button.click();
        assert.equal(button.getAttribute("aria-pressed"), "false");
        assert.equal(win.getComputedStyle(button).color, idleColor);
      }
    } catch (error) {
      const failure = new Error(String(error));
      Object.defineProperty(failure, "message", {
        value: String(error),
        enumerable: true,
      });
      throw failure;
    } finally {
      try {
        setFloatingWindowPinned(win, false);
      } catch {
        // The fixture closes the window even if a native call failed.
      }
    }
  });

  it("renders a clipped optical focus rim without rainbow SVGs and preserves editing state", function () {
    const wrapper = container.querySelector<HTMLElement>(
      "#chat-input-wrapper",
    )!;
    const input = container.querySelector<HTMLTextAreaElement>(
      "#chat-message-input",
    )!;
    const effect = container.querySelector<HTMLElement>(
      ".chat-composer-focus-fx",
    )!;
    const view = win.document.defaultView!;

    assert.equal(win.getComputedStyle(effect).overflow, "hidden");
    assert.isNotNull(effect.querySelector(".chat-composer-focus-glint"));
    assert.lengthOf(
      container.querySelectorAll(".chat-composer-focus-fx linearGradient"),
      0,
    );
    assert.isNull(effect.querySelector(".chat-composer-focus-sparks"));

    // Read the final border colors; the following test covers animation.
    wrapper.style.transition = "none";
    input.dispatchEvent(new view.FocusEvent("focus"));
    const focusedBorder = win.getComputedStyle(wrapper).borderTopColor;
    wrapper.classList.add("chat-composer--editing");
    assert.notEqual(
      win.getComputedStyle(wrapper).borderTopColor,
      focusedBorder,
    );

    wrapper.classList.remove("chat-composer--editing");
    input.dispatchEvent(new view.FocusEvent("blur"));
    assert.isFalse(wrapper.classList.contains("is-focused"));
    assert.isFalse(effect.classList.contains("is-playing"));
    input.dispatchEvent(new view.FocusEvent("focus"));
    assert.isTrue(wrapper.classList.contains("is-focused"));
    assert.isTrue(effect.classList.contains("is-playing"));
  });

  it("fades focus in and out without cycling in either theme", async function () {
    const input = container.querySelector<HTMLTextAreaElement>(
      "#chat-message-input",
    )!;
    const wrapper = container.querySelector<HTMLElement>(
      "#chat-input-wrapper",
    )!;
    const effect = container.querySelector(".chat-composer-focus-fx")!;
    const glint = effect.querySelector(".chat-composer-focus-glint")!;
    const reduced = win.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const view = win.document.defaultView!;
    const settle = () =>
      new Promise<void>((resolve) => win.setTimeout(resolve, 350));

    for (const theme of ["light", "dark"]) {
      wrapper.dataset.theme = theme;
      // Isolated test windows may not own OS focus.
      assert.equal(win.getComputedStyle(effect).opacity, "0");
      input.dispatchEvent(new view.FocusEvent("focus"));
      assert.isTrue(wrapper.classList.contains("is-focused"));
      await settle();
      assert.equal(win.getComputedStyle(effect).opacity, "1");
      assert.equal(win.getComputedStyle(effect).animationName, "none");
      assert.equal(
        win.getComputedStyle(glint).animationName,
        reduced ? "none" : "chat-composer-glint",
      );

      input.dispatchEvent(new view.FocusEvent("blur"));
      assert.isFalse(wrapper.classList.contains("is-focused"));
      await settle();
      assert.equal(win.getComputedStyle(effect).opacity, "0");
      await new Promise<void>((resolve) => win.setTimeout(resolve, 600));
      if (!reduced) assert.isFalse(effect.classList.contains("is-playing"));
    }
  });
});
