import { getString } from "../../../utils/locale";
import { chatColors } from "../../../utils/colors";
import { isDarkMode } from "./ChatPanelTheme";
import { HTML_NS } from "./types";

const installedDocuments = new WeakSet<Document>();
const SOURCE_SELECTOR = "[data-math-preview-source]";
const PREVIEW_ID = "paperchat-math-formula-preview";
const referenceTargets = new WeakMap<HTMLElement, HTMLElement>();
const EQUATION_NUMBER = "(?:[A-Za-z]\\.?)?\\d+(?:\\.\\d+)*[A-Za-z]?";
const EXPLICIT_EQUATION_NOUN =
  "公式|方程(?:式)?|(?:不|恒)?等式|表达式|算式|式子|(?:递推|关系|解析|近似|展开|定义|约束|目标|判别|更新|迭代|损失|优化|特征|守恒|变换|计算|估计)式|(?:其|文|原文|论文|本文|正文|前文|后文|上文|下文|附录|补充材料|本节|该节|本章|该章)中式|(?:对比|相比|比较)式|\\beq(?:uation|n)?s?\\.?";
const NON_EQUATION_SHI_PREFIX =
  "(?:形|方|模|格|样|范|款|程|仪|招|制|版|图|句|体|因|正|显|隐|闭|开|新|旧|老|中|西|美|欧|日|韩|港|台|流|批|块|链|树|网|塔|多项|单项|行列|合成|组合|混合|嵌入|分布|交互|启发|渐进|递进|增量|递归|生成|对抗|监督|扩散|跳跃|螺旋|爆发|瀑布|阶梯|一站|便携|沉浸|响应|声明|命令|函数|级联|串联|并联|开放|封闭|流水线|插拔|手持|可穿戴|自回归|自监督|非监督)";
const EQUATION_REFERENCE_PREFIX = new RegExp(
  `(?:${EXPLICIT_EQUATION_NOUN}|(?<!${NON_EQUATION_SHI_PREFIX})式)\\s*(?:[（(]\\s*${EQUATION_NUMBER}\\s*[)）]\\s*(?:[,，、]\\s*(?:\\b(?:and|or)\\b|和|及|与|或)?|[\\-–—~～]|\\b(?:and|or|to)\\b|和|及|与|或|至|到)\\s*)*$`,
  "i",
);

export function isEquationReferenceContext(prefix: string): boolean {
  // Matching a number is insufficient: require an explicit equation cue.
  return EQUATION_REFERENCE_PREFIX.test(prefix);
}

/** Only explicit labels count; f(12) must not be mistaken for equation 12. */
export function getMathEquationNumbers(latex: string): string[] {
  const numbers: string[] = [];
  const seen = new Set<string>();
  const add = (value: string): void => {
    const normalized = value.toLowerCase();
    if (seen.has(normalized)) return;
    seen.add(normalized);
    numbers.push(normalized);
  };

  const tagPattern = new RegExp(
    `\\\\tag\\*?\\s*\\{\\s*(?:\\\\(?:text|mathrm|textbf)\\s*\\{\\s*)?[（(]?\\s*(${EQUATION_NUMBER})\\s*[)）]?\\s*\\}?\\s*\\}`,
    "g",
  );
  for (const match of latex.matchAll(tagPattern)) {
    add(match[1]);
  }
  if (numbers.length > 0) return numbers;

  const trailingPattern = new RegExp(
    `\\\\(?:qquad|quad|hfill|hspace\\s*\\{[^}]+\\})\\s*(?:\\\\(?:text|mathrm|textbf)\\s*\\{\\s*)?[（(]\\s*(${EQUATION_NUMBER})\\s*[)）]\\s*\\}?(?=\\s*(?:\\\\\\\\(?:\\[[^\\]]*\\])?|\\\\end\\s*\\{[^}]+\\}|$))`,
    "g",
  );
  for (const match of latex.matchAll(trailingPattern)) {
    add(match[1]);
  }
  return numbers;
}

/** Return the first explicit equation number if present. */
export function getMathEquationNumber(latex: string): string | null {
  return getMathEquationNumbers(latex)[0] ?? null;
}

const equationTargetsByRoot = new WeakMap<
  HTMLElement,
  Map<string, HTMLElement>
>();

