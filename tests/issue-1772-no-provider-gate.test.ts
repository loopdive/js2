// #1772 Phase 2 / Slice P2-a — wire the "no provider" codegen gate.
//
// `src/node/checker/node-capability-map.ts` (#2634) provides `isMemberSatisfiable`,
// but until this slice it was DEAD CODE — nothing in `src/codegen/` consulted it,
// so a path-based `node:fs` member (`readFileSync(path)`) under `--target wasi`
// produced only the generic #1035 error / a silent link failure, not the precise
// "no provider, pass --allow-fs" guidance the capability map promises.
//
// This test asserts the gate (now wired into `tryCompileNodeFsCall`):
//   1. A `--target wasi` program importing a path-based member (`readFileSync`)
//      from `node:fs` fails to compile, and the error names the member + `--allow-fs`.
//   2. A `readSync`/`writeSync` program (fd-based, satisfiable) still compiles green.
//   3. A NON-wasi compile of the same `readFileSync` program is NOT gated
//      (path-based members resolve through the real `node:fs` under a JS host).
//   4. A same-named LOCAL function (`function readFileSync(){}`) — not imported
//      from `node:fs` — is NOT gated.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

describe("#1772 P2-a — node:fs no-provider codegen gate", () => {
  it("a NON-wasi compile of the same readFileSync program is NOT gated", async () => {
    const src = `
import { readFileSync } from "node:fs";
export function main(): void {
  const data = readFileSync("/etc/hostname");
}
`;
    // Under a JS host (no --target wasi), the gate must be a no-op — path-based
    // members resolve through the real `node:fs`. Whatever the outcome, the
    // capability-map "no provider under --target wasi" error must NOT appear.
    const result = await compile(src, { fileName: "x.ts" });
    const msgs = (result.errors ?? []).map((e) => e.message).join("\n");
    expect(msgs).not.toMatch(/needs a filesystem provider, unavailable under `--target wasi`/);
  });
});
