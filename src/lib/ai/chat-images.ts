/**
 * Images in AI chats: what a message may carry, and how much of a chat's
 * image history goes back to the model.
 *
 * The browser shrinks images before sending (long edge ≤ 1568 px, the size
 * the model reads at full detail), so each is usually well under 1 MB.
 * Only the images of the two most recent image-carrying user messages are
 * sent again with each request; earlier ones are replaced by a short note,
 * which keeps a long chat's request size bounded.
 */
import { z } from "zod";

export const CHAT_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export const MAX_CHAT_IMAGES = 4;
/** The model accepts up to 5 MB per image; base64 is 4/3 of that. */
const MAX_IMAGE_BASE64 = Math.floor((5 * 1024 * 1024 * 4) / 3);
const RECENT_IMAGE_MESSAGES = 2;

export const chatImageSchema = z.object({
  mediaType: z.enum(CHAT_IMAGE_TYPES),
  data: z.string().min(16).max(MAX_IMAGE_BASE64, "Each image must be under 5 MB.").regex(/^[A-Za-z0-9+/]+={0,2}$/, "Image data must be base64."),
}).strict();
export type ChatImage = z.infer<typeof chatImageSchema>;

/** Images stored on a turn (anything malformed is left out). */
export function storedImages(raw: unknown): ChatImage[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((x) => { const p = chatImageSchema.safeParse(x); return p.success ? [p.data] : []; });
}

export type BuilderChatMessage = { role: "user" | "assistant"; content: string; images?: ChatImage[] };

/** A chat's history plus the new message, with images kept only on the most recent image messages. */
export function chatMessages(
  history: Array<{ content: string; reply: string | null; attachments: unknown }>,
  current: { content: string; attachments: unknown },
): BuilderChatMessage[] {
  const users = [...history.map((t) => ({ content: t.content, attachments: t.attachments })), current];
  let keep = RECENT_IMAGE_MESSAGES;
  const withImages = new Set<number>();
  for (let i = users.length - 1; i >= 0 && keep > 0; i--) if (storedImages(users[i].attachments).length) { withImages.add(i); keep--; }
  const user = (i: number): BuilderChatMessage => {
    const images = storedImages(users[i].attachments);
    if (!images.length) return { role: "user", content: users[i].content };
    if (withImages.has(i)) return { role: "user", content: users[i].content, images };
    return { role: "user", content: `${users[i].content}\n[${images.length} image${images.length === 1 ? "" : "s"} attached earlier; no longer shown]` };
  };
  return [
    ...history.flatMap((t, i) => [user(i), ...(t.reply ? [{ role: "assistant" as const, content: t.reply }] : [])]),
    user(users.length - 1),
  ];
}
