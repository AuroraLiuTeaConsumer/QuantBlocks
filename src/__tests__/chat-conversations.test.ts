import { describe, expect, it } from "vitest";
import { chatMessages, chatImageSchema, storedImages } from "@/lib/ai/chat-images";
import { chatTitle } from "@/lib/ai/chat-title";

const img = { mediaType: "image/png" as const, data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB" };

describe("chat images", () => {
  it("validates what a message may carry", () => {
    expect(chatImageSchema.safeParse(img).success).toBe(true);
    expect(chatImageSchema.safeParse({ ...img, mediaType: "image/svg+xml" }).success).toBe(false);
    expect(chatImageSchema.safeParse({ ...img, data: "not base64!" }).success).toBe(false);
    expect(storedImages([img, { bogus: 1 }])).toEqual([img]);
  });

  it("re-sends images only for the two most recent image messages", () => {
    const history = [
      { content: "a", reply: "ra", attachments: [img] },
      { content: "b", reply: "rb", attachments: [img, img] },
      { content: "c", reply: null, attachments: null },
    ];
    const msgs = chatMessages(history, { content: "d", attachments: [img] });
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user", "user"]);
    expect(msgs[0]).toEqual({ role: "user", content: "a\n[1 image attached earlier; no longer shown]" });
    expect(msgs[2].images).toHaveLength(2);
    expect(msgs[4]).toEqual({ role: "user", content: "c" });
    expect(msgs[5].images).toHaveLength(1);
  });
});

describe("chat titles", () => {
  it("uses the first message, shortened at a word", () => {
    expect(chatTitle("Why did it lose in March?")).toBe("Why did it lose in March?");
    expect(chatTitle("  ")).toBe("New chat");
    const t = chatTitle("Compare the in-sample and out-of-sample drawdowns and explain the worst month in detail");
    expect(t.length).toBeLessThanOrEqual(49);
    expect(t.endsWith("…")).toBe(true);
  });
});
