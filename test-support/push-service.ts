/**
 * The two ends of a push, for the suites that send one: a browser that
 * decrypts what it receives with its own keys, by RFC 8291 and not by the
 * library that encrypted it, and a push service on this machine.
 */
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { onTestFinished } from "vitest";

import { deviceId } from "../push/store";
import type { Fetch } from "../reporter/types";
import { scratchDir } from "./test-scratch";

/** A browser's side of a subscription: it holds the private key. */
export function browser(label: string, endpoint = `https://fcm.googleapis.com/fcm/send/${label}:planted-endpoint-secret`) {
  const pair = createECDH("prime256v1");
  pair.generateKeys();
  const auth = randomBytes(16);
  const keys = { p256dh: pair.getPublicKey("base64url"), auth: auth.toString("base64url") };
  return {
    id: deviceId(endpoint),
    endpoint,
    keys,
    input: { endpoint, keys, name: label, origin: "https://fresnel.example" },
    /** RFC 8291 over RFC 8188: one aes128gcm record. */
    decrypt(body: Buffer): string {
      const salt = body.subarray(0, 16);
      const sender = body.subarray(21, 21 + body[20]!);
      const sealed = body.subarray(21 + body[20]!);
      const derive = (ikm: Buffer, from: Buffer, info: Buffer | string, length: number) => Buffer.from(hkdfSync("sha256", ikm, from, info, length));
      const ikm = derive(pair.computeSecret(sender), auth, Buffer.concat([Buffer.from("WebPush: info\0"), pair.getPublicKey(), sender]), 32);
      const cipher = createDecipheriv("aes-128-gcm", derive(ikm, salt, "Content-Encoding: aes128gcm\0", 16), derive(ikm, salt, "Content-Encoding: nonce\0", 12));
      cipher.setAuthTag(sealed.subarray(-16));
      const plain = Buffer.concat([cipher.update(sealed.subarray(0, -16)), cipher.final()]);
      return plain.subarray(0, plain.lastIndexOf(2)).toString("utf8");
    },
  };
}
export type Browser = ReturnType<typeof browser>;

interface Received {
  url: string;
  headers: IncomingMessage["headers"];
  body: Buffer;
}

/** A push service on this machine. `answers` gives a device's status by its name, null for no answer at all; 201 for the rest. */
export async function pushService(answers: Record<string, number | null> = {}) {
  const received: Received[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({ url: request.url!, headers: request.headers, body: Buffer.concat(chunks) });
      const label = Object.keys(answers).find((name) => request.url!.includes(`/${name}:`));
      const status = label === undefined ? 201 : answers[label]!;
      if (status === null) return;
      // The body quotes the address, as a real service's may.
      response.writeHead(status, status === 302 ? { Location: "/redirected" } : {}).end(`about ${request.url}`);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const fetcher: Fetch = (url, init) => fetch(url.replace(/^https:\/\/[^/]+/, origin), init);
  return { origin, received, fetcher };
}

/**
 * A file for `bun --preload` that sends the process's requests to the push
 * service at `FAKE_PUSH`. Bun runs the real thing: its crypto and its fetch,
 * with only the host swapped.
 */
export function fetchPreload(): string {
  const preload = join(scratchDir("push-preload-"), "fetch.ts");
  writeFileSync(
    preload,
    `const real = globalThis.fetch;
globalThis.fetch = ((url: string, init: RequestInit) => real(url.replace(/^https:\\/\\/[^/]+/, process.env.FAKE_PUSH!), init)) as typeof fetch;
`,
  );
  return preload;
}
