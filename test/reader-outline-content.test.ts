import { assert } from "chai";
import {
  extractVisibleMarkdownText,
  populateOutlineItemContent,
} from "../src/modules/ui/chat-panel/ReaderOutlineContent.ts";

class StubNode {
  readonly childNodes: StubNode[] = [];
  readonly attributes = new Map<string, string>();
  parentNode: StubNode | null = null;
  readonly ownerDocument: StubDocument;
  readonly nodeType: number;
  readonly localName: string;
  readonly namespaceURI: string | null;
  data: string;

  constructor(
    ownerDocument: StubDocument,
    nodeType: number,
    localName: string,
    namespaceURI: string | null = null,
    data = "",
  ) {
    this.ownerDocument = ownerDocument;
    this.nodeType = nodeType;
    this.localName = localName;
    this.namespaceURI = namespaceURI;
    this.data = data;
  }

  get tagName(): string {
    return this.localName.toUpperCase();
  }

  get firstChild(): StubNode | null {
    return this.childNodes[0] ?? null;
  }

  get textContent(): string {
    if (this.nodeType === 3) {
      return this.data;
    }
    return this.childNodes.map((child) => child.textContent).join("");
  }

  set textContent(value: string) {
    this.childNodes.length = 0;
    if (value) {
      this.appendChild(this.ownerDocument.createTextNode(value));
    }
  }

  appendChild<T extends StubNode>(child: T): T {
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  removeChild<T extends StubNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  replaceChildren(...nodes: StubNode[]): void {
    this.childNodes.forEach((child) => {
      child.parentNode = null;
    });
    this.childNodes.length = 0;
    nodes.forEach((node) => this.appendChild(node));
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  cloneNode(deep = false): StubNode {
    const cloned = new StubNode(
      this.ownerDocument,
      this.nodeType,
      this.localName,
      this.namespaceURI,
      this.data,
    );
    this.attributes.forEach((value, key) => cloned.setAttribute(key, value));
    if (deep) {
      this.childNodes.forEach((child) =>
        cloned.appendChild(child.cloneNode(true)),
      );
    }
    return cloned;
  }
}

class StubDocument {
  createElement(tag: string): StubNode {
    return new StubNode(
      this,
      1,
      tag.toLowerCase(),
      "http://www.w3.org/1999/xhtml",
    );
  }

  createElementNS(ns: string, tag: string): StubNode {
    return new StubNode(this, 1, tag.toLowerCase(), ns);
  }

  createTextNode(text: string): StubNode {
    return new StubNode(this, 3, "#text", null, text);
  }

  importNode(node: StubNode, deep = false): StubNode {
    return node.cloneNode(deep);
  }
}

function createMathMlSubscript(
  doc: StubDocument,
  base: string,
  sub: string,
  tex: string,
  display?: "block" | "inline",
): StubNode {
  const mathNs = "http://www.w3.org/1998/Math/MathML";
  const math = doc.createElementNS(mathNs, "math");
  if (display) {
    math.setAttribute("display", display);
  }
  const semantics = doc.createElementNS(mathNs, "semantics");
  const msub = doc.createElementNS(mathNs, "msub");
  const mi1 = doc.createElementNS(mathNs, "mi");
  mi1.setAttribute("id", "dup-id");
  mi1.appendChild(doc.createTextNode(base));
  const mi2 = doc.createElementNS(mathNs, "mi");
  mi2.appendChild(doc.createTextNode(sub));
  msub.appendChild(mi1);
  msub.appendChild(mi2);
  const annotation = doc.createElementNS(mathNs, "annotation");
  annotation.setAttribute("encoding", "application/x-tex");
  annotation.appendChild(doc.createTextNode(tex));
  semantics.appendChild(msub);
  semantics.appendChild(annotation);
  math.appendChild(semantics);
  return math;
}

describe("ReaderOutlineContent", function () {
  it("strips hidden MathML annotation TeX when extracting visible heading text", function () {
    const doc = new StubDocument();
    const h4 = doc.createElement("h4");
    h4.appendChild(doc.createTextNode("(1) 图像融合损失 "));
    const span = doc.createElement("span");
    span.appendChild(createMathMlSubscript(doc, "L", "f", "\\mathcal{L}_f"));
    h4.appendChild(span);

    // Raw textContent leaks the hidden TeX annotation:
    assert.include(h4.textContent, "\\mathcal{L}_f");
    // Visible extractor omits <annotation>:
    assert.strictEqual(
      extractVisibleMarkdownText(h4 as unknown as Node),
      "(1) 图像融合损失 Lf",
    );
  });

  it("preserves rendered MathML in outline buttons while sanitizing display mode and nested controls", function () {
    const doc = new StubDocument();
    const h4 = doc.createElement("h4");
    h4.appendChild(doc.createTextNode("(3) 总损失函数 "));

    const mathWrapper = doc.createElement("span");
    mathWrapper.appendChild(
      createMathMlSubscript(doc, "L", "total", "\\mathcal{L}_{total}", "block"),
    );
    h4.appendChild(mathWrapper);

    // Nested link & button inside heading must be unwrapped so outline button
    // never contains nested interactive elements.
    const link = doc.createElement("a");
    link.setAttribute("href", "https://example.com");
    const code = doc.createElement("code");
    code.appendChild(doc.createTextNode("L_total"));
    link.appendChild(code);
    h4.appendChild(doc.createTextNode(" "));
    h4.appendChild(link);

    const button = doc.createElement("button");
    populateOutlineItemContent(
      doc as unknown as Document,
      button as unknown as HTMLElement,
      h4 as unknown as HTMLElement,
    );

    // Find cloned <math> element
    const spanChild = button.childNodes.find((n) => n.localName === "span");
    assert.isDefined(spanChild);
    const clonedMath = spanChild!.childNodes.find(
      (n) => n.localName === "math",
    );
    assert.isDefined(clonedMath);
    assert.strictEqual(clonedMath!.getAttribute("display"), "inline");

    // Nested IDs inside cloned MathML should be stripped
    const semantics = clonedMath!.childNodes[0];
    const msub = semantics.childNodes[0];
    assert.isNull(msub.childNodes[0].getAttribute("id"));

    // Interactive <a> should be unwrapped, preserving inner <code>
    assert.isUndefined(button.childNodes.find((n) => n.localName === "a"));
    const preservedCode = button.childNodes.find((n) => n.localName === "code");
    assert.isDefined(preservedCode);
    assert.strictEqual(preservedCode!.textContent, "L_total");

    // Visible text on the populated button remains free of raw TeX
    assert.strictEqual(
      extractVisibleMarkdownText(button as unknown as Node),
      "(3) 总损失函数 Ltotal L_total",
    );
  });
});