/** Bind references only to numbered formulas in this rendered answer. */
export function bindMathEquationReferences(
  root: HTMLElement,
  unchangedBlocks = 0,
): void {
  const doc = root.ownerDocument;
  if (!doc.defaultView || typeof doc.createTreeWalker !== "function") return;
  const equations = new Map<string, HTMLElement>();
  const ambiguous = new Set<string>();
  root
    .querySelectorAll<HTMLElement>("[data-equation-number]")
    .forEach((node) => {
      const raw = node.getAttribute("data-equation-number") || "";
      const numbers = new Set(
        raw.trim().toLowerCase().split(/\s+/).filter(Boolean),
      );
      for (const number of numbers) {
        if (equations.has(number)) ambiguous.add(number);
        else equations.set(number, node);
      }
    });
  for (const number of ambiguous) equations.delete(number);
  const previous = equationTargetsByRoot.get(root);
  const sameTargets =
    equations.size === (previous?.size ?? 0) &&
    Array.from(equations).every(
      ([number, target]) => previous?.get(number) === target,
    );
  if (equations.size) equationTargetsByRoot.set(root, equations);
  else equationTargetsByRoot.delete(root);
  if (previous && !sameTargets) {
    // A later equation may resolve a forward reference, replace its target or
    // make its number ambiguous. Retain the surrounding paragraphs and MathML.
    root
      .querySelectorAll<HTMLElement>("[data-equation-reference]")
      .forEach((ref) => {
        const target = equations.get(
          ref.getAttribute("data-equation-reference")!.toLowerCase(),
        );
        if (target) referenceTargets.set(ref, target);
        else ref.replaceWith(doc.createTextNode(ref.textContent || ""));
      });
  }
  if (equations.size === 0) return;

  const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */);
  const pattern = new RegExp(`[（(]\\s*(${EQUATION_NUMBER})\\s*[)）]`, "g");
  const texts: Text[] = [];
  let first: Node | null;
  if (sameTargets && unchangedBlocks > 0) {
    first = root.childNodes[unchangedBlocks];
    if (!first) return;
    walker.currentNode = first;
  } else {
    first = walker.nextNode();
  }
  for (let node = first; node; node = walker.nextNode()) {
    if (node.nodeType !== 3) continue;
    const text = node as Text;
    pattern.lastIndex = 0;
    if (
      pattern.test(text.data) &&
      !text.parentElement?.closest(
        "h1, h2, h3, h4, h5, h6, math, pre, code, button, a, [data-math-preview-source], [data-equation-number]",
      )
    ) {
      texts.push(text);
    }
  }
  for (const text of texts) {
    pattern.lastIndex = 0;
    // Markdown emphasis may split "Fig. 2" and "(2)" into separate text nodes.
    const block =
      text.parentElement?.closest("p, li, td, th, h1, h2, h3, h4, h5, h6") ||
      root;
    const range = doc.createRange();
    range.selectNodeContents(block);
    range.setEnd(text, 0);
    const precedingText = range.toString();
    let match: RegExpExecArray | null;
    let start = 0;
    const fragment = doc.createDocumentFragment();
    const pending: Array<{ reference: HTMLElement; target: HTMLElement }> = [];
    while ((match = pattern.exec(text.data))) {
      const target = equations.get(match[1].toLowerCase());
      if (
        !target ||
        !isEquationReferenceContext(
          precedingText + text.data.slice(0, match.index),
        )
      ) {
        continue;
      }
      fragment.appendChild(
        doc.createTextNode(text.data.slice(start, match.index)),
      );
      const reference = doc.createElementNS(HTML_NS, "span") as HTMLElement;
      reference.textContent = match[0];
      reference.setAttribute("data-equation-reference", match[1]);
      pending.push({ reference, target });
      fragment.appendChild(reference);
      start = pattern.lastIndex;
    }
    if (start > 0) {
      fragment.appendChild(doc.createTextNode(text.data.slice(start)));
      text.parentNode?.replaceChild(fragment, text);
      for (const item of pending) {
        enableEquationReferencePreview(item.reference, item.target);
      }
    }
  }
}

function elementFromTarget(target: EventTarget | null): Element | null {
  const node = target as Node | null;
  return node?.nodeType === 1 ? (node as Element) : node?.parentElement || null;
}

