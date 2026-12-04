import pkg from "../../../package.json";
import { bindExternalPrefLink } from "./openExternalPrefLink";

export const PAPERMIND_GITHUB_REPO_URL =
  "https://github.com/xutaoya/paper-mind";
export const PAPERMIND_GITHUB_RELEASES_URL =
  "https://github.com/xutaoya/paper-mind/releases";
export const PAPERMIND_GITHUB_DISCUSSIONS_URL =
  "https://github.com/xutaoya/paper-mind/discussions";
export const PAPERMIND_GITHUB_ISSUES_URL =
  "https://github.com/xutaoya/paper-mind/issues";

const HOLO_CARD_BOUND = Symbol("paperchat.colophonHoloBound");
const MAX_TILT_X_DEG = 7.0;
const MAX_TILT_Y_DEG = 9.5;

export interface HoloTiltMetrics {
  xPct: number;
  yPct: number;
  bgXPct: number;
  bgYPct: number;
  bg2XPct: number;
  bg2YPct: number;
  parallaxXPx: number;
  parallaxYPx: number;
  phaseDeg: number;
  hyp: number;
  rotateXDeg: number;
  rotateYDeg: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.min(1, Math.max(0, value));
}

export function computeHoloTiltMetrics(
  normX: number,
  normY: number,
): HoloTiltMetrics {
  const nx = clamp01(normX);
  const ny = clamp01(normY);
  const dx = nx - 0.5;
  const dy = ny - 0.5;
  const hyp = Math.min(1, Math.hypot(dx * 2, dy * 2));

  return {
    xPct: Number((nx * 100).toFixed(2)),
    yPct: Number((ny * 100).toFixed(2)),
    // Stay strictly inside [0%, 100%] so oversized tilted foil gradients never expose a tile seam.
    bgXPct: Number((50 + dx * 88).toFixed(2)),
    bgYPct: Number((50 + dy * 88).toFixed(2)),
    bg2XPct: Number((50 - dx * 84).toFixed(2)),
    bg2YPct: Number((50 - dy * 84).toFixed(2)),
    parallaxXPx: Number((dx * 22).toFixed(2)),
    parallaxYPx: Number((dy * 16).toFixed(2)),
    phaseDeg: Number((dx * 128 - dy * 56).toFixed(2)),
    hyp: Number(hyp.toFixed(3)),
    rotateXDeg: Number((-dy * 2 * MAX_TILT_X_DEG).toFixed(2)),
    rotateYDeg: Number((dx * 2 * MAX_TILT_Y_DEG).toFixed(2)),
  };
}

export function formatPaperMindVersionLabel(rawVersion?: string): string {
  const trimmed = (rawVersion || "").trim();
  if (!trimmed || trimmed.includes("__buildVersion__")) {
    return `v${pkg.version}`;
  }
  return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
}

