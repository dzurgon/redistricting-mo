import * as d3 from "d3";

// ---------------------------------------------------------------- app state
// A tiny shared store so every figure follows the same election selector.

type Listener = () => void;
export interface Store {
  election: string;
  set(patch: Partial<{ election: string }>): void;
  on(l: Listener): void;
}
/** One store per state section, so each section's figures follow its own election menu. */
export function makeStore(election = "comp"): Store {
  const listeners = new Set<Listener>();
  return {
    election,
    set(patch) {
      Object.assign(this, patch);
      listeners.forEach((l) => l());
    },
    on(l) {
      listeners.add(l);
    },
  };
}

// ---------------------------------------------------------------- theme

export const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
export function isDark(): boolean {
  const t = document.documentElement.dataset.theme;
  if (t === "dark") return true;
  if (t === "light") return false;
  return darkQuery.matches;
}
export function onThemeChange(fn: () => void) {
  darkQuery.addEventListener("change", fn);
}

// Diverging partisan ramp: red (Rep) <- gray midpoint -> blue (Dem).
// Same ramps in both modes; the midpoint steps to the dark surface.
const BLUE = ["#cce3fd", "#84b9f3", "#338ced", "#2370cd", "#0f4a96"];
const RED = ["#fbd5d2", "#f5a09c", "#ec4647", "#c4302f", "#8c1b1c"];

export function partyColor(): (share: number) => string {
  const mid = isDark() ? "#3a3a3a" : "#efefef";
  const stops = [...RED.slice().reverse(), mid, ...BLUE];
  const interp = d3.piecewise(d3.interpolateLab, stops);
  // 50% maps to the gray midpoint; ±40 points saturate.
  const s = d3.scaleLinear().domain([0.1, 0.9]).range([0, 1]).clamp(true);
  return (share: number) => interp(s(share));
}

export const PLAN_STYLE: Record<string, { color: string; colorDark: string; symbol: d3.SymbolType; name: string }> = {
  "2022": { color: "#6a4ce2", colorDark: "#9887ef", symbol: d3.symbolCircle, name: "2022 map" },
  "2025": { color: "#f47230", colorDark: "#e76624", symbol: d3.symbolDiamond, name: "2025 map" },
};
export function planColor(id: string): string {
  const s = PLAN_STYLE[id];
  if (!s) return "currentColor";
  return isDark() ? s.colorDark : s.color;
}

// ---------------------------------------------------------------- formatting

export const pct = (x: number, digits = 1) => `${(x * 100).toFixed(digits)}%`;
export const signedPct = (x: number, digits = 1) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(digits)}`;
export const fmtInt = d3.format(",");

/** Cook-style lean label, e.g. "D+12" / "R+4" from a two-party Dem share. */
export function lean(share: number): string {
  const m = (share - 0.5) * 200;
  if (Math.abs(m) < 0.5) return "Even";
  return `${m > 0 ? "D" : "R"}+${Math.abs(m).toFixed(0)}`;
}

/** Ordinal percentile phrase for "x is more extreme than N% of plans". */
export function pctPhrase(p: number): string {
  if (p >= 0.999) return "more than 99.9%";
  if (p <= 0.001) return "less than 0.1%";
  return `${(p * 100).toFixed(1)}%`;
}

// ---------------------------------------------------------------- tooltip

let tipEl: HTMLDivElement | null = null;
function tip(): HTMLDivElement {
  if (!tipEl) {
    tipEl = document.createElement("div");
    tipEl.className = "tooltip";
    tipEl.setAttribute("role", "tooltip");
    document.body.appendChild(tipEl);
  }
  return tipEl;
}
export function showTip(event: MouseEvent | PointerEvent, html: string) {
  const t = tip();
  t.innerHTML = html;
  t.style.opacity = "1";
  const pad = 14;
  const { innerWidth: W, innerHeight: H } = window;
  const r = t.getBoundingClientRect();
  let x = event.clientX + pad;
  let y = event.clientY + pad;
  if (x + r.width > W - 8) x = event.clientX - r.width - pad;
  if (y + r.height > H - 8) y = event.clientY - r.height - pad;
  t.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
}
export function hideTip() {
  if (tipEl) tipEl.style.opacity = "0";
}

// ---------------------------------------------------------------- dom helpers

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, attrs: Record<string, string> = {}, ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else e.setAttribute(k, v);
  }
  for (const c of children) e.append(c);
  return e;
}

/** Segmented control. Returns the container; calls onChange with the value. */
export function segmented(
  options: { value: string; label: string }[], value: string, onChange: (v: string) => void, ariaLabel: string,
): HTMLDivElement {
  const wrap = el("div", { class: "segmented", role: "radiogroup", "aria-label": ariaLabel });
  const render = (v: string) => {
    wrap.querySelectorAll("button").forEach((b) => {
      const on = b.dataset.value === v;
      b.setAttribute("aria-checked", String(on));
      b.classList.toggle("on", on);
    });
  };
  for (const o of options) {
    const b = el("button", { type: "button", role: "radio", "data-value": o.value }, o.label);
    b.addEventListener("click", () => {
      render(o.value);
      onChange(o.value);
    });
    wrap.append(b);
  }
  render(value);
  return wrap;
}

/** Run fn now and whenever the container is resized (debounced to animation frames). */
export function onResize(node: Element, fn: (width: number) => void) {
  let last = -1;
  let raf = 0;
  const ro = new ResizeObserver((entries) => {
    const w = Math.round(entries[0].contentRect.width);
    if (w === last || w === 0) return;
    last = w;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => fn(w));
  });
  ro.observe(node);
}
