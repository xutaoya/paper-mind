import { readFileSync } from "node:fs";
import { assert } from "chai";
import pkg from "../package.json";
import {
  computeHoloTiltMetrics,
  formatPaperMindVersionLabel,
  PAPERMIND_GITHUB_DISCUSSIONS_URL,
  PAPERMIND_GITHUB_ISSUES_URL,
  PAPERMIND_GITHUB_RELEASES_URL,
  PAPERMIND_GITHUB_REPO_URL,
  registerAboutFooterPrefsScripts,
} from "../src/modules/preferences/AboutFooterUI.ts";

describe("preferences about colophon footer", function () {
  it("renders holographic colophon markup and attribute-only tooltip l10n keys", function () {
    const markup = readFileSync(
      new URL("../addon/content/preferences.xhtml", import.meta.url),
      "utf8",
    );

    assert.include(markup, 'class="paperchat-prefs-colophon-stage"');
    assert.include(markup, 'id="pref-about-footer"');
    assert.include(markup, 'class="paperchat-colophon-holo"');
    assert.include(markup, 'class="paperchat-colophon-sparkle"');
    assert.include(markup, 'class="paperchat-colophon-glare"');
    assert.notInclude(markup, 'id="pref-about-holo-seal"');
    assert.include(markup, 'id="pref-about-version-btn"');
    assert.include(markup, 'id="pref-about-version-text"');
    assert.include(markup, "v__buildVersion__");
    assert.include(markup, 'id="pref-about-star-btn"');
    assert.include(markup, 'id="pref-about-discussions-btn"');
    assert.include(markup, 'id="pref-about-issues-btn"');

    for (const locale of ["zh-CN", "en-US"]) {
      const ftl = readFileSync(
        new URL(`../addon/locale/${locale}/preferences.ftl`, import.meta.url),
        "utf8",
      );
      for (const tooltipKey of [
        "pref-about-mark-tooltip",
        "pref-about-version-tooltip",
        "pref-about-star-tooltip",
        "pref-about-discussions-tooltip",
        "pref-about-issues-tooltip",
      ]) {
        assert.match(
          ftl,
          new RegExp(`${tooltipKey}\\s*=\\s*\\r?\\n\\s+\\.title\\s*=`),
          `${locale} ${tooltipKey} must use .title attribute syntax so Fluent preserves child SVG icons`,
        );
      }
    }
  });

  it("formats version labels and falls back to package.json version", function () {
    assert.equal(
      formatPaperMindVersionLabel("v__buildVersion__"),
      `v${pkg.version}`,
    );
    assert.equal(formatPaperMindVersionLabel(""), `v${pkg.version}`);
    assert.equal(formatPaperMindVersionLabel("3.4.0"), "v3.4.0");
    assert.equal(formatPaperMindVersionLabel("v3.4.0"), "v3.4.0");
  });

  it("computes clamped 3D holographic tilt and foil parallax metrics", function () {
    const center = computeHoloTiltMetrics(0.5, 0.5);
    assert.equal(center.xPct, 50);
    assert.equal(center.yPct, 50);
    assert.equal(center.phaseDeg, 0);
    assert.equal(center.rotateXDeg, 0);
    assert.equal(center.rotateYDeg, 0);
    assert.equal(center.parallaxXPx, 0);
    assert.equal(center.parallaxYPx, 0);

    const topRight = computeHoloTiltMetrics(1.4, -0.2);
    assert.equal(topRight.xPct, 100);
    assert.equal(topRight.yPct, 0);
    assert.isAbove(topRight.rotateXDeg, 0);
    assert.isAbove(topRight.rotateYDeg, 0);
    assert.isAbove(topRight.parallaxXPx, 0);
    assert.isBelow(topRight.parallaxYPx, 0);
    assert.isAbove(topRight.phaseDeg, center.phaseDeg);
    assert.isAtLeast(topRight.bgXPct, 0);
    assert.isAtMost(topRight.bgXPct, 100);
    assert.isAtLeast(topRight.bgYPct, 0);
    assert.isAtMost(topRight.bgYPct, 100);
    assert.isAtLeast(topRight.bg2XPct, 0);
    assert.isAtMost(topRight.bg2XPct, 100);
    assert.isAtLeast(topRight.bg2YPct, 0);
    assert.isAtMost(topRight.bg2YPct, 100);

    const bottomLeft = computeHoloTiltMetrics(-0.5, 1.5);
    assert.isAtLeast(bottomLeft.bgXPct, 0);
    assert.isAtMost(bottomLeft.bgXPct, 100);
    assert.isAtLeast(bottomLeft.bgYPct, 0);
    assert.isAtMost(bottomLeft.bgYPct, 100);
    assert.isAtLeast(bottomLeft.bg2XPct, 0);
    assert.isAtMost(bottomLeft.bg2XPct, 100);
    assert.isAtLeast(bottomLeft.bg2YPct, 0);
    assert.isAtMost(bottomLeft.bg2YPct, 100);
  });

  it("binds GitHub links and holographic foil interactions idempotently", function () {
    const launchedUrls: string[] = [];
    const globalWithZotero = globalThis as unknown as {
      Zotero?: { launchURL: (url: string) => void };
    };
    const prevZotero = globalWithZotero.Zotero;
    globalWithZotero.Zotero = {
      launchURL: (url: string) => {
        launchedUrls.push(url);
      },
    };

    try {
      const makeInteractive = () => {
        const listeners: Record<string, Array<(e: Event) => void>> = {};
        const attrs = new Map<string, string>();
        const cssVars = new Map<string, string>();
        const classes = new Set<string>();
        return {
          attrs,
          cssVars,
          classes,
          textContent: "",
          offsetWidth: 400,
          classList: {
            add: (c: string) => classes.add(c),
            remove: (c: string) => classes.delete(c),
          },
          style: {
            setProperty: (k: string, v: string) => cssVars.set(k, v),
          },
          setAttribute: (k: string, v: string) => attrs.set(k, v),
          getAttribute: (k: string) => attrs.get(k) ?? null,
          getBoundingClientRect: () => ({
            left: 0,
            top: 0,
            width: 500,
            height: 120,
          }),
          addEventListener(type: string, fn: (e: Event) => void) {
            listeners[type] = listeners[type] || [];
            listeners[type].push(fn);
          },
          dispatch(type: string, extra: Record<string, unknown> = {}) {
            for (const fn of listeners[type] || []) {
              fn({
                preventDefault: () => undefined,
                ...extra,
              } as unknown as Event);
            }
          },
        };
      };

      const stage = makeInteractive();
      const footer = Object.assign(makeInteractive(), {
        querySelector: () => null,
      });
      const brandMark = makeInteractive();
      const versionText = { textContent: "v__buildVersion__" };
      const versionBtn = makeInteractive();
      const starBtn = makeInteractive();
      const discussionsBtn = makeInteractive();
      const issuesBtn = makeInteractive();

      const elements: Record<string, unknown> = {
        "pref-about-stage": stage,
        "pref-about-footer": footer,
        "pref-about-brand-mark": brandMark,
        "pref-about-version-text": versionText,
        "pref-about-version-btn": versionBtn,
        "pref-about-star-btn": starBtn,
        "pref-about-discussions-btn": discussionsBtn,
        "pref-about-issues-btn": issuesBtn,
      };

      const motion = Object.assign(new EventTarget(), { matches: false });
      const frames = new Map<number, FrameRequestCallback>();
      let frameId = 0;
      let time = 0;
      const finishReflection = () => {
        for (let i = 0; frames.size && i < 45; i++) {
          const pending = [...frames.values()];
          frames.clear();
          time += 16;
          for (const run of pending) run(time);
        }
        assert.equal(frames.size, 0, "settled foil stops requesting frames");
      };
      const fakeWin = {
        document: {
          getElementById: (id: string) => elements[id] ?? null,
        },
        addEventListener: () => undefined,
        matchMedia: () => motion,
        requestAnimationFrame: (run: FrameRequestCallback) => {
          frames.set(++frameId, run);
          return frameId;
        },
        cancelAnimationFrame: (id: number) => frames.delete(id),
      } as unknown as Window;

      registerAboutFooterPrefsScripts(fakeWin);
      // Calling twice must remain idempotent.
      registerAboutFooterPrefsScripts(fakeWin);

      assert.equal(versionText.textContent, `v${pkg.version}`);

      // Brand mark click rotates emblem 90deg
      brandMark.dispatch("click");
      assert.equal(brandMark.cssVars.get("--mark-rot"), "90deg");

      stage.dispatch("pointermove", { clientX: 10, clientY: 0 });
      stage.dispatch("pointermove", { clientX: 450, clientY: 12 });
      assert.equal(frames.size, 1, "coalesces pointer samples");
      finishReflection();
      assert.isTrue(footer.classes.has("is-tilting"));
      assert.equal(footer.cssVars.get("--holo-x"), "90%");
      assert.equal(footer.cssVars.get("--holo-y"), "10%");
      assert.equal(footer.cssVars.get("--holo-phase"), "73.6deg");
      assert.isDefined(footer.cssVars.get("--holo-bg-x"));
      assert.isDefined(footer.cssVars.get("--holo-bg2-x"));
      stage.dispatch("pointerleave");
      finishReflection();
      assert.isFalse(footer.classes.has("is-tilting"));
      assert.equal(footer.cssVars.get("--holo-rx"), "0deg");
      assert.equal(footer.cssVars.get("--holo-ry"), "0deg");

      stage.dispatch("pointermove", { clientX: 200, clientY: 14 });
      motion.matches = true;
      motion.dispatchEvent(new Event("change"));
      stage.dispatch("pointermove", { clientX: 220, clientY: 12 });
      assert.isFalse(footer.classes.has("is-tilting"));
      assert.equal(frames.size, 0);
      assert.equal(footer.cssVars.get("--holo-phase"), "0deg");

      // All 4 GitHub links fire once each
      versionBtn.dispatch("click");
      starBtn.dispatch("click");
      discussionsBtn.dispatch("click");
      issuesBtn.dispatch("click");

      assert.deepEqual(launchedUrls, [
        PAPERMIND_GITHUB_RELEASES_URL,
        PAPERMIND_GITHUB_REPO_URL,
        PAPERMIND_GITHUB_DISCUSSIONS_URL,
        PAPERMIND_GITHUB_ISSUES_URL,
      ]);
    } finally {
      if (prevZotero === undefined) {
        delete globalWithZotero.Zotero;
      } else {
        globalWithZotero.Zotero = prevZotero;
      }
    }
  });
});
