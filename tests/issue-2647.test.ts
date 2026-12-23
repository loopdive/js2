// #2647 (P2-a.0) — the #1772 no-provider capability gate for `node:fs`.
//
// #2647 threaded `--allow-fs` into the gate so the JS-host filesystem provider
// made a path-based member satisfiable. That provider left main with the JS host
// mode (#8057), so under `--target wasi` a path-based member (`readFileSync(path)`)
// always gets the precise #1772 "no provider" error, while fd-based
// `readSync`/`writeSync` stay satisfiable.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const NO_PROVIDER_RE = /needs a filesystem provider, unavailable under `--target wasi`/;

const readFileSyncSrc = `
import { readFileSync } from "node:fs";
export function main(): void {
  const data = readFileSync("/etc/hostname");
}
`;

describe("#2647 — the node:fs no-provider gate", () => {
  it("a path-based member gets the #1772 no-provider error under --target wasi", async () => {
    const result = await compile(readFileSyncSrc, {
      fileName: "x.ts",
      target: "wasi",
      link: ["node:fs"],
    });
    expect(result.success).toBe(false);
    const msgs = (result.errors ?? []).map((e) => e.message).join("\n");
    expect(msgs).toMatch(NO_PROVIDER_RE);
    expect(msgs).toMatch(/readFileSync/);
  });

  it("fd-based readSync/writeSync compile green", async () => {
    const src = `
import { readSync, writeSync } from "node:fs";
export function main(): void {
  const buf = new Uint8Array(4);
  const r = readSync(0, buf, { offset: 0, length: 4 });
  let n = 0;
  while (n < r) { const w = writeSync(1, buf, n); if (w <= 0) break; n = n + w; }
}
`;
    const result = await compile(src, { fileName: "x.ts", target: "wasi", link: ["node:fs"] });
    expect(result.success).toBe(true);
  });
});
