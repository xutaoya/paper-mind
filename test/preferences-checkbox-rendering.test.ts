import { readFileSync } from "node:fs";
import { assert } from "chai";

describe("preferences checkbox rendering", function () {
  it("uses the native Zotero appearance for every XUL checkbox", function () {
    const markup = readFileSync(
      new URL("../addon/content/preferences.xhtml", import.meta.url),
      "utf8",
    );
    const checkboxes = markup.match(/<checkbox\b[^>]*\/?\s*>/g) ?? [];

    assert.isNotEmpty(checkboxes);
    for (const checkbox of checkboxes) {
      assert.include(checkbox, 'native="true"', checkbox);
    }
  });

  it("localizes XUL checkbox labels without replacing their native content", function () {
    const checkboxMessageIds = [
      "pref-aisummary-auto-generate-on-item-add",
      "pref-aisummary-include-annotations",
    ];

    for (const locale of ["en-US", "zh-CN"]) {
      const messages = readFileSync(
        new URL(`../addon/locale/${locale}/preferences.ftl`, import.meta.url),
        "utf8",
      );

      for (const messageId of checkboxMessageIds) {
        assert.match(
          messages,
          new RegExp(`^${messageId}\\s*=\\s*\\n\\s+\\.label\\s*=`, "m"),
          `${locale}: ${messageId}`,
        );
      }
    }
  });

  it("does not apply text-input full-width rules to preference checkboxes", function () {
    const css = readFileSync(
      new URL("../addon/content/paperchat-preferences.css", import.meta.url),
      "utf8",
    );
    const broadMatches =
      css.match(/input:not\(\[type="range"\]\)[^\n{]*/g) ?? [];

    assert.isNotEmpty(broadMatches);
    for (const selector of broadMatches) {
      assert.include(selector, ':not([type="checkbox"])', selector);
      assert.include(selector, ':not([type="radio"])', selector);
    }
  });

  it("keeps MinerU cache table selection column and checkboxes explicitly sized", function () {
    const mineruCss = readFileSync(
      new URL("../addon/content/mineru-preferences.css", import.meta.url),
      "utf8",
    );
    assert.match(
      mineruCss,
      /\.mineru-pref-col-select\s*\{[^}]*min-width:\s*34px/s,
    );
    assert.match(
      mineruCss,
      /\.mineru-pref-col-select\s+input\[type="checkbox"\]\s*\{[^}]*min-width:\s*14px[^}]*\}/s,
    );
    assert.match(
      mineruCss,
      /\.mineru-pref-col-select\s+input\[type="checkbox"\]\s*\{[^}]*width:\s*14px[^}]*height:\s*14px/s,
    );

    const mineruUi = readFileSync(
      new URL(
        "../src/modules/preferences/MinerUSettingsUI.ts",
        import.meta.url,
      ),
      "utf8",
    );
    assert.include(mineruUi, 'const HTML_NS = "http://www.w3.org/1999/xhtml"');
    assert.include(mineruUi, "doc.createElementNS(HTML_NS, tag)");
    assert.notInclude(mineruUi, 'doc.createElement("input")');
  });
});