/** Delegate once per document; clone MathML only while a preview is visible. */
export function enableEquationReferencePreview(
  element: HTMLElement,
  formula: HTMLElement,
): void {
  referenceTargets.set(element, formula);
  element.setAttribute("data-math-preview-source", "true");
  element.setAttribute("tabindex", "0");
  const mode = element.closest("[data-theme]")?.getAttribute("data-theme");
  const dark = mode ? mode === "dark" : isDarkMode();
  element.style.color = dark ? "#58a6ff" : chatColors.markdownLink;
  element.style.textDecoration = "none";
  element.style.cursor = "pointer";

  const doc = element.ownerDocument;
  const view = doc.defaultView;
  if (!view || installedDocuments.has(doc)) return;
  installedDocuments.add(doc);

  let source: HTMLElement | null = null;
  let preview: HTMLElement | null = null;
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  let observer: MutationObserver | undefined;

  const cancelHide = (): void => {
    clearTimeout(hideTimer);
    hideTimer = undefined;
  };

  const close = (): void => {
    clearTimeout(showTimer);
    showTimer = undefined;
    cancelHide();
    observer?.disconnect();
    observer = undefined;
    source?.removeAttribute("aria-describedby");
    source = null;
    preview?.remove();
    preview = null;
  };

  const show = (candidate: HTMLElement): void => {
    showTimer = undefined;
    if (source !== candidate || !candidate.isConnected) {
      close();
      return;
    }
    const formula = referenceTargets.get(candidate);
    const math = formula?.querySelector("math");
    if (!math || !formula?.isConnected) {
      close();
      return;
    }

    const mode = candidate.closest("[data-theme]")?.getAttribute("data-theme");
    const dark = mode ? mode === "dark" : isDarkMode();
    const margin = 12;
    const gap = 6;
    const viewportWidth = view.innerWidth || doc.documentElement.clientWidth;
    const viewportHeight = view.innerHeight || doc.documentElement.clientHeight;
    const card = doc.createElementNS(HTML_NS, "div") as HTMLElement;
    card.id = PREVIEW_ID;
    card.setAttribute("role", "tooltip");
    card.setAttribute("aria-label", getString("chat-math-preview"));
    Object.assign(card.style, {
      position: "fixed",
      zIndex: "2147483000",
      boxSizing: "border-box",
      width: "max-content",
      maxWidth: `${Math.max(1, Math.min(640, viewportWidth - margin * 2))}px`,
      maxHeight: `${Math.max(1, Math.min(360, viewportHeight - margin * 2))}px`,
      overflow: "auto",
      padding: "16px 20px",
      border: `1px solid ${dark ? "#444850" : "#dfe2e7"}`,
      borderRadius: "10px",
      background: dark ? "#25272b" : "#ffffff",
      color: dark ? "#eceef1" : "#20242b",
      boxShadow: dark
        ? "0 8px 28px rgba(0, 0, 0, 0.4)"
        : "0 8px 28px rgba(15, 23, 42, 0.14)",
      fontSize: "24px",
      lineHeight: "1.6",
      whiteSpace: "nowrap",
      overflowWrap: "normal",
      wordBreak: "normal",
      scrollbarWidth: "thin",
      scrollbarColor: `${dark ? "#646974" : "#b4bac4"} transparent`,
      visibility: "hidden",
    });
    const enlarged = math.cloneNode(true) as MathMLElement;
    enlarged.setAttribute("display", "block");
    Object.assign(enlarged.style, {
      margin: "0",
      fontSize: "1em",
      width: "max-content",
    });
    card.appendChild(enlarged);
    (doc.body || doc.documentElement).appendChild(card);
    preview = card;

    const anchor = candidate.getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    const left = Math.max(
      margin,
      Math.min(anchor.left, viewportWidth - rect.width - margin),
    );
    const below = anchor.bottom + gap;
    const above = anchor.top - rect.height - gap;
    const top =
      below + rect.height <= viewportHeight - margin
        ? below
        : Math.max(margin, above);
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
    card.style.visibility = "visible";
    candidate.setAttribute("aria-describedby", PREVIEW_ID);

    // Streaming rerenders and panel teardown must not leave an orphan overlay.
    observer = new view.MutationObserver(() => {
      if (!candidate.isConnected || !formula.isConnected) close();
    });
    observer.observe(doc.documentElement, { childList: true, subtree: true });
  };

  const enter = (target: EventTarget | null, immediate = false): void => {
    const element = elementFromTarget(target);
    if (element && preview?.contains(element)) {
      cancelHide();
      return;
    }
    const candidate = element?.closest(SOURCE_SELECTOR) as HTMLElement | null;
    if (!candidate) return;
    if (source === candidate) {
      cancelHide();
      return;
    }
    close();
    source = candidate;
    if (immediate) show(candidate);
    else showTimer = setTimeout(() => show(candidate), 200);
  };

  const leave = (target: EventTarget | null): void => {
    if (!source) return;
    const element = elementFromTarget(target);
    if (
      (element && (source.contains(element) || preview?.contains(element))) ||
      doc.activeElement === source
    ) {
      return;
    }
    cancelHide();
    hideTimer = setTimeout(close, 150);
  };

  doc.addEventListener("pointerover", (event) => enter(event.target));
  doc.addEventListener("pointerout", (event) => leave(event.relatedTarget));
  doc.addEventListener("focusin", (event) => enter(event.target, true));
  doc.addEventListener("focusout", (event) => leave(event.relatedTarget));
  doc.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  });
  doc.addEventListener(
    "scroll",
    (event) => {
      const target = elementFromTarget(event.target);
      if (target && preview?.contains(target)) return;
      close();
    },
    true,
  );
  doc.addEventListener("pointerdown", (event) => {
    const target = elementFromTarget(event.target);
    if (target && (source?.contains(target) || preview?.contains(target)))
      return;
    close();
  });
  view.addEventListener("resize", close);
  view.addEventListener("blur", close);
  view.addEventListener("pagehide", close);
}
