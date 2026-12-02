// Gridlandia primer: 25 voters, 5 districts of 5. Ten voters (40%) vote Blue.
// Presets show how the same voters yield 0–3 Blue seats; "Draw" lets readers try.
import { el, segmented } from "../util";

const N = 5;
// Blue voters fill the two western columns.
const VOTERS: ("D" | "R")[][] = Array.from({ length: N }, () => ["D", "D", "R", "R", "R"]);

const PRESETS: { id: string; label: string; note: string; rows: string[] }[] = [
  {
    id: "cols", label: "Columns", note: "Vertical stripes. Each Blue column is its own district: 2 Blue seats from 40% of the vote, roughly proportional, but both Blue districts are 100% Blue: Blue voters are <b>packed</b>.",
    rows: ["ABCDE", "ABCDE", "ABCDE", "ABCDE", "ABCDE"],
  },
  {
    id: "rows", label: "Rows", note: "Horizontal stripes. Every district is 2 Blue to 3 Red, so Red wins all five: Blue voters are <b>cracked</b> evenly across districts and never form a majority.",
    rows: ["AAAAA", "BBBBB", "CCCCC", "DDDDD", "EEEEE"],
  },
  {
    id: "pack", label: "Pack & crack", note: "One district is packed with 5 Blue voters; the remaining Blue voters are cracked across four Red districts. Blue wins 1 seat.",
    rows: ["ABBBB", "ACCCB", "ADDCC", "ADDDE", "AEEEE"],
  },
  {
    id: "spread", label: "Spread", note: "Blue voters are spread so three districts each have a bare 3–2 Blue majority. With 40% of the vote, Blue wins <b>3 of 5</b> seats. The same tools work for either side.",
    rows: ["AAADD", "ABADD", "BBBDE", "CCBEE", "CCCEE"],
  },
];

const LETTERS = ["A", "B", "C", "D", "E"];

interface Result {
  valid: boolean;
  problems: string[];
  districts: { id: string; size: number; d: number; r: number }[];
  blueSeats: number;
  eg: number;
}

function evaluate(plan: string[][]): Result {
  const districts = LETTERS.map((id) => ({ id, size: 0, d: 0, r: 0 }));
  plan.forEach((row, r) => row.forEach((id, c) => {
    const k = districts.find((x) => x.id === id)!;
    k.size++;
    if (VOTERS[r][c] === "D") k.d++; else k.r++;
  }));
  const problems: string[] = [];
  for (const k of districts) {
    if (k.size !== 5) problems.push(`District ${k.id} has ${k.size} voters (needs 5)`);
    else if (!contiguous(plan, k.id)) problems.push(`District ${k.id} is not contiguous`);
  }
  const blueSeats = districts.filter((k) => k.size === 5 && k.d > k.r).length;
  // Efficiency gap: each voter = 1 vote. Winner wastes votes beyond the 3 needed... using 50% threshold.
  let wd = 0, wr = 0, tot = 0;
  for (const k of districts) {
    if (!k.size) continue;
    const need = k.size / 2;
    if (k.d > k.r) { wd += k.d - need; wr += k.r; } else { wr += k.r - need; wd += k.d; }
    tot += k.size;
  }
  return { valid: problems.length === 0, problems, districts, blueSeats, eg: (wd - wr) / tot };
}

function contiguous(plan: string[][], id: string): boolean {
  const cells: [number, number][] = [];
  plan.forEach((row, r) => row.forEach((v, c) => { if (v === id) cells.push([r, c]); }));
  if (!cells.length) return false;
  const seen = new Set<string>([cells[0].join()]);
  const stack = [cells[0]];
  while (stack.length) {
    const [r, c] = stack.pop()!;
    for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nr = r + dr, nc = c + dc;
      if (plan[nr]?.[nc] === id && !seen.has(`${nr},${nc}`)) {
        seen.add(`${nr},${nc}`);
        stack.push([nr, nc]);
      }
    }
  }
  return seen.size === cells.length;
}

