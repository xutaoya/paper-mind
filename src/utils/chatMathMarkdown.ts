const MATH_NS = "http://www.w3.org/1998/Math/MathML";
const HTML_NS = "http://www.w3.org/1999/xhtml";

export function normalizeMathContent(content: string): string {
  return content.replace(/\\_/g, "_");
}

/** A closing $$ can be followed by punctuation, citations or other prose. */
export function findDisplayMathClosingDelimiter(line: string): number {
  for (let index = 0; index < line.length - 1; index++) {
    if (line[index] !== "$" || line[index + 1] !== "$") continue;
    let backslashes = 0;
    for (
      let before = index - 1;
      before >= 0 && line[before] === "\\";
      before--
    ) {
      backslashes++;
    }
    if (backslashes % 2 === 0) return index;
  }
  return -1;
}

export function containsInlineMathDelimiters(content: string): boolean {
  return /(^|[^\\])\$(?!\$)[^$\n]+?\$(?!\$)/m.test(content);
}

/**
 * Markdown treats 4+ spaces after a blockquote ordered-list marker as an
 * indented code block. Model-generated pseudo-nested steps often use deeper
 * indentation, which leaves inline math as literal $...$ inside <pre><code>.
 */
export function normalizeBlockquoteListIndentation(content: string): string {
  if (!content.includes(">")) {
    return content;
  }
  return content.replace(
    /(^|\n)([ \t]*>\s*\d+\.)\s{4,}/gm,
    (_, prefix, marker) => `${prefix}${marker}   `,
  );
}

