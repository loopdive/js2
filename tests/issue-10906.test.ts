// #10906 — the website names what each backend needs to run. The compiled modules have to agree with it.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { JSDOM } from "jsdom";
import { afterAll, describe, expect, it, vi } from "vitest";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";

const SOURCE = `export function run(x) {
  try {
    if (x > 1) throw new Error("large");
    return [1, 2, 3].map((y) => y + x).join();
  } catch (error) {
    return error.message;
  }
}`;
const WASM_OPT = join(dirname(createRequire(import.meta.url).resolve("binaryen/package.json")), "bin", "wasm-opt");
const WASM_2 =
  "sign-ext mutable-globals nontrapping-float-to-int simd bulk-memory bulk-memory-opt multivalue reference-types";
const WASM_3_WITHOUT_GC = `${WASM_2} tail-call exception-handling`;

describe("#10906 — what a backend needs", () => {
  const folder = mkdtempSync(join(tmpdir(), "backend-needs-"));
  afterAll(() => {
    rmSync(folder, { recursive: true });
    vi.unstubAllGlobals();
  });

  const accepts = (file: string, features: string): boolean => {
    const enabled = features.split(" ").map((feature) => `--enable-${feature}`);
    try {
      execFileSync(process.execPath, [WASM_OPT, "--mvp-features", ...enabled, file, "-o", join(folder, "out.wasm")], {
        stdio: "pipe",
      });
      return true;
    } catch {
      return false;
    }
  };

  it.each([
    { target: "standalone", withoutGc: false },
    { target: "linear", withoutGc: true },
  ] as const)("$target runs on WebAssembly 3.0, without GC: $withoutGc", async ({ target, withoutGc }) => {
    const built = await compilePreparedBenchmark({ files: { "main.js": SOURCE }, entry: "main.js" }, { target });
    const file = join(folder, `${target}.wasm`);
    writeFileSync(file, built.binary);
    expect(accepts(file, `${WASM_3_WITHOUT_GC} gc`)).toBe(true);
    expect(accepts(file, WASM_3_WITHOUT_GC)).toBe(withoutGc);
    expect(accepts(file, WASM_2)).toBe(false);
  });

  it("shows the website's names and needs in the playground", async () => {
    const { window } = new JSDOM("<nav></nav>", { url: "https://js2.test/?backend=linear" });
    for (const name of ["document", "location"] as const) vi.stubGlobal(name, window[name]);
    // The website's script attaches to `window`, which is the global object in a browser.
    vi.stubGlobal("window", globalThis);
    const { renderBackendSwitch, selectedBackend } = await import("../website/playground/backend-switch.js");
    const nav = window.document.querySelector("nav")!;
    renderBackendSwitch(nav, () => {});
    expect([...nav.querySelectorAll("button")].map(({ textContent, title }) => [textContent, title])).toEqual([
      ["WasmGC", "any Wasm 3.0 runtime"],
      ["Linear memory", "Wasm 3.0, no GC needed"],
    ]);
    expect(selectedBackend().target).toBe("linear");
  });
});