export function mountGridToy(root: HTMLElement) {
  let plan = PRESETS[0].rows.map((r) => r.split(""));
  let mode = "cols";
  let brush = "A";

  const controls = el("div", { class: "controls" });
  const board = el("div", { class: "toy-board", role: "grid", "aria-label": "Gridlandia, 5 by 5 voters" });
  const side = el("div", { class: "toy-side" });
  const note = el("p", { class: "toy-note" });
  const brushes = el("div", { class: "toy-brushes" });
  root.append(controls, el("div", { class: "toy-layout" }, board, side));

  const presetCtl = segmented(
    [...PRESETS.map((p) => ({ value: p.id, label: p.label })), { value: "draw", label: "Draw your own" }],
    mode,
    (v) => {
      mode = v;
      if (v !== "draw") plan = PRESETS.find((p) => p.id === v)!.rows.map((r) => r.split(""));
      render();
    },
    "Districting plan",
  );
  controls.append(presetCtl);

  for (const id of LETTERS) {
    const b = el("button", { type: "button", class: "brush", "data-d": id, "aria-label": `Paint district ${id}` }, id);
    b.addEventListener("click", () => { brush = id; render(); });
    brushes.append(b);
  }

  const cells: HTMLButtonElement[][] = [];
  let painting = false;
  window.addEventListener("pointerup", () => { painting = false; });
  for (let r = 0; r < N; r++) {
    cells.push([]);
    for (let c = 0; c < N; c++) {
      const b = el("button", { type: "button", class: `toy-cell v-${VOTERS[r][c]}`, role: "gridcell" });
      const paint = () => {
        if (mode !== "draw") return;
        plan[r][c] = brush;
        render();
      };
      b.addEventListener("pointerdown", (e) => { painting = true; (e.target as Element).releasePointerCapture?.((e as PointerEvent).pointerId); paint(); });
      b.addEventListener("pointerenter", () => { if (painting) paint(); });
      b.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); paint(); } });
      board.append(b);
      cells[r].push(b);
    }
  }

  function render() {
    const res = evaluate(plan);
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      const b = cells[r][c];
      const id = plan[r][c];
      const k = res.districts.find((x) => x.id === id)!;
      const won = k.size === 5 ? (k.d > k.r ? "D" : "R") : "";
      b.dataset.d = id;
      b.classList.toggle("bt", plan[r - 1]?.[c] !== id);
      b.classList.toggle("bb", plan[r + 1]?.[c] !== id);
      b.classList.toggle("bl", plan[r]?.[c - 1] !== id);
      b.classList.toggle("br", plan[r]?.[c + 1] !== id);
      b.classList.toggle("won-D", won === "D");
      b.classList.toggle("won-R", won === "R");
      b.classList.toggle("drawable", mode === "draw");
      b.setAttribute("aria-label", `Row ${r + 1}, column ${c + 1}: ${VOTERS[r][c] === "D" ? "Blue" : "Red"} voter, district ${id}`);
      b.textContent = id;
    }
    brushes.querySelectorAll<HTMLButtonElement>(".brush").forEach((b) => b.classList.toggle("on", b.dataset.d === brush));

    const preset = PRESETS.find((p) => p.id === mode);
    note.innerHTML = preset
      ? preset.note
      : "Pick a district letter, then click or drag across voters to repaint. Each district needs exactly 5 connected voters.";

    side.replaceChildren(
      ...(mode === "draw" ? [brushes] : []),
      note,
      el("div", { class: "toy-score" },
        el("div", { class: "big" }, res.valid ? `${res.blueSeats}` : "–"),
        el("div", {}, res.valid ? `of 5 seats to Blue, from 40% of the vote` : "Plan not valid yet"),
      ),
      el("table", { class: "mini" },
        el("thead", {}, el("tr", {}, el("th", {}, "District"), el("th", {}, "Blue"), el("th", {}, "Red"), el("th", {}, "Winner"))),
        el("tbody", {}, ...res.districts.map((k) => el("tr", {},
          el("td", {}, k.id), el("td", {}, String(k.d)), el("td", {}, String(k.r)),
          el("td", {}, k.size !== 5 ? "—" : k.d > k.r ? "Blue" : "Red"),
        ))),
      ),
      ...(res.valid
        ? [el("p", { class: "small" },
            `Efficiency gap: ${res.eg >= 0 ? "+" : "−"}${Math.abs(res.eg * 100).toFixed(0)}% `,
            res.eg > 0.005 ? "(Blue wastes more votes; favors Red)" : res.eg < -0.005 ? "(Red wastes more votes; favors Blue)" : "(balanced)")]
        : res.problems.map((p) => el("p", { class: "small warn" }, p))),
    );
  }
  render();
}
