import { getString } from "../../../utils/locale";
import { formatCodexReasoningEffortLabel } from "../../codex";
import { createElement } from "./ChatPanelBuilder";
import type { ThemeColors } from "./types";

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

function ensureStyles(doc: Document): void {
  if (styledDocuments.has(doc)) return;
  const style = createElement(doc, "style");
  style.textContent = `
.paperchat-codex-effort {
  --effort-depth: 0%;
  --effort-accent: #3983f7;
  --effort-text: color-mix(in srgb, #435e85, #164db0 var(--effort-depth));
  --effort-rail-soft: #e7e6e6;
  --effort-rail-deep: #cbd9ed;
  --effort-rail-line: #46689a33;
  --effort-fill-soft: #adcafa;
  --effort-fill-deep: #3983f7;
  --effort-flow-tint: #3983f74d;
  --effort-glow: #3983f768;
  --effort-tick: #6c819e;
  --effort-thumb-size: 18px;
  display: block;
  flex: none;
  padding: 13px 18px 10px;
}
[data-theme="dark"] .paperchat-codex-effort {
  --effort-accent: #79a8fa;
  --effort-text: color-mix(in srgb, #d4e3ff, #a1c6ff var(--effort-depth));
  --effort-rail-soft: #343e50;
  --effort-rail-deep: #192f50;
  --effort-rail-line: #79a8fa40;
  --effort-fill-soft: #8aadf2;
  --effort-flow-tint: #5c9bfc60;
  --effort-glow: #3983f7ab;
  --effort-tick: #8e9fb9;
}
.paperchat-codex-effort-label {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  font-size: 11px;
  font-weight: 600;
}
.paperchat-codex-effort-value {
  color: var(--effort-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: color 160ms ease;
}
.paperchat-codex-effort-slider {
  display: block;
  position: relative;
  margin-top: 3px;
}
.paperchat-codex-effort-track {
  position: absolute;
  inset: 5px 0;
  z-index: 0;
  overflow: hidden;
  border-radius: 999px;
  background-color: color-mix(in srgb, var(--effort-rail-soft), var(--effort-rail-deep) var(--effort-depth));
  background-image: linear-gradient(180deg, #10223d1f, transparent 74%, #fff3);
  pointer-events: none;
  transition: background-color 180ms ease;
}
.paperchat-codex-effort-track::before,
.paperchat-codex-effort-track::after {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  content: "";
}
.paperchat-codex-effort-track::before {
  background-color: color-mix(in srgb, var(--effort-fill-soft), var(--effort-fill-deep) var(--effort-depth));
  background-image:
    radial-gradient(ellipse 25px 14px at var(--effort-progress) 45%, #c8e6ffb0, transparent),
    linear-gradient(100deg, #10357840, transparent 26%, #579dff47 100%),
    linear-gradient(to bottom, #fff4, transparent 53%, #102b6862);
  clip-path: inset(0 calc(100% - var(--effort-progress)) 0 0);
  transition: background-color 180ms ease;
}
.paperchat-codex-effort-track::after {
  box-shadow: inset 0 0 0 1px var(--effort-rail-line), inset 0 1px 0 #fff3;
}
.paperchat-codex-effort-flow {
  --effort-flow-period: 142px;
  position: absolute;
  inset: 0 calc(-1 * var(--effort-flow-period)) 0 0;
  background-image:
    radial-gradient(circle 2.6px at 20px 30%, #fff 24%, #d3e7ff78 52%, transparent),
    radial-gradient(circle 1.6px at 44px 76%, #fff 36%, transparent),
    radial-gradient(circle 2px at 66px 24%, #fff 30%, #d3e7ff60 56%, transparent),
    radial-gradient(circle 2.4px at 95px 68%, #fff 25%, #d3e7ff68 54%, transparent),
    radial-gradient(circle 1.5px at 119px 26%, #fff 35%, transparent),
    linear-gradient(106deg, transparent 8%, var(--effort-flow-tint) 26%, #fff7 49%, var(--effort-flow-tint) 68%, transparent 88%);
  background-size: var(--effort-flow-period) 100%;
  background-repeat: repeat-x;
  animation: paperchat-codex-effort-flow 3.2s linear infinite;
}
@keyframes paperchat-codex-effort-flow {
  from { transform: translateX(calc(-1 * var(--effort-flow-period))); }
  to { transform: translateX(0); }
}
.paperchat-codex-effort-ticks {
  position: absolute;
  z-index: 1;
  inset: 0 calc((var(--effort-thumb-size) - 3px) / 2);
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.paperchat-codex-effort-ticks > span {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--effort-tick);
}
.paperchat-codex-effort-ticks > [data-reached] {
  background: #fff;
  box-shadow: 0 0 4px #d7eaffd9;
}
.paperchat-codex-effort-input {
  appearance: none;
  display: block;
  box-sizing: border-box;
  position: relative;
  width: 100%;
  height: 28px;
  padding: 0;
  margin: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  cursor: pointer;
  touch-action: pan-y;
}
.paperchat-codex-effort-input::-moz-range-track {
  height: 18px;
  background: transparent;
}
.paperchat-codex-effort-input::-moz-range-thumb {
  box-sizing: border-box;
  width: var(--effort-thumb-size);
  height: var(--effort-thumb-size);
  border: 1px solid #79a8fa;
  border-radius: 50%;
  background: radial-gradient(circle at 37% 28%, #fff 32%, #f4f9ff 56%, #c7def9 100%);
  box-shadow: 0 0 7px var(--effort-glow), 0 1px 2px #102b5940;
  cursor: grab;
  transition: box-shadow 150ms ease;
}
.paperchat-codex-effort-input:active::-moz-range-thumb {
  cursor: grabbing;
  box-shadow: 0 0 11px var(--effort-glow), 0 0 0 2px var(--effort-glow);
}
.paperchat-codex-effort-input:focus-visible {
  outline: 2px solid var(--effort-accent);
  outline-offset: 0;
}
@media (prefers-reduced-motion: reduce) {
  .paperchat-codex-effort-value,
  .paperchat-codex-effort-track,
  .paperchat-codex-effort-track::before,
  .paperchat-codex-effort-input::-moz-range-thumb {
    transition: none;
  }
  .paperchat-codex-effort-flow {
    animation: none;
  }
}
@media (forced-colors: active) {
  .paperchat-codex-effort-track { display: none; }
  .paperchat-codex-effort-input { appearance: auto; }
  .paperchat-codex-effort-input::-moz-range-track { background: revert; }
  .paperchat-codex-effort-input::-moz-range-thumb { all: revert; }
}
`;
  (doc.head || doc.documentElement).appendChild(style);
  styledDocuments.add(doc);
}

