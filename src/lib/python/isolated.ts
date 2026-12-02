import { createConnection } from "node:net";
export function isolatedJob(
  socket: string,
  job: "strategy" | "research",
  payload: string,
  timeout: number,
): Promise<string> {
  const limit = 64 * 1024 * 1024;
  const bytes = Buffer.byteLength(payload);
  if (bytes > limit) return Promise.reject(new Error("Python job exceeds the 64 MiB input limit"));
  return new Promise((resolve, reject) => {
    const client = createConnection(socket);
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => client.destroy(new Error("Python job timed out")), timeout);
    client.on("connect", () => client.end(job + " " + bytes + "\n" + payload));
    client.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) client.destroy(new Error("Python output exceeds limit"));
      else chunks.push(chunk);
    });
    client.on("error", reject);
    client.on("close", () => {
      clearTimeout(timer);
      if (!size) reject(new Error("Isolated Python job failed or exceeded its resource limits"));
      else resolve(Buffer.concat(chunks).toString());
    });
  });
}
