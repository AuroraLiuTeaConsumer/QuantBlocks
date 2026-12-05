/** A short chat title from its first message: the first line, cut at a word near 48 characters. */
export function chatTitle(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (!line) return "New chat";
  if (line.length <= 48) return line;
  const cut = line.slice(0, 48);
  const space = cut.lastIndexOf(" ");
  return (space > 24 ? cut.slice(0, space) : cut).replace(/[\s,.;:，。；：]+$/, "") + "…";
}