export function createCodexReasoningSlider(
  doc: Document,
  theme: ThemeColors,
  supported: string[],
  selected: string,
  onChange: (value: string) => void,
): HTMLElement {
  ensureStyles(doc);
  const rank = (value: string): number => {
    const index = effortOrder.indexOf(value);
    return index < 0 ? effortOrder.length : index;
  };
  const values = [
    "",
    ...Array.from(new Set(supported)).sort((a, b) => rank(a) - rank(b)),
  ];
  const lastIndex = values.length - 1;
  const heading = getString("chat-codex-reasoning-effort");
  const defaultLabel = getString("chat-codex-reasoning-effort-default");
  const section = createElement(
    doc,
    "label",
    { borderTop: `1px solid ${theme.borderColor}`, color: theme.textSecondary },
    { class: "paperchat-codex-effort" },
  );
  const header = createElement(
    doc,
    "span",
    {},
    { class: "paperchat-codex-effort-label" },
  );
  const title = createElement(doc, "span");
  title.textContent = heading;
  const readout = createElement(
    doc,
    "span",
    {},
    {
      class: "paperchat-codex-effort-value",
      "aria-hidden": "true",
    },
  );
  header.append(title, readout);

  const slider = createElement(
    doc,
    "span",
    {},
    {
      class: "paperchat-codex-effort-slider",
    },
  );
  const track = createElement(
    doc,
    "span",
    {},
    {
      class: "paperchat-codex-effort-track",
      "aria-hidden": "true",
    },
  );
  const ticks = createElement(
    doc,
    "span",
    {},
    { class: "paperchat-codex-effort-ticks" },
  );
  const markers = values.map(() => createElement(doc, "span"));
  ticks.append(...markers);
  const flow = createElement(
    doc,
    "span",
    {},
    {
      class: "paperchat-codex-effort-flow",
    },
  );
  track.append(flow, ticks);
  const input = createElement(
    doc,
    "input",
    {},
    {
      class: "paperchat-codex-effort-input",
      type: "range",
      min: "0",
      max: String(lastIndex),
      step: "1",
      value: String(Math.max(0, values.indexOf(selected))),
      "aria-label": heading,
    },
  ) as HTMLInputElement;
  slider.append(track, input);
  section.append(header, slider);

  let flowPlaybackRate = 1;
  const syncFlowSpeed = () => {
    // Changing the playback rate preserves the position of the moving light.
    flow.getAnimations()[0]?.updatePlaybackRate(flowPlaybackRate);
  };
  flow.addEventListener("animationstart", syncFlowSpeed);

  const render = () => {
    const index = input.valueAsNumber;
    const value = values[index];
    const label = value ? formatCodexReasoningEffortLabel(value) : defaultLabel;
    readout.textContent = label;
    input.setAttribute("aria-valuetext", label);
    markers.forEach((marker, step) =>
      marker.toggleAttribute("data-reached", step < index),
    );
    const progress = lastIndex ? index / lastIndex : 0;
    section.style.setProperty("--effort-depth", `${progress * 100}%`);
    track.style.setProperty(
      "--effort-progress",
      `calc(var(--effort-thumb-size) / 2 + (100% - var(--effort-thumb-size)) * ${progress})`,
    );

    const playbackRate = 1 + 1.5 * progress;
    if (playbackRate !== flowPlaybackRate) {
      flowPlaybackRate = playbackRate;
      syncFlowSpeed();
    }
  };

  input.addEventListener("input", render);
  input.addEventListener("change", () => {
    render();
    onChange(values[input.valueAsNumber]);
  });
  render();
  return section;
}
