// Dev-only text editor for index.html.
//
// While `npm run dev` is running, this plugin tags every prose block in
// index.html (paragraphs, list items, headings...) with a data-edit-id and
// loads src/dev/textEditor.ts, which makes those blocks editable in the page.
// Saving sends the edited blocks back here, and we splice each block's new
// inner HTML into index.html at its exact source position. Everything outside
// the edited blocks (indentation, comments, figures) is left byte-for-byte.
//
// `apply: "serve"` keeps all of this out of `npm run build`.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { parse } from "parse5";
import type { Plugin } from "vite";

const EDITABLE = new Set(["p", "li", "h1", "h2", "h3", "h4", "summary", "figcaption", "blockquote", "dt", "dd"]);
// A block containing any of these is a control or figure, not prose.
const NOT_PROSE = new Set(["select", "input", "button", "textarea", "script", "style", "svg", "canvas", "iframe"]);

interface Block {
  id: number;
  tag: string;
  /** offset of the start tag's closing ">" (where the attribute is inserted) */
  tagClose: number;
  /** inner HTML range in the source */
  start: number;
  end: number;
}

// Minimal structural typing for parse5 nodes (its own types are verbose).
interface PNode {
  nodeName: string;
  tagName?: string;
  childNodes?: PNode[];
  content?: PNode;
  sourceCodeLocation?: {
    startTag?: { startOffset: number; endOffset: number };
    endTag?: { startOffset: number; endOffset: number };
  } | null;
}

function hasDescendant(node: PNode, test: (n: PNode) => boolean): boolean {
  for (const c of node.childNodes ?? []) {
    if (c.tagName && test(c)) return true;
    if (hasDescendant(c, test)) return true;
  }
  return false;
}

export function findBlocks(html: string): Block[] {
  const doc = parse(html, { sourceCodeLocationInfo: true }) as unknown as PNode;
  const blocks: Block[] = [];
  const walk = (node: PNode) => {
    const tag = node.tagName;
    if (tag && EDITABLE.has(tag)) {
      const loc = node.sourceCodeLocation;
      const leaf =
        !hasDescendant(node, (n) => EDITABLE.has(n.tagName!)) &&
        !hasDescendant(node, (n) => NOT_PROSE.has(n.tagName!));
      if (leaf && loc?.startTag && loc.endTag && html[loc.startTag.endOffset - 1] === ">") {
        blocks.push({
          id: blocks.length,
          tag,
          tagClose: loc.startTag.endOffset - 1,
          start: loc.startTag.endOffset,
          end: loc.endTag.startOffset,
        });
        return;
      }
    }
    for (const c of node.childNodes ?? []) walk(c);
    if (node.content) walk(node.content); // <template>
  };
  walk(doc);
  return blocks;
}

const rev = (html: string) => createHash("sha1").update(html).digest("hex").slice(0, 12);

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    let s = "";
    req.on("data", (c) => (s += c));
    req.on("end", () => ok(s));
    req.on("error", fail);
  });
}

export function textEditor(): Plugin {
  let file = "";
  return {
    name: "local-text-editor",
    apply: "serve",
    configResolved(cfg) {
      file = resolve(cfg.root, "index.html");
    },
    transformIndexHtml: {
      order: "pre",
      handler(html, ctx) {
        if (resolve(ctx.filename) !== file) return html;
        let out = html;
        // Insert attributes back to front so earlier offsets stay valid.
        for (const b of [...findBlocks(html)].reverse()) {
          out = out.slice(0, b.tagClose) + ` data-edit-id="${b.id}"` + out.slice(b.tagClose);
        }
        return out.replace(
          "</body>",
          `  <script type="module" src="./src/dev/textEditor.ts" data-rev="${rev(html)}"></script>\n</body>`,
        );
      },
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = (req.url ?? "").split("?")[0];
        if (!url.endsWith("/__text-editor/source") && !url.endsWith("/__text-editor/save")) return next();
        try {
          const html = readFileSync(file, "utf8");
          const blocks = findBlocks(html);

          if (url.endsWith("/source")) {
            return send(res, 200, {
              rev: rev(html),
              blocks: Object.fromEntries(blocks.map((b) => [b.id, html.slice(b.start, b.end)])),
            });
          }

          if (req.method !== "POST") return send(res, 405, { error: "POST only" });
          const body = JSON.parse(await readBody(req)) as { rev: string; changes: { id: number; html: string }[] };
          if (body.rev !== rev(html)) {
            return send(res, 409, { error: "index.html changed on disk since this page loaded." });
          }
          const byId = new Map(blocks.map((b) => [b.id, b]));
          const changes = [...body.changes].sort((a, b) => byId.get(b.id)!.start - byId.get(a.id)!.start);
          for (const c of changes) {
            if (!byId.has(c.id)) return send(res, 400, { error: `Unknown block ${c.id}.` });
            // The new content must stay inline text: no new blocks, scripts or editor markup.
            if (/<\/?(p|li|ul|ol|h\d|div|section|script|style|summary|details)\b|data-edit-id|contenteditable/i.test(c.html)) {
              return send(res, 400, { error: `Block ${c.id} contains markup the editor does not allow.` });
            }
          }
          let out = html;
          for (const c of changes) {
            const b = byId.get(c.id)!;
            out = out.slice(0, b.start) + c.html + out.slice(b.end);
          }
          if (findBlocks(out).length !== blocks.length) {
            return send(res, 400, { error: "That edit would change the page structure, so it was not saved." });
          }
          writeFileSync(file, out);
          server.config.logger.info(`[text-editor] saved ${changes.length} block(s) to index.html`, { timestamp: true });
          return send(res, 200, { rev: rev(out), saved: changes.length });
        } catch (e) {
          return send(res, 500, { error: String(e) });
        }
      });
    },
  };
}
