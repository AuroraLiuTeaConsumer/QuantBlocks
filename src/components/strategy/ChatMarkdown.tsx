"use client";

/**
 * The small Markdown subset AI replies use: paragraphs, headings, bullet and
 * numbered lists, code blocks, **bold**, *italic* and `code`. Rendered as
 * React elements (no HTML injection), so model text can't add markup.
 */
import type { ReactNode } from "react";

type Block =
  | { kind: "p"; text: string }
  | { kind: "h"; level: number; text: string }
  | { kind: "ul" | "ol"; items: string[] }
  | { kind: "code"; text: string };

function blocks(src: string): Block[] {
  const out: Block[] = [];
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  const flush = () => { if (para.length) { out.push({ kind: "p", text: para.join("\n") }); para = []; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line.trim())) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !/^```/.test(lines[i].trim()); i++) body.push(lines[i]);
      out.push({ kind: "code", text: body.join("\n") });
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { flush(); out.push({ kind: "h", level: h[1].length, text: h[2] }); continue; }
    const li = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/.exec(line);
    if (li) {
      flush();
      const kind = li[1] ? "ol" : "ul";
      const prev = out.at(-1);
      if (prev && prev.kind === kind) prev.items.push(li[2]);
      else out.push({ kind, items: [li[2]] });
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    // A line right after a list item that is indented continues it.
    const prev = out.at(-1);
    if (!para.length && prev && (prev.kind === "ul" || prev.kind === "ol") && /^\s{2,}\S/.test(line)) { prev.items[prev.items.length - 1] += " " + line.trim(); continue; }
    para.push(line);
  }
  flush();
  return out;
}

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\s][^*\n]*\*)/g;
  let last = 0;
  let n = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    const k = `${key}-${n++}`;
    if (t.startsWith("`")) out.push(<code key={k} className="rounded bg-surface-alt px-1 py-px font-code text-[0.92em]">{t.slice(1, -1)}</code>);
    else if (t.startsWith("**") || t.startsWith("__")) out.push(<strong key={k} className="font-semibold text-ink-1">{t.slice(2, -2)}</strong>);
    else out.push(<em key={k}>{t.slice(1, -1)}</em>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function ChatMarkdown({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-2 leading-[1.55]">
      {blocks(text).map((b, i) => {
        const k = String(i);
        switch (b.kind) {
          case "h": return <p key={k} className="font-semibold text-ink-1">{inline(b.text, k)}</p>;
          case "code": return <pre key={k} className="overflow-x-auto rounded-lg bg-surface-alt p-2.5 font-code text-[11.5px] leading-[1.5] text-ink-1">{b.text}</pre>;
          case "ul": return <ul key={k} className="ml-4 list-disc space-y-0.5 marker:text-ink-3">{b.items.map((it, j) => <li key={j}>{inline(it, `${k}-${j}`)}</li>)}</ul>;
          case "ol": return <ol key={k} className="ml-4 list-decimal space-y-0.5 marker:text-ink-3">{b.items.map((it, j) => <li key={j}>{inline(it, `${k}-${j}`)}</li>)}</ol>;
          default: return <p key={k} className="whitespace-pre-wrap">{inline(b.text, k)}</p>;
        }
      })}
    </div>
  );
}
