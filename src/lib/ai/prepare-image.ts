/**
 * Browser side: turn a picked, pasted or dropped image into what the chat
 * sends. Images are scaled so the long edge is at most 1568 px (what the
 * model reads at full detail; larger only costs time and tokens) and
 * re-encoded as JPEG when that makes them smaller. PNG screenshots that
 * are already small are kept as they are, so chart text stays crisp.
 */
export type PreparedImage = { mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; data: string; preview: string; name: string };

const MAX_EDGE = 1568;
const KEEP_BYTES = 900_000;
const ACCEPTED = ["image/png", "image/jpeg", "image/gif", "image/webp"];

export class ImageInputError extends Error {}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(new ImageInputError("Couldn't read the image."));
    r.readAsDataURL(blob);
  });
}

export async function prepareImage(file: File): Promise<PreparedImage> {
  if (!ACCEPTED.includes(file.type)) throw new ImageInputError(`${file.name || "This file"} isn't a PNG, JPEG, GIF or WebP image.`);
  if (file.size > 30 * 1024 * 1024) throw new ImageInputError(`${file.name || "The image"} is larger than 30 MB.`);
  const bitmap = await createImageBitmap(file).catch(() => { throw new ImageInputError(`${file.name || "The image"} couldn't be opened.`); });
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const name = file.name || "image";
  // Small enough as it is (GIFs keep their animation this way too).
  if (scale === 1 && file.size <= KEEP_BYTES) {
    bitmap.close();
    const data = await toBase64(file);
    return { mediaType: file.type as PreparedImage["mediaType"], data, preview: `data:${file.type};base64,${data}`, name };
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new ImageInputError("Couldn't process the image.");
  ctx.fillStyle = "#fff"; // JPEG has no transparency
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const png = file.type === "image/png" ? await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png")) : null;
  const blob = png && png.size <= KEEP_BYTES ? png : await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.88));
  if (!blob) throw new ImageInputError("Couldn't process the image.");
  const data = await toBase64(blob);
  const mediaType = blob.type === "image/png" ? "image/png" : "image/jpeg";
  return { mediaType, data, preview: `data:${mediaType};base64,${data}`, name };
}
