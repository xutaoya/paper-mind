import { assert } from "chai";
import {
  bindMathEquationReferences,
  enableEquationReferencePreview,
  getMathEquationNumber,
  getMathEquationNumbers,
  isEquationReferenceContext,
} from "../src/modules/ui/chat-panel/MathFormulaPreview.ts";

class PreviewText {
  readonly nodeType = 3;
  parentElement: PreviewElement | null = null;
  get parentNode(): PreviewElement | null {
    return this.parentElement;
  }

  constructor(
    readonly ownerDocument: PreviewDocument,
    public data: string,
  ) {}

  get textContent(): string {
    return this.data;
  }

  get isConnected(): boolean {
    return !!this.parentElement?.isConnected;
  }
}

class PreviewFragment {
  readonly children: Array<PreviewElement | PreviewText> = [];

  appendChild<T extends PreviewElement | PreviewText>(child: T): T {
    this.children.push(child);
    return child;
  }
}

type PreviewChild = PreviewElement | PreviewText;

class PreviewElement {
  readonly style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly children: PreviewChild[] = [];
  parentElement: PreviewElement | null = null;
  id = "";

  constructor(
    readonly ownerDocument: PreviewDocument,
    readonly tagName: string,
  ) {}

  readonly nodeType = 1;
  get parentNode(): PreviewElement | null {
    return this.parentElement;
  }
  get textContent(): string {
    return this.children.map((child) => child.textContent).join("");
  }
  set textContent(value: string) {
    this.children.length = 0;
    if (value) this.appendChild(new PreviewText(this.ownerDocument, value));
  }
  get isConnected(): boolean {
    return (
      this === this.ownerDocument.documentElement ||
      !!this.parentElement?.isConnected
    );
  }
  setAttribute(key: string, value: string): void {
    this.attributes.set(key, value);
  }
  getAttribute(key: string): string | null {
    return this.attributes.get(key) ?? null;
  }
  removeAttribute(key: string): void {
    this.attributes.delete(key);
  }
  appendChild<T extends PreviewChild>(child: T): T {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  replaceChild(
    replacement: PreviewFragment | PreviewChild,
    target: PreviewChild,
  ): void {
    const index = this.children.indexOf(target);
    if (index === -1) return;
    target.parentElement = null;
    const inserted =
      replacement instanceof PreviewFragment
        ? replacement.children
        : [replacement];
    for (const child of inserted) child.parentElement = this;
    this.children.splice(index, 1, ...inserted);
  }
  remove(): void {
    const siblings = this.parentElement?.children;
    if (siblings) siblings.splice(siblings.indexOf(this), 1);
    this.parentElement = null;
  }
  contains(element: PreviewChild): boolean {
    return (
      element === this ||
      this.children.some(
        (child) =>
          child === element ||
          (child instanceof PreviewElement && child.contains(element)),
      )
    );
  }
  private matchesSelector(selector: string): boolean {
    const part = selector.trim();
    if (part.startsWith("[") && part.endsWith("]")) {
      return this.attributes.has(part.slice(1, -1));
    }
    return this.tagName.toLowerCase() === part.toLowerCase();
  }
  closest(selector: string): PreviewElement | null {
    const parts = selector.split(",");
    if (parts.some((part) => this.matchesSelector(part))) return this;
    return this.parentElement?.closest(selector) ?? null;
  }
  querySelector(tag: string): PreviewElement | null {
    for (const child of this.children) {
      if (!(child instanceof PreviewElement)) continue;
      if (child.tagName === tag) return child;
      const found = child.querySelector(tag);
      if (found) return found;
    }
    return null;
  }
  querySelectorAll(selector: string): PreviewElement[] {
    const result: PreviewElement[] = [];
    const parts = selector.split(",");
    const visit = (node: PreviewElement): void => {
      for (const child of node.children) {
        if (!(child instanceof PreviewElement)) continue;
        if (parts.some((part) => child.matchesSelector(part)))
          result.push(child);
        visit(child);
      }
    };
    visit(this);
    return result;
  }
  cloneNode(): PreviewElement {
    const clone = new PreviewElement(this.ownerDocument, this.tagName);
    for (const child of this.children) {
      if (child instanceof PreviewElement) clone.appendChild(child.cloneNode());
      else clone.appendChild(new PreviewText(this.ownerDocument, child.data));
    }
    return clone;
  }
  getBoundingClientRect() {
    const left = Number.parseFloat(this.style.left || "280");
    const top = Number.parseFloat(this.style.top || "200");
    const width = Math.min(500, Number.parseFloat(this.style.maxWidth || "40"));
    const height = 72;
    return {
      left,
      top,
      width,
      height,
      bottom: top + height,
      right: left + width,
    };
  }
}

class PreviewDocument {
  readonly listeners = new Map<string, Array<(event: any) => void>>();
  readonly observers = new Set<() => void>();
  readonly documentElement = new PreviewElement(this, "html");
  readonly body = this.documentElement.appendChild(
    new PreviewElement(this, "body"),
  );
  activeElement: PreviewElement | null = null;
  readonly defaultView = {
    innerWidth: 320,
    innerHeight: 240,
    addEventListener: (type: string, listener: (event: any) => void) =>
      this.addEventListener(type, listener),
    MutationObserver: class {
      constructor(protected readonly callback: () => void) {}
      observe(): void {}
      disconnect(): void {}
    },
  };
  constructor() {
    const observers = this.observers;
    this.defaultView.MutationObserver = class extends (
      this.defaultView.MutationObserver
    ) {
      observe = () => observers.add(this.callback);
      disconnect = () => observers.delete(this.callback);
    };
  }
  createElementNS(_namespace: string, tag: string): PreviewElement {
    return new PreviewElement(this, tag);
  }
  createTextNode(data: string): PreviewText {
    return new PreviewText(this, data);
  }
  createDocumentFragment(): PreviewFragment {
    return new PreviewFragment();
  }
  createTreeWalker(root: PreviewElement, whatToShow: number) {
    const nodes: PreviewText[] = [];
    const visit = (node: PreviewElement): void => {
      for (const child of node.children) {
        if (child instanceof PreviewText && (whatToShow & 4) !== 0) {
          nodes.push(child);
        } else if (child instanceof PreviewElement) {
          visit(child);
        }
      }
    };
    visit(root);
    let index = -1;
    return {
      nextNode: (): PreviewText | null => {
        index++;
        return nodes[index] ?? null;
      },
    };
  }
  createRange() {
    let container: PreviewElement | null = null;
    let endNode: PreviewChild | null = null;
    return {
      selectNodeContents: (node: PreviewElement) => {
        container = node;
      },
      setEnd: (node: PreviewChild, _offset: number) => {
        endNode = node;
      },
      toString: (): string => {
        if (!container) return "";
        let text = "";
        let stopped = false;
        const visit = (node: PreviewElement): void => {
          for (const child of node.children) {
            if (stopped) return;
            if (child === endNode) {
              stopped = true;
              return;
            }
            if (child instanceof PreviewText) text += child.data;
            else visit(child);
          }
        };
        visit(container);
        return text;
      },
    };
  }
  addEventListener(type: string, listener: (event: any) => void): void {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  emit(
    type: string,
    target: unknown,
    details: Record<string, unknown> = {},
  ): void {
    for (const listener of this.listeners.get(type) || [])
      listener({ target, ...details });
  }
  get preview(): PreviewElement | undefined {
    return this.body.children.find(
      (node): node is PreviewElement =>
        node instanceof PreviewElement &&
        node.id === "paperchat-math-formula-preview",
    );
  }
  source(): PreviewElement {
    const source = this.body.appendChild(new PreviewElement(this, "span"));
    source.setAttribute("data-theme", "light");
    source.appendChild(new PreviewElement(this, "span"));
    const formula = this.body.appendChild(new PreviewElement(this, "div"));
    formula.appendChild(new PreviewElement(this, "math"));
    enableEquationReferencePreview(
      source as unknown as HTMLElement,
      formula as unknown as HTMLElement,
    );
    return source;
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("equation reference hover preview", function () {
  let originalAddon: unknown;
  let doc: PreviewDocument;
  let source: PreviewElement;

  beforeEach(function () {
    originalAddon = (globalThis as any).addon;
    (globalThis as any).addon = {
      data: {
        locale: {
          current: {
            formatMessagesSync: () => [{ value: "公式预览", attributes: null }],
          },
        },
      },
    };
    doc = new PreviewDocument();
    source = doc.source();
  });

  afterEach(function () {
    doc.emit("pagehide", doc);
    (globalThis as any).addon = originalAddon;
  });

  it("lazily previews the referenced MathML and dismisses with Escape", async function () {
    doc.emit("pointerover", source.children[0]);
    assert.isUndefined(doc.preview);
    await wait(250);
    assert.isDefined(doc.preview);
    assert.notStrictEqual(
      doc.preview!.children[0],
      doc.body.querySelector("math"),
    );
    assert.equal(doc.preview!.children[0].tagName, "math");
    assert.equal(source.getAttribute("aria-describedby"), doc.preview!.id);
    doc.emit("keydown", source, { key: "Escape" });
    assert.isUndefined(doc.preview);
    assert.isNull(source.getAttribute("aria-describedby"));
    assert.equal(doc.observers.size, 0);
  });

  it("does not flash a preview when the pointer passes quickly", async function () {
    doc.emit("pointerover", source);
    doc.emit("pointerout", source, { relatedTarget: null });
    await wait(250);
    assert.isUndefined(doc.preview);
    assert.equal(doc.observers.size, 0);
  });

  it("allows entering and scrolling the preview, but closes on outside scrolling", async function () {
    doc.emit("focusin", source);
    const preview = doc.preview!;
    doc.emit("pointerout", source, { relatedTarget: null });
    doc.emit("pointerover", preview);
    await wait(180);
    assert.strictEqual(doc.preview, preview);
    doc.emit("scroll", preview);
    assert.strictEqual(doc.preview, preview);
    doc.emit("scroll", doc);
    assert.isUndefined(doc.preview);
  });

  it("keeps one preview and one listener set when moving between references", function () {
    doc.emit("focusin", source);
    const first = doc.preview!;
    const next = doc.source();
    next.setAttribute("data-theme", "dark");
    doc.emit("focusin", next);
    assert.isFalse(first.isConnected);
    assert.equal(doc.preview!.style.background, "#25272b");
    assert.isNull(source.getAttribute("aria-describedby"));
    assert.equal(doc.listeners.get("pointerover")!.length, 1);
    assert.equal(doc.observers.size, 1);
  });

  it("removes orphan previews and observers after a streaming rerender", function () {
    doc.emit("focusin", source);
    source.remove();
    for (const callback of [...doc.observers]) callback();
    assert.isUndefined(doc.preview);
    assert.equal(doc.observers.size, 0);
    assert.isNull(source.getAttribute("aria-describedby"));
  });

  it("closes when the referenced formula disappears while its reference remains", function () {
    doc.emit("focusin", source);
    doc.body.querySelector("math")!.parentElement!.remove();
    for (const callback of [...doc.observers]) callback();
    assert.isTrue(source.isConnected);
    assert.isUndefined(doc.preview);
    assert.equal(doc.observers.size, 0);
  });

  it("fits the preview within a narrow viewport and closes on resize", function () {
    doc.emit("focusin", source);
    const rect = doc.preview!.getBoundingClientRect();
    assert.isAtLeast(rect.left, 12);
    assert.isAtMost(rect.right, 308);
    assert.isAtLeast(rect.top, 12);
    assert.isAtMost(rect.bottom, 228);
    doc.emit("resize", doc);
    assert.isUndefined(doc.preview);
  });

  describe("equation number recognition", function () {
    it("does not confuse figure and table labels with equation references", function () {
      for (const prefix of [
        "如Fig. 2",
        "如 Fig. 2 ",
        "如 Figure 2 ",
        "见 FIG. 2(1)、",
        "如图2",
        "见图 2（1）、",
        "参见图 ",
        "表 2 ",
        "Table 2 ",
        "Figs. 2 and ",
        "算法 ",
        "Conv",
      ]) {
        assert.isFalse(isEquationReferenceContext(prefix), prefix);
      }
    });

    it("leaves title numbers, list markers, years and other non-equation contexts alone", function () {
      for (const prefix of [
        "",
        "  ",
        "标题 ",
        "步骤 ",
        "第一个模块 ",
        "文献 ",
        "Section ",
        "Chapter ",
        "Algorithm ",
        "定义 ",
        "例如 ",
        "普通方式 ",
        "输入格式 ",
        "训练模式 ",
        "Fig. 2 shows the result, which can be computed using ",
        "由公式 (2) 可知，第 ",
      ]) {
        assert.isFalse(isEquationReferenceContext(prefix), prefix);
      }
    });

    it("keeps equation references after figure discussions and in reference lists", function () {
      for (const prefix of [
        "最终如式 ",
        "由公式",
        "根据 Eq. ",
        "see Equation ",
        "Eqs. ",
        "式 (1)、",
        "由公式（1）、（2）和",
        "Eqs. (1)–",
        "Equations (1), (2) and ",
        "将其代入式",
        "该表达式 ",
        "另一个回答的式 ",
        "见下式 ",
        "该式子 ",
        "如图2所示，结合式 ",
        "Fig. 2 shows the result. As given in Eq. ",
      ]) {
        assert.isTrue(isEquationReferenceContext(prefix), prefix);
      }
    });

    it("recognizes equation references after Chinese copulas", function () {
      for (const prefix of [
        "不能仅凭这个式子断言神经网络输出一定是式 ",
        "网络输出就是式",
        "其结果为式 ",
        "该关系可以改写为式",
        "式（3）是网络化改写，结果是式 ",
      ]) {
        assert.isTrue(isEquationReferenceContext(prefix), prefix);
      }
      for (const prefix of [
        "其形式 ",
        "其方式 ",
        "其模式 ",
        "其格式 ",
        "图（2）中的形式 ",
      ]) {
        assert.isFalse(isEquationReferenceContext(prefix), prefix);
      }
    });

    it("recognizes Chinese connective and demonstrative equation references", function () {
      for (const prefix of [
        "正文没有完整展开每一步优化器更新，因此式",
        "由上述条件可知，故式 ",
        "对式",
        "将式 ",
        "把式",
        "适用于式",
        "结合图3与式",
        "公式（1）和式",
        "公式（1）及式",
        "该式",
        "本式",
        "此式",
        "其式",
      ]) {
        assert.isTrue(isEquationReferenceContext(prefix), prefix);
      }
      for (const prefix of [
        "样式",
        "范式",
        "款式",
        "程式",
        "仪式",
        "因式",
        "合成式",
        "中式",
        "正式",
        "形式",
        "方式",
        "模式",
        "格式",
        "分布式 ",
        "嵌入式 ",
        "交互式 ",
        "启发式 ",
        "生成式 ",
        "显式 ",
        "隐式 ",
        "多项式 ",
        "行列式 ",
      ]) {
        assert.isFalse(isEquationReferenceContext(prefix), prefix);
      }
    });

    it("recognizes range, list, and scientific Chinese/English equation transitions", function () {
      for (const prefix of [
        "其中，从式 (1a) 到式",
        "其中，从式 (1a) 到式 ",
        "从式 (1a) 至式",
        "在式 ",
        "式 (1a)、式 ",
        "式 (1a)–式 ",
        "式 (1a) 或式 ",
        "由不等式 ",
        "递推式 ",
        "Eqn. ",
        "Eqs. (1a) to ",
        "Equations (1a), (1b), and ",
        "联立式 ",
        "可得式 ",
        "而式 ",
        "则式 ",
        "总损失为原文式",
        "总损失为原文式 ",
        "论文式",
        "本文式",
        "正文式",
        "前文式",
        "后文式",
        "上文式",
        "下文式",
        "文中式",
        "其中式",
        "原文中式",
        "附录式",
        "补充材料式",
        "原式",
        "化简后式",
        "左式",
        "右式",
        "第 3 节式",
        "总损失式 ",
        "更新式 ",
        "用直接比较 f 与源图的 l1 替换了式",
        "替换了式 ",
        "去掉式 ",
        "保留式 ",
        "修改了式 ",
        "使用了式 ",
        "结合了式 ",
        "类似式 ",
        "展开式 ",
        "对比式 ",
      ]) {
        assert.isTrue(isEquationReferenceContext(prefix), prefix);
      }
    });

    it("recognizes explicit tags, suffixes and spaced trailing numbers", function () {
      assert.equal(
        getMathEquationNumber(String.raw`F_i=Conv(F)\tag{12}`),
        "12",
      );
      assert.equal(getMathEquationNumber(String.raw`a=b\tag*{(12a)}`), "12a");
      assert.equal(getMathEquationNumber(String.raw`a=b\tag{A.1}`), "a.1");
      assert.equal(getMathEquationNumber(String.raw`a=b\qquad (12)`), "12");
      assert.equal(
        getMathEquationNumber(String.raw`a=b\quad\text{(12)}`),
        "12",
      );
      assert.deepEqual(
        getMathEquationNumbers(String.raw`\mathcal{L}=x\tag{\text{6}}`),
        ["6"],
      );
      assert.deepEqual(getMathEquationNumbers(String.raw`a=b\hspace{2em}(6)`), [
        "6",
      ]);
    });

    it("extracts multiple equation numbers including full-width parens and aligned lines", function () {
      assert.deepEqual(
        getMathEquationNumbers(
          String.raw`\begin{align} p(f|y) &= \dots \tag{1a} \\ &\propto p(y|f)p(f) \tag{1b} \end{align}`,
        ),
        ["1a", "1b"],
      );
      assert.deepEqual(
        getMathEquationNumbers(
          String.raw`\begin{gather} a = b \tag{（1a）} \\ c = d \tag*{(1b)} \end{gather}`,
        ),
        ["1a", "1b"],
      );
      assert.deepEqual(
        getMathEquationNumbers(
          String.raw`\begin{aligned} a &= b \qquad (1a) \\ c &= d \quad \text{（1b）} \end{aligned}`,
        ),
        ["1a", "1b"],
      );
      assert.deepEqual(
        getMathEquationNumbers(String.raw`a = b \quad (1) + c`),
        [],
      );
    });

    it("binds both (1a) and （1b） references in Chinese transitions to multi-tag formulas", function () {
      const root = doc.body.appendChild(new PreviewElement(doc, "div"));
      root.setAttribute("data-theme", "light");
      const formula = root.appendChild(new PreviewElement(doc, "div"));
      formula.setAttribute("data-equation-number", "1a 1b");
      formula.appendChild(new PreviewElement(doc, "math"));

      const paragraph = root.appendChild(new PreviewElement(doc, "p"));
      paragraph.textContent =
        "其中，从式 (1a) 到式 （1b）用到贝叶斯公式，省略了与 f 无关的项。";

      bindMathEquationReferences(root as unknown as HTMLElement);

      const refs = root.querySelectorAll("[data-equation-reference]");
      assert.equal(refs.length, 2);
      assert.equal(refs[0].textContent, "(1a)");
      assert.equal(refs[0].getAttribute("data-equation-reference"), "1a");
      assert.equal(refs[1].textContent, "（1b）");
      assert.equal(refs[1].getAttribute("data-equation-reference"), "1b");

      doc.emit("focusin", refs[1]);
      assert.isDefined(doc.preview);
      assert.equal(doc.preview!.children[0].tagName, "math");
      assert.equal(refs[1].getAttribute("aria-describedby"), doc.preview!.id);
    });

    it("skips ambiguous duplicate equation numbers while keeping unique ones", function () {
      const root = doc.body.appendChild(new PreviewElement(doc, "div"));
      root.setAttribute("data-theme", "light");
      const first = root.appendChild(new PreviewElement(doc, "div"));
      first.setAttribute("data-equation-number", "1a");
      first.appendChild(new PreviewElement(doc, "math"));
      const second = root.appendChild(new PreviewElement(doc, "div"));
      second.setAttribute("data-equation-number", "1a 1b");
      second.appendChild(new PreviewElement(doc, "math"));

      const paragraph = root.appendChild(new PreviewElement(doc, "p"));
      paragraph.textContent = "其中，从式 (1a) 到式 （1b）用到贝叶斯公式。";

      bindMathEquationReferences(root as unknown as HTMLElement);

      const refs = root.querySelectorAll("[data-equation-reference]");
      assert.equal(refs.length, 1);
      assert.equal(refs[0].getAttribute("data-equation-reference"), "1b");
    });

    it("binds 原文式（6） reference to numbered formula and previews on focus", function () {
      const root = doc.body.appendChild(new PreviewElement(doc, "div"));
      root.setAttribute("data-theme", "light");
      const formula = root.appendChild(new PreviewElement(doc, "div"));
      formula.setAttribute("data-equation-number", "6");
      formula.appendChild(new PreviewElement(doc, "math"));

      const paragraph = root.appendChild(new PreviewElement(doc, "p"));
      paragraph.textContent =
        "第二阶段：冻结 Ai, Av，训练 U-Fuser。总损失为原文式（6）。";

      bindMathEquationReferences(root as unknown as HTMLElement);

      const refs = root.querySelectorAll("[data-equation-reference]");
      assert.equal(refs.length, 1);
      assert.equal(refs[0].textContent, "（6）");
      assert.equal(refs[0].getAttribute("data-equation-reference"), "6");

      doc.emit("focusin", refs[0]);
      assert.isDefined(doc.preview);
      assert.equal(doc.preview!.children[0].tagName, "math");
      assert.equal(refs[0].getAttribute("aria-describedby"), doc.preview!.id);
    });

    it("binds 替换了式（6） reference to numbered formula and previews on focus", function () {
      const root = doc.body.appendChild(new PreviewElement(doc, "div"));
      root.setAttribute("data-theme", "light");
      const formula = root.appendChild(new PreviewElement(doc, "div"));
      formula.setAttribute("data-equation-number", "6");
      formula.appendChild(new PreviewElement(doc, "math"));

      const paragraph = root.appendChild(new PreviewElement(doc, "p"));
      paragraph.textContent =
        "正文进一步说明，用直接比较 f 与源图的 l1 替换了式（6）的前两项。";

      bindMathEquationReferences(root as unknown as HTMLElement);

      const refs = root.querySelectorAll("[data-equation-reference]");
      assert.equal(refs.length, 1);
      assert.equal(refs[0].textContent, "（6）");
      assert.equal(refs[0].getAttribute("data-equation-reference"), "6");

      doc.emit("focusin", refs[0]);
      assert.isDefined(doc.preview);
      assert.equal(doc.preview!.children[0].tagName, "math");
      assert.equal(refs[0].getAttribute("aria-describedby"), doc.preview!.id);
    });

    it("does not infer labels from function arguments or ordinary numbers", function () {
      for (const formula of [
        "f(12)",
        "x=12",
        "x+(12)",
        String.raw`\frac{1}{12}`,
      ]) {
        assert.isNull(getMathEquationNumber(formula));
      }
    });
  });
});
