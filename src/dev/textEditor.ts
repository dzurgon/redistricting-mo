// Dev-only in-page text editor. Loaded by devtools/textEditorPlugin.ts during
// `npm run dev`; never part of the production build.
//
// Click "Edit text" (or press ⌘E / Ctrl+E), click any paragraph, heading or list
// item and type. ⌘S saves the changed blocks straight into index.html; Vite
// then reloads the page and this script puts you back where you were.

const API = `${import.meta.env.BASE_URL}__text-editor/`;
const STATE_KEY = "text-editor-state";
const mod = (e: KeyboardEvent) => e.metaKey || e.ctrlKey;

let rev = document.querySelector<HTMLScriptElement>("script[data-rev]")?.dataset.rev ?? "";
const blocks = [...document.querySelectorAll<HTMLElement>("[data-edit-id]")];
const saved = new Map<HTMLElement, string>(); // cleaned HTML as last saved
const savedRaw = new Map<HTMLElement, string>(); // DOM HTML, for Discard
let editing = false;
let loaded = false;
let busy = false;

// ---------- toolbar ----------

const style = document.createElement("style");
style.textContent = `
.te-bar { position: fixed; right: 16px; bottom: 16px; z-index: 1000; display: flex; align-items: center; gap: 8px;
  flex-wrap: wrap; max-width: calc(100vw - 32px); padding: 8px 10px; border: 1px solid var(--rule); border-radius: 10px;
  background: var(--surface-1); color: var(--text-primary); font: 13px/1.3 var(--sans);
  box-shadow: 0 4px 18px rgba(0,0,0,.14); }
.te-bar button { font: inherit; padding: 5px 10px; border-radius: 6px; border: 1px solid var(--rule);
  background: var(--surface-2); color: inherit; cursor: pointer; }
.te-bar button:disabled { opacity: .45; cursor: default; }
.te-bar button.te-primary { background: var(--accent); border-color: var(--accent); color: #fff; }
.te-bar .te-status { color: var(--text-secondary); min-width: 7em; }
.te-bar .te-status.te-error { color: var(--rep); }
.te-bar .te-hint { color: var(--text-tertiary); font-size: 12px; }
.te-bar:not(.te-on) .te-when-on { display: none; }
body.te-editing [data-edit-id][contenteditable="true"] { outline: 1px dashed transparent; outline-offset: 4px;
  border-radius: 2px; transition: outline-color .1s; cursor: text; }
body.te-editing [data-edit-id][contenteditable="true"]:hover { outline-color: var(--text-tertiary); }
body.te-editing [data-edit-id][contenteditable="true"]:focus { outline: 2px solid var(--accent); }
body.te-editing [data-edit-id].te-dirty { background: color-mix(in srgb, var(--warn) 12%, transparent);
  box-shadow: -10px 0 0 -6px var(--warn); }
body.te-editing [data-edit-id].te-locked { opacity: .7; }
`;
document.head.append(style);

const bar = document.createElement("div");
bar.className = "te-bar";
bar.innerHTML = `
  <button type="button" class="te-toggle" title="⌘E / Ctrl+E">Edit text</button>
  <span class="te-status te-when-on"></span>
  <button type="button" class="te-save te-primary te-when-on" title="⌘S / Ctrl+S" disabled>Save</button>
  <button type="button" class="te-discard te-when-on" disabled>Discard</button>
  <span class="te-hint te-when-on">⌘B bold · ⌘I italic · ⌘K link · Esc done</span>`;
document.body.append(bar);
const $ = <T extends HTMLElement>(sel: string) => bar.querySelector<T>(sel)!;
const toggleBtn = $<HTMLButtonElement>(".te-toggle");
const saveBtn = $<HTMLButtonElement>(".te-save");
const discardBtn = $<HTMLButtonElement>(".te-discard");
const statusEl = $<HTMLSpanElement>(".te-status");

function setStatus(text: string, error = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle("te-error", error);
}

// ---------- content helpers ----------

