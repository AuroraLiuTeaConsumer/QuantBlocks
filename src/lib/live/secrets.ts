/**
 * Encryption for exchange credentials at rest (AES-256-GCM).
 *
 * The key comes from LIVE_SECRETS_KEY (32 bytes, base64 or hex). Losing the
 * key makes stored credentials unreadable; they must then be re-entered.
 * Decryption happens only in the live worker and the account check route.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { VenueCredentials } from "./types";

export type SecretEnvelope = { v: 1; iv: string; tag: string; data: string };

export function loadSecretsKey(raw = process.env.LIVE_SECRETS_KEY): Buffer {
  if (!raw) throw new Error("LIVE_SECRETS_KEY is not set. Generate one with: openssl rand -base64 32");
  const trimmed = raw.trim();
  const key = /^[0-9a-fA-F]{64}$/.test(trimmed) ? Buffer.from(trimmed, "hex") : Buffer.from(trimmed, "base64");
  if (key.length !== 32) throw new Error("LIVE_SECRETS_KEY must decode to exactly 32 bytes.");
  return key;
}

export function encryptCredentials(creds: VenueCredentials, key: Buffer = loadSecretsKey()): SecretEnvelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(creds), "utf8"), cipher.final()]);
  return { v: 1, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
}

export function decryptCredentials(envelope: unknown, key: Buffer = loadSecretsKey()): VenueCredentials {
  const e = envelope as Partial<SecretEnvelope> | null;
  if (!e || e.v !== 1 || !e.iv || !e.tag || !e.data) throw new Error("Stored credentials are malformed.");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(e.iv, "base64"));
  decipher.setAuthTag(Buffer.from(e.tag, "base64"));
  try {
    const plain = Buffer.concat([decipher.update(Buffer.from(e.data, "base64")), decipher.final()]).toString("utf8");
    return JSON.parse(plain) as VenueCredentials;
  } catch {
    throw new Error("Stored credentials could not be decrypted. Was LIVE_SECRETS_KEY changed?");
  }
}