function bindFoilReflection(
  win: Window,
  stage: HTMLElement,
  card: HTMLElement,
  reducedMotion: MediaQueryList | null,
): void {
  let x = 0.5;
  let y = 0.5;
  let targetX = 0.5;
  let targetY = 0.5;
  let pointer: PointerEvent | null = null;
  let frame: number | null = null;
  let previousTime: number | null = null;

  const paint = (): void => {
    const metrics = computeHoloTiltMetrics(x, y);
    card.style.setProperty("--holo-x", `${metrics.xPct}%`);
    card.style.setProperty("--holo-y", `${metrics.yPct}%`);
    card.style.setProperty("--holo-bg-x", `${metrics.bgXPct}%`);
    card.style.setProperty("--holo-bg-y", `${metrics.bgYPct}%`);
    card.style.setProperty("--holo-bg2-x", `${metrics.bg2XPct}%`);
    card.style.setProperty("--holo-bg2-y", `${metrics.bg2YPct}%`);
    card.style.setProperty("--holo-px", `${metrics.parallaxXPx}px`);
    card.style.setProperty("--holo-py", `${metrics.parallaxYPx}px`);
    card.style.setProperty("--holo-phase", `${metrics.phaseDeg}deg`);
    card.style.setProperty("--holo-hyp", String(metrics.hyp));
    card.style.setProperty("--holo-rx", `${metrics.rotateXDeg}deg`);
    card.style.setProperty("--holo-ry", `${metrics.rotateYDeg}deg`);
  };

  const advance = (time: number): void => {
    frame = null;
    if (pointer) {
      // Measure on the non-tilted stage so 3D rotation never jitters the hit box.
      const rect = stage.getBoundingClientRect();
      if (rect.width && rect.height) {
        targetX = clamp01((pointer.clientX - rect.left) / rect.width);
        targetY = clamp01((pointer.clientY - rect.top) / rect.height);
      }
      pointer = null;
    }
    const dt = previousTime === null ? 16 : Math.min(64, time - previousTime);
    const blend = 1 - Math.exp(-dt / 46);
    x += (targetX - x) * blend;
    y += (targetY - y) * blend;
    if (Math.max(Math.abs(x - targetX), Math.abs(y - targetY)) < 0.0008) {
      x = targetX;
      y = targetY;
      previousTime = null;
    } else {
      previousTime = time;
      frame = win.requestAnimationFrame(advance);
    }
    paint();
  };

  const schedule = (): void => {
    if (frame === null) {
      frame = win.requestAnimationFrame(advance);
    }
  };

  const aim = (event: PointerEvent): void => {
    if (reducedMotion?.matches || event.pointerType === "touch") return;
    pointer = event;
    card.classList.add("is-tilting");
    schedule();
  };

  const settle = (): void => {
    pointer = null;
    targetX = 0.5;
    targetY = 0.5;
    card.classList.remove("is-tilting");
    if (frame !== null || x !== targetX || y !== targetY) schedule();
  };

  const reset = (): void => {
    if (frame !== null) win.cancelAnimationFrame(frame);
    frame = null;
    previousTime = null;
    pointer = null;
    x = y = targetX = targetY = 0.5;
    card.classList.remove("is-tilting");
    paint();
  };

  stage.addEventListener("pointerenter", aim);
  stage.addEventListener("pointermove", aim);
  stage.addEventListener("pointerleave", settle);
  stage.addEventListener("pointercancel", settle);
  reducedMotion?.addEventListener?.("change", reset);
  win.addEventListener?.(
    "unload",
    () => {
      if (frame !== null) win.cancelAnimationFrame(frame);
      reducedMotion?.removeEventListener?.("change", reset);
    },
    { once: true },
  );
}

function bindHolographicColophonCard(win: Window, doc: Document): void {
  const card = doc.getElementById("pref-about-footer");
  if (!card) return;

  const guarded = card as unknown as Record<symbol, boolean>;
  if (guarded[HOLO_CARD_BOUND]) return;
  guarded[HOLO_CARD_BOUND] = true;

  const stage = doc.getElementById("pref-about-stage") ?? card;
  const brandMark = doc.getElementById("pref-about-brand-mark");
  const glare = card.querySelector?.<HTMLElement>(".paperchat-colophon-glare");
  const reducedMotion =
    win.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null;
  let markRotationDeg = 0;
  let sweep: Animation | undefined;

  const catchLight = (): void => {
    sweep?.cancel();
    if (reducedMotion?.matches || typeof glare?.animate !== "function") return;
    sweep = glare.animate(
      [
        { backgroundPosition: "0 0, 98% 50%", opacity: 0.35 },
        { opacity: 1, offset: 0.45 },
        { backgroundPosition: "0 0, 2% 50%", opacity: 0.35 },
      ],
      { duration: 520, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  };

  brandMark?.addEventListener("click", (event) => {
    event.preventDefault();
    markRotationDeg += 90;
    brandMark.style?.setProperty("--mark-rot", `${markRotationDeg}deg`);
    catchLight();
  });

  bindFoilReflection(win, stage, card, reducedMotion);
}

export function registerAboutFooterPrefsScripts(win: Window): void {
  const doc = win.document;
  const versionText = doc.getElementById("pref-about-version-text");
  if (versionText) {
    versionText.textContent = formatPaperMindVersionLabel(
      versionText.textContent || undefined,
    );
  }

  bindExternalPrefLink(
    doc,
    "pref-about-version-btn",
    PAPERMIND_GITHUB_RELEASES_URL,
  );
  bindExternalPrefLink(doc, "pref-about-star-btn", PAPERMIND_GITHUB_REPO_URL);
  bindExternalPrefLink(
    doc,
    "pref-about-discussions-btn",
    PAPERMIND_GITHUB_DISCUSSIONS_URL,
  );
  bindExternalPrefLink(
    doc,
    "pref-about-issues-btn",
    PAPERMIND_GITHUB_ISSUES_URL,
  );

  bindHolographicColophonCard(win, doc);
}