export function deltaContainsMathMarkup(delta: string): boolean {
  return delta.includes("$") || delta.includes("\\(") || delta.includes("\\[");
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function normalizeEmphasisDelimiters(markdown: string): string {
  if (!markdown.includes("*") && !markdown.includes("_")) {
    return markdown;
  }
  let normalized = markdown.replace(
    /\*\*([^*\n]+?)[ \t]+\*\*/g,
    (_, text: string) => `**${text.trimEnd()}**`,
  );
  normalized = normalized.replace(
    /\*\*[ \t]+([^*\n]+?)\*\*/g,
    (_, text: string) => `**${text.trimStart()}**`,
  );
  if (normalized.includes("__")) {
    normalized = normalized.replace(
      /__([^_\n]+?)[ \t]+__/g,
      (_, text: string) => `__${text.trimEnd()}__`,
    );
    normalized = normalized.replace(
      /__[ \t]+([^_\n]+?)__/g,
      (_, text: string) => `__${text.trimStart()}__`,
    );
  }
  normalized = normalized.replace(
    /(?<!\*)\*([^*\n]+?)[ \t]+\*(?!\*)/g,
    (_, text: string) => `*${text.trimEnd()}*`,
  );
  normalized = normalized.replace(
    /(?<!\*)\*[ \t]+([^*\n]+?)\*(?!\*)/g,
    (_, text: string) => `*${text.trimStart()}*`,
  );
  return normalized;
}

const STRONG_EMPHASIS_QUOTE_PATTERN = /["“”‘’「」『』]/;
const STRONG_EMPHASIS_FOLLOW_PATTERN =
  /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef：:，,。．；;！!？?、\s]|$/;
const STRONG_EMPHASIS_CJK_LEAD_PATTERN =
  /^[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/u;
const STRONG_EMPHASIS_PUNCTUATION_LEAD_PATTERN = /^[\p{P}\p{S}]/u;
const STRONG_EMPHASIS_WORD_CHAR_PATTERN = /^[\p{L}\p{N}]/u;
// eslint-disable-next-line no-control-regex
const STRONG_EMPHASIS_INLINE_CODE_LEAD_PATTERN = /^\x00PRESERVE_INLINE_\d+\x00/;
const STRONG_EMPHASIS_INLINE_CODE_TRAIL_PATTERN =
  // eslint-disable-next-line no-control-regex
  /\x00PRESERVE_INLINE_\d+\x00$/;

/**
 * markdown-it can leave ** literals at CJK/punctuation boundaries, including
 * punctuation-led labels and inline code immediately adjacent to CJK/word prose.
 * Only rewrite those spans so ordinary bold does not become extra HTML on every message.
 */
export function preserveStrongEmphasisAsHtml(content: string): string {
  if (!content.includes("**")) {
    return content;
  }
  return content.replace(
    /\*\*([^*\n]+?)\*\*/g,
    (match, text: string, offset: number, source: string) => {
      const trimmed = text.trim();
      if (!trimmed) {
        return match;
      }
      const after = source.slice(offset + match.length);
      if (STRONG_EMPHASIS_QUOTE_PATTERN.test(trimmed)) {
        if (STRONG_EMPHASIS_FOLLOW_PATTERN.test(after)) {
          return `<strong>${escapeHtmlText(trimmed)}</strong>`;
        }
      }
      if (STRONG_EMPHASIS_CJK_LEAD_PATTERN.test(after)) {
        return `<strong>${escapeHtmlText(trimmed)}</strong>`;
      }
      const before = source.slice(Math.max(0, offset - 1), offset);
      if (
        STRONG_EMPHASIS_CJK_LEAD_PATTERN.test(before) &&
        (STRONG_EMPHASIS_PUNCTUATION_LEAD_PATTERN.test(trimmed) ||
          STRONG_EMPHASIS_INLINE_CODE_LEAD_PATTERN.test(trimmed))
      ) {
        return `<strong>${escapeHtmlText(trimmed)}</strong>`;
      }
      if (
        (STRONG_EMPHASIS_WORD_CHAR_PATTERN.test(before) &&
          STRONG_EMPHASIS_INLINE_CODE_LEAD_PATTERN.test(trimmed)) ||
        (STRONG_EMPHASIS_WORD_CHAR_PATTERN.test(after) &&
          STRONG_EMPHASIS_INLINE_CODE_TRAIL_PATTERN.test(trimmed))
      ) {
        return `<strong>${escapeHtmlText(trimmed)}</strong>`;
      }
      return match;
    },
  );
}

export function repairIncompleteInlineMath(content: string): string {
  if (!content.includes("$")) {
    return content;
  }
  return content
    .split("\n")
    .map((line) => {
      let mathOpen = false;
      let openIndex = -1;

      for (let index = 0; index < line.length; index += 1) {
        if (line[index] !== "$") {
          continue;
        }

        let backslashes = 0;
        for (
          let cursor = index - 1;
          cursor >= 0 && line[cursor] === "\\";
          cursor -= 1
        ) {
          backslashes += 1;
        }
        if (backslashes % 2 === 1) {
          continue;
        }

        if (!mathOpen) {
          mathOpen = true;
          openIndex = index;
        } else {
          mathOpen = false;
          openIndex = -1;
        }
      }

      if (!mathOpen || openIndex < 0) {
        return line;
      }

      return `${line.slice(0, openIndex)}\\${line.slice(openIndex)}`;
    })
    .join("\n");
}

export function extractMathMLMarkup(katexHtml: string): string | null {
  const match = katexHtml.match(/<math\b[\s\S]*?<\/math>/i);
  return match?.[0] ?? null;
}

export function parseMathMLMarkup(mathMarkup: string): Element | null {
  const parser = new DOMParser();
  const mathDoc = parser.parseFromString(mathMarkup, "application/xml");
  if (mathDoc.querySelector("parsererror")) {
    return null;
  }
  const mathNode = mathDoc.documentElement;
  if (!mathNode || mathNode.localName !== "math") {
    return null;
  }
  if (!mathNode.namespaceURI) {
    mathNode.setAttribute("xmlns", MATH_NS);
  }
  return mathNode;
}

export function importMathMLIntoDocument(
  doc: Document,
  parent: HTMLElement,
  mathMarkup: string,
): boolean {
  const mathNode = parseMathMLMarkup(mathMarkup);
  if (!mathNode) return false;
  parent.appendChild(doc.importNode(mathNode, true));
  return true;
}

export function importKaTeXHtmlIntoDocument(
  doc: Document,
  parent: HTMLElement,
  htmlNamespace: string,
  katexHtml: string,
): boolean {
  const namespace = htmlNamespace || HTML_NS;
  const wrapped = `<div xmlns="${namespace}">${katexHtml}</div>`;

  try {
    const parsed = new DOMParser().parseFromString(
      wrapped,
      "application/xhtml+xml",
    );
    if (!parsed.querySelector("parsererror")) {
      const root = parsed.documentElement;
      while (root.firstChild) {
        parent.appendChild(doc.importNode(root.firstChild, true));
      }
      if (parent.lastChild) {
        return true;
      }
    }
  } catch {
    // Fall back to innerHTML below.
  }

  const container = doc.createElementNS(namespace, "span");
  container.innerHTML = katexHtml;
  if (!container.childNodes.length) {
    return false;
  }

  while (container.firstChild) {
    parent.appendChild(container.firstChild);
  }
  return true;
}
