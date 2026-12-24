// The compiled part of the Worker. It reads the request as JSON from fd 0 and
// writes the response as JSON to fd 1. Nothing in it is Cloudflare-specific:
// the same .wasm file runs on Wasmtime with the request piped in.
import { readSync } from "node:fs";

function readAll(): string {
  const chunk = new Uint8Array(4096);
  const decoder = new TextDecoder();
  let text = "";
  let n = 0;
  while ((n = readSync(0, chunk, 0, chunk.length, null)) > 0) {
    text += decoder.decode(chunk.subarray(0, n), { stream: true });
  }
  return text;
}

function respond(status: number, body: string): void {
  process.stdout.write(JSON.stringify({ status, body }));
}

const request = JSON.parse(readAll());

if (request.method === "POST" && request.path === "/discount") {
  const cart = JSON.parse(request.body);
  // `any`, not an interface: parsed JSON read through a declared type gives wrong results today (#8916).
  const discounts = cart.lines.filter((line: any) => line.qty > 2).map((line: any) => ({ id: line.id, percent: 10 }));
  respond(200, JSON.stringify({ discounts }));
} else {
  respond(404, JSON.stringify({ error: "no route for " + request.path }));
}
