const HTML_NS = "http://www.w3.org/1999/xhtml";
const MATHML_NS = "http://www.w3.org/1998/Math/MathML";

const HIDDEN_MATH_TAGS = new Set(["annotation", "annotation-xml"]);
const PRESERVED_INLINE_TAGS = new Set([
  "code",
  "em",
  "i",
  "strong",
  "b",
  "sub",
  "sup",
  "del",
  "s",
  "small",
  "mark",
  "span",
]);

function getTagName(node: Node): string {
  const el = node as Element;
  return (el.localName || el.tagName || "").toLowerCase();
}

function isElementNode(node: Node): node is Element {
  return node.nodeType === 1;
}

function isTextNode(node: Node): node is Text {
  return node.nodeType === 3;
}

function isMathElement(el: Element): boolean {
  return el.namespaceURI === MATHML_NS || getTagName(el) === "math";
}

function isHiddenMathNode(el: Element): boolean {
  const tag = getTagName(el);
  if (HIDDEN_MATH_TAGS.has(tag)) {
    return true;
  }
  const className = el.getAttribute?.("class") || "";
  if (/\bkatex-mathml\b/.test(className)) {
    const parent = el.parentNode;
    if (parent && isElementNode(parent)) {
      const siblings = Array.from(parent.childNodes);
      if (
        siblings.some(
          (sibling) =>
            sibling !== null &&
            isElementNode(sibling) &&
            /\bkatex-html\b/.test(sibling.getAttribute?.("class") || ""),
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

function collectVisibleText(node: Node, chunks: string[]): void {
  if (isTextNode(node)) {
    if (node.textContent) {
      chunks.push(node.textContent);
    }
    return;
  }
  if (!isElementNode(node)) {
    return;
  }
  if (isHiddenMathNode(node)) {
    return;
  }
  const children = node.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    collectVisibleText(children[i], chunks);
  }
}

/**
 * Extract human-visible plain text from rendered Markdown DOM without leaking
 * hidden MathML `<annotation>` LaTeX sources (e.g. `\mathcal{L}_f`).
 */
export function extractVisibleMarkdownText(
  root: Node | null | undefined,
): string {
  if (!root) {
    return "";
  }
  const chunks: string[] = [];
  collectVisibleText(root, chunks);
  return chunks.join("").replace(/\s+/g, " ").trim();
}

function stripIdsFromSubtree(el: Element): void {
  el.removeAttribute?.("id");
  const children = el.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (isElementNode(child)) {
      stripIdsFromSubtree(child);
    }
  }
}

function cloneHeadingChildrenInto(
  doc: Document,
  source: Node,
  target: Node,
): void {
  const children = source.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (isTextNode(child)) {
      if (child.textContent) {
        target.appendChild(doc.createTextNode(child.textContent));
      }
      continue;
    }
    if (!isElementNode(child)) {
      continue;
    }
    if (isHiddenMathNode(child)) {
      continue;
    }
    if (isMathElement(child)) {
      const clonedMath = (
        typeof doc.importNode === "function"
          ? doc.importNode(child, true)
          : child.cloneNode(true)
      ) as Element;
      stripIdsFromSubtree(clonedMath);
      if (clonedMath.getAttribute?.("display") === "block") {
        clonedMath.setAttribute?.("display", "inline");
      }
      target.appendChild(clonedMath);
      continue;
    }
    const tag = getTagName(child);
    if (PRESERVED_INLINE_TAGS.has(tag)) {
      const cloned =
        typeof doc.createElementNS === "function"
          ? doc.createElementNS(HTML_NS, tag)
          : doc.createElement(tag);
      cloneHeadingChildrenInto(doc, child, cloned);
      if (cloned.childNodes.length > 0) {
        target.appendChild(cloned);
      }
      continue;
    }
    // Unwrap interactive or non-inline elements (e.g. links, buttons, evidence
    // badges) so outline buttons never contain nested interactive controls.
    cloneHeadingChildrenInto(doc, child, target);
  }
}

/**
 * Populate a bookmark-reader outline button with sanitized inline heading
 * content (preserving rendered MathML formulas and inline formatting).
 */
export function populateOutlineItemContent(
  doc: Document,
  target: HTMLElement,
  headingElement: HTMLElement,
): void {
  if (typeof target.replaceChildren === "function") {
    target.replaceChildren();
  } else {
    while (target.firstChild) {
      target.removeChild(target.firstChild);
    }
  }
  cloneHeadingChildrenInto(doc, headingElement, target);
  if (target.childNodes.length === 0) {
    const fallback = extractVisibleMarkdownText(headingElement);
    if (fallback) {
      target.appendChild(doc.createTextNode(fallback));
    }
  }
}
