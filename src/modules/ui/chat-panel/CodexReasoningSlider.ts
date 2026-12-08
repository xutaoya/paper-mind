import { getString } from "../../../utils/locale";
import { formatCodexReasoningEffortLabel } from "../../codex";
import { createElement } from "./ChatPanelBuilder";
import type { ThemeColors } from "./types";

const SVG_NS = "http://www.w3.org/2000/svg";
const styledDocuments = new WeakSet<Document>();
const effortOrder = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
];

export interface CodexUltraSliderOptions {
  supported: string[];
  selected: string;
  modelName?: string;
  tierName?: string | null;
  onChange: (value: string) => void;
  onModelTriggerClick?: (event: MouseEvent) => void;
  onRefreshClick?: (event: MouseEvent) => void;
  onSettingsClick?: (event: MouseEvent) => void;
}

const SLIDER_RANGE_MAX = 400;
const PARTICLE_COUNT = 14;
const BURST_PARTICLE_COUNT = 16;

function seed(index: number, salt: number): number {
  const value = 43758.5453 * Math.sin((index + 1) * 12.9898 + 78.233 * salt);
  return value - Math.floor(value);
}

function createSvgIcon(
  doc: Document,
  viewBox: string,
  paths: string[],
  className?: string,
): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg") as SVGSVGElement;
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("aria-hidden", "true");
  if (className) {
    svg.setAttribute("class", className);
  }
  for (const d of paths) {
    const path = doc.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

function ensureStyles(doc: Document): void {
  if (styledDocuments.has(doc)) return;
  const style = createElement(doc, "style");
  style.textContent = `
.paperchat-codex-ultra {
  --ultra-blue: #0285ff;
  --ultra-blue-text: #006bd6;
  --ultra-purple: #924ff7;
  --ultra-purple-text: #924ff7;
  --ultra-ease: cubic-bezier(0.2, 0, 0, 1);
  --ultra-surface: transparent;
  --ultra-text-muted: #686d7b;
  --ultra-icon: #898e98;
  --ultra-icon-hover-bg: rgba(15, 23, 42, 0.06);
  --ultra-track-bg: #e9e8e8;
  --ultra-fill-bg: #3b82f6;
  --ultra-knob-bg: #ffffff;
  --ultra-knob-border: rgba(15, 23, 42, 0.14);
  --ultra-knob-shadow: 0 2px 6px rgba(15, 23, 42, 0.18), 0 0.5px 1.5px rgba(15, 23, 42, 0.12);
  --ultra-tick-bg: rgba(105, 110, 119, 0.42);
  --ultra-tick-selected: rgba(255, 255, 255, 0.42);
  --ultra-chevron: #92969e;
  --ultra-badge-bg: rgba(15, 23, 42, 0.06);
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  padding: 11px 12px 12px;
  box-sizing: border-box;
  background: var(--ultra-surface);
  color: var(--ultra-text-muted);
  text-align: center;
  user-select: none;
  -moz-user-select: none;
}

[data-theme="dark"] .paperchat-codex-ultra {
  --ultra-blue-text: #60a5fa;
  --ultra-purple-text: #c084fc;
  --ultra-surface: transparent;
  --ultra-text-muted: #a1a7b5;
  --ultra-icon: #8b92a1;
  --ultra-icon-hover-bg: rgba(255, 255, 255, 0.08);
  --ultra-track-bg: #323640;
  --ultra-fill-bg: #3b82f6;
  --ultra-knob-bg: #f8fafc;
  --ultra-knob-border: rgba(255, 255, 255, 0.45);
  --ultra-knob-shadow: 0 2px 6px rgba(0, 0, 0, 0.42);
  --ultra-tick-bg: rgba(190, 198, 214, 0.36);
  --ultra-tick-selected: rgba(255, 255, 255, 0.56);
  --ultra-chevron: #8b92a1;
  --ultra-badge-bg: rgba(255, 255, 255, 0.08);
}

.paperchat-codex-ultra * {
  box-sizing: border-box;
}

.paperchat-codex-ultra-head {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 20px;
}

.paperchat-codex-ultra-icon-btn {
  position: absolute;
  top: -1px;
  width: 22px;
  height: 22px;
  padding: 3px;
  margin: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--ultra-icon);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition:
    background-color 140ms ease,
    color 140ms ease,
    transform 140ms ease;
}

.paperchat-codex-ultra-icon-btn:hover {
  background: var(--ultra-icon-hover-bg);
  color: var(--ultra-purple-text);
}

.paperchat-codex-ultra-icon-btn:active {
  transform: scale(0.92);
}

.paperchat-codex-ultra-icon-btn svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.paperchat-codex-ultra-icon-btn--left {
  left: -2px;
}

.paperchat-codex-ultra-icon-btn--right {
  right: -2px;
}

.paperchat-codex-ultra-icon-btn.is-spinning svg {
  animation: paperchat-codex-ultra-spin 0.8s linear infinite;
}

@keyframes paperchat-codex-ultra-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

.paperchat-codex-ultra-output {
  display: block;
  max-width: calc(100% - 56px);
  font-size: 14px;
  font-weight: 560;
  line-height: 18px;
  letter-spacing: -0.01em;
  color: var(--ultra-blue-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: color 180ms ease;
}

.paperchat-codex-ultra.is-maximum .paperchat-codex-ultra-output {
  color: var(--ultra-purple-text);
}

.paperchat-codex-ultra-model-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  max-width: 100%;
  margin-top: 2px;
  padding: 2px 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--ultra-text-muted);
  font-family: inherit;
  font-size: 12px;
  font-weight: 450;
  line-height: 16px;
  cursor: pointer;
  transition:
    background-color 140ms ease,
    color 140ms ease;
}

.paperchat-codex-ultra-model-btn:hover {
  background: var(--ultra-icon-hover-bg);
}

.paperchat-codex-ultra-model-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.paperchat-codex-ultra-model-chevron {
  width: 10px;
  height: 10px;
  flex-shrink: 0;
  fill: none;
  stroke: var(--ultra-chevron);
  stroke-width: 1.4;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: transform 140ms ease;
}

.paperchat-codex-ultra-model-btn:hover .paperchat-codex-ultra-model-chevron {
  transform: translateX(1.5px);
}

.paperchat-codex-ultra-control {
  --p: 0%;
  --correction: 13px;
  position: relative;
  width: 100%;
  height: 28px;
  margin-top: 10px;
  cursor: pointer;
  touch-action: none;
}

.paperchat-codex-ultra-control.is-held,
.paperchat-codex-ultra-control.is-held * {
  cursor: grabbing;
}

.paperchat-codex-ultra-track {
  position: absolute;
  inset: 2px 0;
  border-radius: 12px;
  background: var(--ultra-track-bg);
  overflow: hidden;
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.06);
}

.paperchat-codex-ultra-fill {
  position: absolute;
  inset: 0;
  background: var(--ultra-fill-bg);
  clip-path: inset(0 calc(100% - var(--p) - var(--correction)) 0 0);
}

.paperchat-codex-ultra-maxfill {
  position: absolute;
  inset: -1px;
  z-index: 2;
  pointer-events: none;
  overflow: hidden;
}

.paperchat-codex-ultra-maxfill[hidden] {
  display: none !important;
}

.paperchat-codex-ultra-maxmask {
  position: absolute;
  inset: 0;
  isolation: isolate;
  background: linear-gradient(
    90deg,
    #4854d8 0%,
    #7f58f4 28%,
    #924ff7 56%,
    #b66cf4 82%,
    #5f48e8 100%
  );
  -webkit-mask-image: linear-gradient(
    90deg,
    #000 0%,
    #000 42%,
    transparent 58%,
    transparent 100%
  );
  mask-image: linear-gradient(
    90deg,
    #000 0%,
    #000 42%,
    transparent 58%,
    transparent 100%
  );
  -webkit-mask-size: 260% 100%;
  mask-size: 260% 100%;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  -webkit-mask-position: 0% 0;
  mask-position: 0% 0;
}

.paperchat-codex-ultra-maxfill[data-reveal="true"] .paperchat-codex-ultra-maxmask {
  animation: paperchat-codex-ultra-reveal 1.15s var(--ultra-ease) both;
}

@keyframes paperchat-codex-ultra-reveal {
  from {
    -webkit-mask-position: 100% 0;
    mask-position: 100% 0;
  }
  to {
    -webkit-mask-position: 0% 0;
    mask-position: 0% 0;
  }
}

/* Pure CSS recreation of the 12-blob cosmic violet shader field (Zotero-safe, zero WebGL/canvas) */
.paperchat-codex-ultra-nebula-a,
.paperchat-codex-ultra-nebula-b {
  position: absolute;
  inset: -36% -24%;
  pointer-events: none;
}

.paperchat-codex-ultra-nebula-a {
  background:
    radial-gradient(ellipse 38% 85% at 18% 42%, #9763f1 0%, transparent 72%),
    radial-gradient(ellipse 34% 80% at 44% 64%, #e1b0ff 0%, transparent 68%),
    radial-gradient(ellipse 40% 90% at 68% 36%, #9700fe 0%, transparent 72%),
    radial-gradient(ellipse 36% 85% at 88% 58%, #c775e9 0%, transparent 70%),
    radial-gradient(ellipse 50% 90% at 30% 25%, #250e7a 0%, transparent 78%);
  mix-blend-mode: screen;
  opacity: 0.82;
  animation: paperchat-codex-ultra-nebula-drift-a 6.5s ease-in-out infinite alternate;
}

.paperchat-codex-ultra-nebula-b {
  background:
    radial-gradient(ellipse 34% 75% at 24% 62%, #d4b5f3 0%, transparent 68%),
    radial-gradient(ellipse 42% 85% at 54% 34%, #6636d1 0%, transparent 72%),
    radial-gradient(ellipse 36% 80% at 78% 66%, #b993ff 0%, transparent 68%),
    radial-gradient(ellipse 46% 90% at 12% 38%, #490067 0%, transparent 76%),
    radial-gradient(ellipse 38% 85% at 92% 36%, #a846e8 0%, transparent 70%);
  mix-blend-mode: overlay;
  opacity: 0.9;
  animation: paperchat-codex-ultra-nebula-drift-b 5.2s ease-in-out infinite alternate;
}

@keyframes paperchat-codex-ultra-nebula-drift-a {
  0% {
    transform: translate3d(-8%, -4%, 0) scale(1);
  }
  50% {
    transform: translate3d(5%, 5%, 0) scale(1.06);
  }
  100% {
    transform: translate3d(9%, -3%, 0) scale(1.02);
  }
}

@keyframes paperchat-codex-ultra-nebula-drift-b {
  0% {
    transform: translate3d(7%, 4%, 0) scale(1.04);
  }
  50% {
    transform: translate3d(-6%, -5%, 0) scale(0.98);
  }
  100% {
    transform: translate3d(-9%, 3%, 0) scale(1.05);
  }
}

.paperchat-codex-ultra-particles {
  position: absolute;
  inset-inline: 0;
  top: 50%;
  height: 24px;
  z-index: 3;
  overflow: hidden;
  pointer-events: none;
  transform: translateY(-50%);
}

.paperchat-codex-ultra-particle {
  position: absolute;
  top: 0;
  width: 3px;
  height: 3px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.78);
  box-shadow: 0 0 5px rgba(255, 255, 255, 0.44);
  transition-property: translate;
  transition-timing-function: cubic-bezier(0.45, 0, 0.55, 1);
  will-change: translate, opacity;
}

.paperchat-codex-ultra-ticks {
  position: absolute;
  inset: 0 13px;
  z-index: 3;
  pointer-events: none;
}

.paperchat-codex-ultra-tick {
  position: absolute;
  top: 50%;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--ultra-tick-bg);
  pointer-events: auto;
  cursor: pointer;
  transform: translate(-50%, -50%);
  transition:
    background-color 220ms ease,
    opacity 220ms ease,
    filter 120ms ease,
    transform 120ms var(--ultra-ease);
}

.paperchat-codex-ultra-tick::before {
  content: "";
  position: absolute;
  inset: -6px;
}

.paperchat-codex-ultra-tick.is-selected {
  background: var(--ultra-tick-selected);
}

.paperchat-codex-ultra-control:not(.is-held) .paperchat-codex-ultra-tick:hover {
  transform: translate(-50%, -50%) scale(2);
  filter: brightness(0.85);
}

.paperchat-codex-ultra-control.is-maximum .paperchat-codex-ultra-tick {
  opacity: 0;
  pointer-events: none;
  transform: translate(-50%, -50%) scale(0.75);
  transition:
    opacity 360ms ease 80ms,
    transform 360ms ease;
}

.paperchat-codex-ultra-handle {
  position: absolute;
  top: 0;
  left: calc(var(--p) + var(--correction));
  width: 28px;
  height: 28px;
  transform: translateX(-50%);
  pointer-events: none;
  z-index: 4;
}

.paperchat-codex-ultra-knob {
  position: absolute;
  top: 0;
  left: 0;
  width: 28px;
  height: 28px;
  display: block;
  border-radius: 50%;
  background: var(--ultra-knob-bg);
  border: 1px solid var(--ultra-knob-border);
  box-shadow: var(--ultra-knob-shadow);
  pointer-events: auto;
  cursor: pointer;
}

.paperchat-codex-ultra-control.is-maximum .paperchat-codex-ultra-knob {
  box-shadow:
    0 0 10px rgba(146, 79, 247, 0.45),
    var(--ultra-knob-shadow);
}

.paperchat-codex-ultra-burst {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 76px;
  height: 76px;
  z-index: 2;
  pointer-events: none;
  transform: translate(-50%, -50%);
}

.paperchat-codex-ultra-burst > span {
  --particle-color: var(--ultra-purple);
  --particle-end: -50%, calc(-50% - 36px);
  position: absolute;
  top: 50%;
  left: 50%;
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--particle-color);
  transform: translate(-50%, -50%) scale(0.2);
  animation: paperchat-codex-ultra-burst 0.62s cubic-bezier(0.25, 1, 0.5, 1) both;
}

.paperchat-codex-ultra-burst > span:nth-child(4n + 3) {
  --particle-color: #7759f8;
}

.paperchat-codex-ultra-burst > span:nth-child(4n + 1):not(:first-child) {
  --particle-color: #5d64fa;
}

.paperchat-codex-ultra-burst > span:nth-child(1) { --particle-end: calc(-50% - 3px), calc(-50% - 34px); }
.paperchat-codex-ultra-burst > span:nth-child(2) { --particle-end: calc(-50% + 15px), calc(-50% - 29px); animation-delay: 8ms; }
.paperchat-codex-ultra-burst > span:nth-child(3) { --particle-end: calc(-50% + 30px), calc(-50% - 19px); }
.paperchat-codex-ultra-burst > span:nth-child(4) { --particle-end: calc(-50% + 34px), calc(-50% - 2px); animation-delay: 12ms; }
.paperchat-codex-ultra-burst > span:nth-child(5) { --particle-end: calc(-50% + 26px), calc(-50% + 20px); }
.paperchat-codex-ultra-burst > span:nth-child(6) { --particle-end: calc(-50% + 12px), calc(-50% + 31px); animation-delay: 10ms; }
.paperchat-codex-ultra-burst > span:nth-child(7) { --particle-end: calc(-50% - 6px), calc(-50% + 34px); }
.paperchat-codex-ultra-burst > span:nth-child(8) { --particle-end: calc(-50% - 22px), calc(-50% + 26px); animation-delay: 14ms; }
.paperchat-codex-ultra-burst > span:nth-child(9) { --particle-end: calc(-50% - 32px), calc(-50% + 9px); }
.paperchat-codex-ultra-burst > span:nth-child(10) { --particle-end: calc(-50% - 32px), calc(-50% - 10px); animation-delay: 8ms; }
.paperchat-codex-ultra-burst > span:nth-child(11) { --particle-end: calc(-50% - 21px), calc(-50% - 26px); }
.paperchat-codex-ultra-burst > span:nth-child(12) { --particle-end: calc(-50% + 7px), calc(-50% - 24px); animation-delay: 6ms; }
.paperchat-codex-ultra-burst > span:nth-child(13) { --particle-end: calc(-50% + 24px), calc(-50% - 9px); }
.paperchat-codex-ultra-burst > span:nth-child(14) { --particle-end: calc(-50% + 20px), calc(-50% + 10px); animation-delay: 10ms; }
.paperchat-codex-ultra-burst > span:nth-child(15) { --particle-end: calc(-50% - 9px), calc(-50% + 21px); }
.paperchat-codex-ultra-burst > span:nth-child(16) { --particle-end: calc(-50% - 25px), calc(-50% - 5px); animation-delay: 12ms; }

@keyframes paperchat-codex-ultra-burst {
  0% {
    opacity: 0;
    transform: translate(-50%, -50%) scale(0.25);
  }
  22% {
    opacity: 1;
    transform: translate(-50%, -50%) scale(1.28);
  }
  100% {
    opacity: 0;
    transform: translate(var(--particle-end)) scale(0.55);
  }
}

.paperchat-codex-ultra-input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  pointer-events: none;
  cursor: pointer;
  touch-action: none;
}

@media (prefers-reduced-motion: reduce) {
  .paperchat-codex-ultra-tick,
  .paperchat-codex-ultra-output,
  .paperchat-codex-ultra-particle {
    transition: none !important;
  }
  .paperchat-codex-ultra-maxmask,
  .paperchat-codex-ultra-nebula-a,
  .paperchat-codex-ultra-nebula-b,
  .paperchat-codex-ultra-burst > span,
  .paperchat-codex-ultra-icon-btn.is-spinning svg {
    animation: none !important;
  }
}

@media (forced-colors: active) {
  .paperchat-codex-ultra-track,
  .paperchat-codex-ultra-handle {
    display: none;
  }
  .paperchat-codex-ultra-input {
    opacity: 1;
    pointer-events: auto;
  }
}
`;
  (doc.head || doc.documentElement).appendChild(style);
  styledDocuments.add(doc);
}

export function sortCodexReasoningEfforts(supported: string[]): string[] {
  const rank = (value: string): number => {
    const index = effortOrder.indexOf(value.trim().toLowerCase());
    return index < 0 ? effortOrder.length : index;
  };
  return [
    "",
    ...Array.from(new Set(supported.map((v) => v.trim()).filter(Boolean))).sort(
      (a, b) => rank(a) - rank(b),
    ),
  ];
}

export function createCodexReasoningSlider(
  doc: Document,
  _theme: ThemeColors,
  options: CodexUltraSliderOptions,
): HTMLElement {
  ensureStyles(doc);
  const win =
    doc.defaultView || (typeof window !== "undefined" ? window : null);
  const motion = win?.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null;

  const values = sortCodexReasoningEfforts(options.supported);
  const lastIndex = Math.max(0, values.length - 1);
  const heading = getString("chat-codex-reasoning-effort");
  const defaultLabel = getString("chat-codex-reasoning-effort-default");

  const panel = createElement(
    doc,
    "div",
    {},
    { class: "paperchat-codex-ultra" },
  );

  // Top header row: [Settings] [Effort Readout] [Refresh]
  const head = createElement(
    doc,
    "div",
    {},
    { class: "paperchat-codex-ultra-head" },
  );

  if (options.onSettingsClick) {
    const settingsBtn = createElement(
      doc,
      "button",
      {},
      {
        type: "button",
        class:
          "paperchat-codex-ultra-icon-btn paperchat-codex-ultra-icon-btn--left",
        title: getString("chat-antigravity-open-settings-btn"),
        "aria-label": getString("chat-antigravity-open-settings-btn"),
      },
    ) as HTMLButtonElement;
    settingsBtn.appendChild(
      createSvgIcon(doc, "0 0 24 24", [
        "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
        "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1Z",
      ]),
    );
    settingsBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      options.onSettingsClick?.(event);
    });
    head.appendChild(settingsBtn);
  }

  const output = createElement(
    doc,
    "output",
    {},
    {
      class: "paperchat-codex-ultra-output",
      "aria-live": "polite",
    },
  );
  head.appendChild(output);

  if (options.onRefreshClick) {
    const refreshBtn = createElement(
      doc,
      "button",
      {},
      {
        type: "button",
        class:
          "paperchat-codex-ultra-icon-btn paperchat-codex-ultra-icon-btn--right",
        title: getString("chat-codex-refresh-models"),
        "aria-label": getString("chat-codex-refresh-models"),
      },
    ) as HTMLButtonElement;
    refreshBtn.appendChild(
      createSvgIcon(doc, "0 0 24 24", ["M3 4v5h5", "M3.5 8a9 9 0 1 1-.3 7"]),
    );
    refreshBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      refreshBtn.classList.add("is-spinning");
      options.onRefreshClick?.(event);
    });
    head.appendChild(refreshBtn);
  }

  panel.appendChild(head);

  // Model trigger row: "GPT-6.2-Sol ›"
  if (options.modelName) {
    const modelBtn = createElement(
      doc,
      "button",
      {},
      {
        type: "button",
        class: "paperchat-codex-ultra-model-btn",
        title: options.tierName
          ? `${options.modelName} · ${options.tierName}`
          : options.modelName,
      },
    ) as HTMLButtonElement;
    const modelNameSpan = createElement(
      doc,
      "span",
      {},
      { class: "paperchat-codex-ultra-model-name" },
    );
    modelNameSpan.textContent = options.modelName;
    modelBtn.appendChild(modelNameSpan);
    if (options.onModelTriggerClick) {
      modelBtn.appendChild(
        createSvgIcon(
          doc,
          "0 0 12 12",
          ["m4.5 2.5 3.5 3.5-3.5 3.5"],
          "paperchat-codex-ultra-model-chevron",
        ),
      );
      modelBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        options.onModelTriggerClick?.(event);
      });
    }
    panel.appendChild(modelBtn);
  }

  // Tactile slider control
  const control = createElement(
    doc,
    "div",
    {},
    { class: "paperchat-codex-ultra-control" },
  );
  const track = createElement(
    doc,
    "div",
    {},
    { class: "paperchat-codex-ultra-track" },
  );
  const fill = createElement(
    doc,
    "div",
    {},
    { class: "paperchat-codex-ultra-fill" },
  );

  // Max-tier cosmic violet field (pure CSS nebula + starlight particles)
  const maxFill = createElement(
    doc,
    "span",
    {},
    { class: "paperchat-codex-ultra-maxfill", hidden: "true" },
  );
  const maxMask = createElement(
    doc,
    "span",
    {},
    { class: "paperchat-codex-ultra-maxmask" },
  );
  const nebulaA = createElement(
    doc,
    "span",
    {},
    { class: "paperchat-codex-ultra-nebula-a" },
  );
  const nebulaB = createElement(
    doc,
    "span",
    {},
    { class: "paperchat-codex-ultra-nebula-b" },
  );
  maxMask.append(nebulaA, nebulaB);
  maxFill.appendChild(maxMask);

  const particlesHost = createElement(
    doc,
    "span",
    {},
    { class: "paperchat-codex-ultra-particles", "aria-hidden": "true" },
  );

  fill.append(maxFill, particlesHost);

  const ticksHost = createElement(
    doc,
    "div",
    {},
    { class: "paperchat-codex-ultra-ticks", "aria-hidden": "true" },
  );
  const tickEls = values.map((_, index) => {
    const tick = createElement(
      doc,
      "span",
      {},
      { class: "paperchat-codex-ultra-tick" },
    );
    const pct = lastIndex > 0 ? (index / lastIndex) * 100 : 0;
    tick.style.left = `${pct}%`;
    ticksHost.appendChild(tick);
    return tick;
  });

  track.append(fill, ticksHost);

  const handle = createElement(
    doc,
    "div",
    {},
    { class: "paperchat-codex-ultra-handle" },
  );
  const knob = createElement(
    doc,
    "span",
    {},
    { class: "paperchat-codex-ultra-knob" },
  );
  handle.appendChild(knob);

  const initialIndex = Math.max(0, values.indexOf(options.selected));
  const initialRangeValue =
    lastIndex > 0
      ? Math.round((initialIndex / lastIndex) * SLIDER_RANGE_MAX)
      : 0;
  const input = createElement(
    doc,
    "input",
    {},
    {
      class: "paperchat-codex-ultra-input",
      type: "range",
      min: "0",
      max: String(SLIDER_RANGE_MAX),
      step: "1",
      value: String(initialRangeValue),
      "aria-label": heading,
    },
  ) as HTMLInputElement;

  control.append(track, handle, input);
  panel.appendChild(control);

  // State
  let level = -1;
  let dragging = false;
  let pointerOffset = 0;
  const particleTimers: Array<ReturnType<typeof setTimeout>> = [];

  // Knob spring physics (exact OpenMotion constants: grow k=420/d=38, settle k=220/d=26)
  let knobScale = 1;
  let knobVelocity = 0;
  let knobTarget = 1;
  let springFrame = 0;
  let springLast = 0;

  const isReducedMotion = (): boolean => Boolean(motion?.matches);

  const clearParticleTimers = (): void => {
    for (const timer of particleTimers) {
      clearTimeout(timer);
    }
    particleTimers.length = 0;
  };

  const stopSpring = (): void => {
    if (springFrame && win?.cancelAnimationFrame) {
      win.cancelAnimationFrame(springFrame);
    }
    springFrame = 0;
    springLast = 0;
  };

  const springKnob = (grow: boolean): void => {
    knobTarget = grow ? 32 / 28 : 1;
    if (isReducedMotion() || !win?.requestAnimationFrame) {
      stopSpring();
      knobScale = knobTarget;
      knobVelocity = 0;
      knob.style.transform = `scale(${knobScale})`;
      return;
    }
    if (springFrame) return;
    // Anchor dt strictly to rAF timestamps (avoid Date.now() vs window rAF epoch mismatch in Zotero sandboxes).
    springLast = 0;
    const step = (now: number): void => {
      if (!panel.isConnected) {
        springFrame = 0;
        springLast = 0;
        return;
      }
      const elapsedSec =
        springLast > 0 && Number.isFinite(now)
          ? (now - springLast) / 1000
          : 1 / 60;
      const dt = Math.min(Math.max(elapsedSec, 0), 0.05) / 8;
      springLast = Number.isFinite(now) ? now : 0;
      const stiffness = knobTarget > 1 ? 420 : 220;
      const damping = knobTarget > 1 ? 38 : 26;
      for (let i = 0; i < 8; i++) {
        knobVelocity +=
          (stiffness * (knobTarget - knobScale) - damping * knobVelocity) * dt;
        knobScale += knobVelocity * dt;
      }
      if (!Number.isFinite(knobScale) || !Number.isFinite(knobVelocity)) {
        knobScale = knobTarget;
        knobVelocity = 0;
      }
      knobScale = Math.min(1.35, Math.max(0.75, knobScale));
      const done =
        Math.abs(knobScale - knobTarget) < 0.0001 &&
        Math.abs(knobVelocity) < 0.001;
      if (done) {
        knobScale = knobTarget;
        knobVelocity = 0;
        springLast = 0;
      }
      knob.style.transform = `scale(${knobScale.toFixed(4)})`;
      springFrame = done ? 0 : win.requestAnimationFrame(step);
    };
    springFrame = win.requestAnimationFrame(step);
  };

  const isMaxLevel = (idx: number): boolean =>
    lastIndex > 0 && idx === lastIndex;

  const syncParticles = (): void => {
    clearParticleTimers();
    particlesHost.textContent = "";
    const maxActive = isMaxLevel(level);
    maxFill.hidden = !maxActive;
    if (!maxActive || doc.hidden || isReducedMotion()) {
      return;
    }

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const dot = createElement(
        doc,
        "span",
        {},
        { class: "paperchat-codex-ultra-particle" },
      );
      dot.style.opacity = String((0.42 + 0.58 * seed(i, 11)).toFixed(2));
      dot.style.transform = `translate(-50%, -50%) scale(${(0.5 + 0.45 * seed(i, 12)).toFixed(2)})`;
      dot.style.left = `${Math.round(4 + 92 * seed(i, 14))}%`;
      particlesHost.appendChild(dot);

      const move = (random: () => number): number => {
        const x = Math.round((random() - 0.5) * 8);
        const y = Math.round(12 + (random() - 0.5) * 14);
        const duration = 1.6 * (0.8 + 1.2 * random());
        dot.style.transitionDuration = `${duration.toFixed(2)}s`;
        dot.style.translate = `${x}px ${y}px`;
        return duration;
      };

      let salt = 1;
      move(() => seed(i, salt++));
      const scheduleNext = (): void => {
        if (!panel.isConnected || !isMaxLevel(level) || isReducedMotion()) {
          return;
        }
        const durationSec = move(Math.random);
        particleTimers[i] = setTimeout(scheduleNext, durationSec * 1000);
      };
      particleTimers[i] = setTimeout(scheduleNext, 20);
    }
  };

  const triggerBurst = (): void => {
    if (isReducedMotion()) return;
    const burst = createElement(
      doc,
      "span",
      {},
      { class: "paperchat-codex-ultra-burst", "aria-hidden": "true" },
    );
    for (let i = 0; i < BURST_PARTICLE_COUNT; i++) {
      burst.appendChild(createElement(doc, "span"));
    }
    handle.appendChild(burst);
    setTimeout(() => {
      if (burst.parentNode) {
        burst.parentNode.removeChild(burst);
      }
    }, 700);
  };

  const labelForLevel = (idx: number): string => {
    const val = values[idx] || "";
    return val ? formatCodexReasoningEffortLabel(val) : defaultLabel;
  };

  const setPosition = (rawValue: number, allowBurst = true): void => {
    const p = Math.min(1, Math.max(0, rawValue / SLIDER_RANGE_MAX));
    input.value = String(Math.round(p * SLIDER_RANGE_MAX));
    control.style.setProperty("--p", `${(p * 100).toFixed(3)}%`);
    control.style.setProperty("--correction", `${(13 - p * 26).toFixed(2)}px`);

    const nextLevel = lastIndex > 0 ? Math.round(p * lastIndex) : 0;
    const changed = level !== nextLevel;
    level = nextLevel;

    const maxActive = isMaxLevel(level);
    panel.classList.toggle("is-maximum", maxActive);
    control.classList.toggle("is-maximum", maxActive);
    tickEls.forEach((tick, i) =>
      tick.classList.toggle("is-selected", i <= level),
    );

    const label = labelForLevel(level);
    output.textContent = label;
    input.setAttribute("aria-valuetext", label);

    if (changed) {
      maxFill.dataset.reveal = String(
        allowBurst && maxActive && !isReducedMotion(),
      );
      syncParticles();
      if (allowBurst && maxActive) {
        triggerBurst();
      }
    }
  };

  const commitLevel = (): void => {
    const snapped = lastIndex > 0 ? (level / lastIndex) * SLIDER_RANGE_MAX : 0;
    setPosition(snapped, true);
    options.onChange(values[level] || "");
  };

  const updateFromPointer = (event: PointerEvent): void => {
    const rect = control.getBoundingClientRect();
    if (!rect.width) return;
    const scaleRatio = rect.height > 0 ? rect.height / 28 : 1;
    const inset = 13 * scaleRatio;
    const span = Math.max(1, rect.width - 26 * scaleRatio);
    const ratio = (event.clientX - pointerOffset - rect.left - inset) / span;
    setPosition(ratio * SLIDER_RANGE_MAX, true);
  };

  knob.addEventListener("pointerenter", (event) => {
    if (event.pointerType !== "touch") {
      springKnob(true);
    }
  });
  knob.addEventListener("pointerleave", () => {
    if (!dragging) {
      springKnob(false);
    }
  });

  control.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    input.focus?.();
    dragging = true;
    control.classList.add("is-held");
    springKnob(true);
    const knobBox = knob.getBoundingClientRect();
    pointerOffset =
      event.target === knob
        ? event.clientX - (knobBox.left + knobBox.width / 2)
        : 0;
    try {
      control.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore capture errors in synthetic test environments.
    }
    updateFromPointer(event);
  });

  control.addEventListener("pointermove", (event) => {
    if (dragging) {
      updateFromPointer(event);
    }
  });

  const finishDrag = (event: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    control.classList.remove("is-held");
    commitLevel();
    const hoveringKnob =
      event.pointerType !== "touch" &&
      doc.elementFromPoint?.(event.clientX, event.clientY) === knob;
    springKnob(hoveringKnob);
  };

  control.addEventListener("lostpointercapture", finishDrag);
  control.addEventListener("pointerup", (event) => {
    if (dragging && !control.hasPointerCapture?.(event.pointerId)) {
      finishDrag(event);
    }
  });

  // Prevent slider clicks from bubbling to outside-click dropdown closers
  control.addEventListener("click", (event) => {
    event.stopPropagation();
  });

  input.addEventListener("input", () => {
    setPosition(Number(input.value), true);
  });
  input.addEventListener("change", () => {
    commitLevel();
  });
  input.addEventListener("keydown", (event) => {
    const stepMap: Record<string, number> = {
      ArrowRight: 1,
      ArrowUp: 1,
      ArrowLeft: -1,
      ArrowDown: -1,
      Home: -lastIndex,
      End: lastIndex,
    };
    if (event.key in stepMap && lastIndex > 0) {
      event.preventDefault();
      const targetLevel = Math.min(
        lastIndex,
        Math.max(0, level + stepMap[event.key]),
      );
      setPosition((targetLevel / lastIndex) * SLIDER_RANGE_MAX, true);
      options.onChange(values[level] || "");
    }
  });

  // Initial render (without burst)
  setPosition(initialRangeValue, false);
  return panel;
}