/** The block's HTML as it should be written to index.html. */
function clean(el: HTMLElement): string {
  const c = el.cloneNode(true) as HTMLElement;
  c.querySelectorAll("[style]").forEach((n) => n.removeAttribute("style"));
  // Browsers wrap pasted or re-styled text in spans/fonts/divs; keep their text only.
  c.querySelectorAll("span:not([class]):not([id]), font, div").forEach((n) => n.replaceWith(...n.childNodes));
  c.querySelectorAll("br").forEach((n) => n.remove());
  c.querySelectorAll("b, i, em, strong, a").forEach((n) => {
    if (!n.textContent) n.remove();
  });
  return c.innerHTML.replace(/&nbsp;| /g, " ");
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();
const textOf = (html: string) => {
  const t = document.createElement("template");
  t.innerHTML = html;
  return norm(t.content.textContent ?? "");
};

const dirtyBlocks = () => blocks.filter((el) => el.classList.contains("te-dirty"));

function refresh() {
  const n = dirtyBlocks().length;
  saveBtn.disabled = discardBtn.disabled = n === 0 || busy;
  if (!busy) setStatus(n ? `${n} unsaved change${n > 1 ? "s" : ""}` : "All saved");
}

function markDirty(el: HTMLElement) {
  el.classList.toggle("te-dirty", clean(el) !== saved.get(el));
  refresh();
}

// ---------- edit mode ----------

async function load(): Promise<boolean> {
  if (loaded) return true;
  setStatus("Loading…");
  const res = await fetch(`${API}source`);
  const data = (await res.json()) as { rev: string; blocks: Record<string, string> };
  if (data.rev !== rev) {
    setStatus("index.html changed on disk. Reload the page first.", true);
    return false;
  }
  for (const el of blocks) {
    const src = data.blocks[el.dataset.editId!];
    // Blocks whose text is filled in by the page's code can't be edited here.
    if (src === undefined || textOf(src) !== norm(el.textContent ?? "")) {
      el.classList.add("te-locked");
      el.title = "This text is filled in by code, so it can't be edited here.";
      continue;
    }
    saved.set(el, clean(el));
    savedRaw.set(el, el.innerHTML);
  }
  loaded = true;
  return true;
}

async function setEditing(on: boolean) {
  if (on && !(await load())) {
    bar.classList.add("te-on");
    return;
  }
  editing = on;
  bar.classList.toggle("te-on", on);
  document.body.classList.toggle("te-editing", on);
  toggleBtn.textContent = on ? "Stop editing" : "Edit text";
  for (const el of blocks) {
    if (el.classList.contains("te-locked")) continue;
    if (on) el.setAttribute("contenteditable", "true");
    else el.removeAttribute("contenteditable");
  }
  refresh();
}

async function save() {
  const dirty = dirtyBlocks();
  if (!dirty.length || busy) return;
  busy = true;
  refresh();
  setStatus("Saving…");
  try {
    const res = await fetch(`${API}save`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rev, changes: dirty.map((el) => ({ id: Number(el.dataset.editId), html: clean(el) })) }),
    });
    const data = (await res.json()) as { rev?: string; error?: string };
    if (!res.ok) throw new Error(data.error ?? res.statusText);
    rev = data.rev!;
    for (const el of dirty) {
      saved.set(el, clean(el));
      savedRaw.set(el, el.innerHTML);
      el.classList.remove("te-dirty");
    }
    busy = false;
    refresh();
    setStatus("Saved to index.html");
    // Vite reloads the page now that index.html changed; pagehide remembers our place.
  } catch (e) {
    busy = false;
    refresh();
    setStatus(`Not saved: ${(e as Error).message}`, true);
  }
}

function discard() {
  const dirty = dirtyBlocks();
  if (!dirty.length || !confirm(`Discard ${dirty.length} unsaved change${dirty.length > 1 ? "s" : ""}?`)) return;
  for (const el of dirty) {
    el.innerHTML = savedRaw.get(el)!;
    el.classList.remove("te-dirty");
  }
  refresh();
}

// ---------- events ----------

toggleBtn.addEventListener("click", () => setEditing(!editing));
saveBtn.addEventListener("click", save);
discardBtn.addEventListener("click", discard);

for (const el of blocks) {
  el.addEventListener("input", () => markDirty(el));
  el.addEventListener("paste", (e) => {
    if (!editing) return;
    e.preventDefault();
    const text = e.clipboardData?.getData("text/plain").replace(/\s*\n\s*/g, " ") ?? "";
    document.execCommand("insertText", false, text);
  });
  el.addEventListener("keydown", (e) => {
    if (!editing) return;
    if (e.key === "Enter") e.preventDefault(); // one block stays one block
    if (e.key === "Escape") el.blur();
    if (mod(e) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      const url = prompt("Link URL (leave empty to remove the link):");
      if (url === null) return;
      document.execCommand(url ? "createLink" : "unlink", false, url);
      markDirty(el);
    }
  });
  // Links shouldn't navigate while you're editing them.
  el.addEventListener("click", (e) => {
    if (editing && (e.target as HTMLElement).closest("a")) e.preventDefault();
  });
}

document.addEventListener("keydown", (e) => {
  if (!mod(e)) return;
  const k = e.key.toLowerCase();
  if (k === "s" && editing) {
    e.preventDefault();
    save();
  } else if (k === "e") {
    e.preventDefault();
    setEditing(!editing);
  }
});

window.addEventListener("beforeunload", (e) => {
  if (dirtyBlocks().length) e.preventDefault();
});

// Remember edit mode and scroll position across Vite's reload after a save.
window.addEventListener("pagehide", () => {
  const anchor = blocks.find((el) => el.getBoundingClientRect().bottom > 60);
  const state = { editing, anchor: anchor?.dataset.editId, offset: anchor?.getBoundingClientRect().top ?? 0 };
  try {
    sessionStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    /* storage unavailable: start fresh next time */
  }
});

(async function restore() {
  let state: { editing?: boolean; anchor?: string; offset?: number } | null = null;
  try {
    state = JSON.parse(sessionStorage.getItem(STATE_KEY) ?? "null");
    sessionStorage.removeItem(STATE_KEY);
  } catch {
    return;
  }
  if (!state) return;
  if (state.editing) await setEditing(true);
  const anchor = state.anchor && document.querySelector<HTMLElement>(`[data-edit-id="${state.anchor}"]`);
  if (!anchor) return;
  // Charts load asynchronously and push text down; wait for the layout to settle.
  if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  let last = -1;
  for (let i = 0; i < 40; i++) {
    const h = document.documentElement.scrollHeight;
    if (h === last) break;
    last = h;
    await new Promise((r) => setTimeout(r, 150));
  }
  window.scrollTo({ top: window.scrollY + anchor.getBoundingClientRect().top - (state.offset ?? 0) });
})();
