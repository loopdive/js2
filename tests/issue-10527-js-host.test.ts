// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildCompiledImports } from "../src/runtime.js";
import { compileProgram } from "../website/playground/compile-program.js";
import { instantiateStandalone } from "../website/playground/standalone-embedder.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

const add = "function add(a,b) { return a+b; } console.log(add(3,4));";

for (const target of ["standalone", "linear"] as const) {
  const options = { target, deferTopLevelInit: true, libraryLink: "static", emitWat: true } as const;
  const editor = async (source: string) => {
    await yieldToRpc();
    const result = await compileProgram({ "main.ts": source }, "main.ts", options);
    expect(result.errors).toEqual([]);
    expect(result.capabilityProviderDiagnostics ?? []).toEqual([]);
    return result;
  };
  it(
    target + " sends a numeric expression straight to the console once",
    async () => {
      const result = await editor(add);
      expect(result.imports.map((i) => i.name)).toEqual(["Console_logNumber"]);
      expect(result.wat).not.toMatch(/native-realm:|__stdout|__exn_/);
      expect(result.wat).toMatch(/\(export "__module_init" \(func \d{1,2}\)\)/);
      const lines: string[] = [];
      const instance = await instantiateStandalone(result, { onStdout: (s) => lines.push(s) });
      (instance.exports.__module_init as Function)();
      expect(lines).toEqual(["7"]);
      expect(Object.keys(instance.exports).some((name) => name.startsWith("__js2b"))).toBe(false);
    },
    120_000,
  );

  it(
    target + " preserves numeric evaluation, negative zero and repeated text",
    async () => {
      const result = await editor('console.log(3 / 2); console.log(-0); console.log("a"); console.log("a");');
      const lines: string[] = [];
      await instantiateStandalone(result, { onStdout: (s) => lines.push(s) });
      expect(lines).toEqual(["1.5", "-0", "a", "a"]);
      expect(result.wat?.includes("native-realm:")).toBe(false);
    },
    120_000,
  );

  it(
    target + " keeps a mounted node as an externref and propagates an uncaught error in order",
    async () => {
      const result = await editor(`
      const p=document.createElement("p");
      p.textContent="🥨";
      document.body.appendChild(p);
      console.log(document.querySelector("p").textContent);
      throw new RangeError("test");
      document.body.textContent="unreachable";
    `);
      expect(result.wat).toContain("externref");
      expect(result.wat).not.toMatch(/native-realm:|__page_exchange|__exn_/);
      const { window } = new JSDOM("<p>outside</p><section></section>");
      try {
        const page = window.document.querySelector("section")!;
        const lines: string[] = [];
        await expect(instantiateStandalone(result, { page, onStdout: (s) => lines.push(s) })).rejects.toMatchObject({
          name: "RangeError",
          message: "test",
        });
        expect(lines).toEqual(["🥨"]);
        expect(page.innerHTML).toBe("<p>🥨</p>");
        expect(window.document.querySelector("p")!.textContent).toBe("outside");
      } finally {
        window.close();
      }
    },
    120_000,
  );

  it(
    target + " applies the same mount checks to an optimized startup",
    async () => {
      await yieldToRpc();
      const result = await compile(
        'document.getElementById("panel").textContent="ok"; document.querySelector("main p").textContent="no";',
        { target, jsHost: true, optimize: 3 },
      );
      expect(result.errors).toEqual([]);
      const { window } = new JSDOM("<main><p>outside</p><section><p id=panel></p></section></main>");
      try {
        const domRoot = window.document.querySelector("section")!;
        const imports = buildCompiledImports(result, undefined, { domRoot });
        await expect(
          WebAssembly.instantiate(result.binary as BufferSource, imports as unknown as WebAssembly.Imports),
        ).rejects.toThrow("Outside the granted DOM operations");
        expect(domRoot.textContent).toBe("ok");
        expect(window.document.querySelector("p")!.textContent).toBe("outside");
      } finally {
        window.close();
      }
    },
    120_000,
  );

  it(
    target + " calls a zero-argument procedure again with fresh DOM references",
    async () => {
      const result = await editor(
        'export function main(){const p=document.createElement("p");p.textContent="a";document.body.appendChild(p);}',
      );
      expect(result.hasMain).toBe(true);
      expect(result.wat?.includes("native-realm:")).toBe(false);
      const { window } = new JSDOM("<section></section>");
      try {
        const page = window.document.querySelector("section")!;
        const instance = await instantiateStandalone(result, { page });
        expect(page.innerHTML).toBe("");
        (instance.exports.main as Function)();
        (instance.exports.main as Function)();
        expect(page.innerHTML).toBe("<p>a</p><p>a</p>");
      } finally {
        window.close();
      }
    },
    120_000,
  );

  it(
    target + " honors reassigned methods and a JS catch",
    async () => {
      const r = await editor(
        'const print=console.log; console.log=()=>print("changed"); try { throw new Error("x") } catch { console.log(7); }',
      );
      expect(r.imports.some((i) => i.intent.type === "js_host")).toBe(false);
      const lines: string[] = [];
      await instantiateStandalone(r, { onStdout: (s) => lines.push(s) });
      expect(lines).toEqual(["changed"]);
    },
    120_000,
  );
}
it.each(["standalone", "linear", "wasi"] as const)(
  "keeps %s portable without a JS embedder",
  async (target) => {
    await yieldToRpc();
    const result = await compile(add, { target, jsHost: target === "wasi" });
    expect(result.success).toBe(true);
    expect(result.imports.some((i) => i.intent.type === "js_host")).toBe(false);
  },
  120_000,
);
