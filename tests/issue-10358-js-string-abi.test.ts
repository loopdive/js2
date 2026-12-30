// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildCompiledImports, instantiateWasm, wrapCompiledExports } from "../src/runtime.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

for (const target of ["standalone", "linear"] as const) {
  it(
    target + " exchanges JS strings directly or inside ordinary values",
    async () => {
      await yieldToRpc();
      const result = await compile(
        `
      export function combine(a:string,n:number,b:string):string {return a+n+b;}
      export function size(a:string):number {return a.length;}
      export function shortened(a:string):string{return a.slice(1,-1);}
      export function test(a:string):boolean {return a==="ok";}
      export function format(n:number):string {return "n="+n;}
      export function same(a:any){return a;}
      export function big(a:string){return BigInt(a)+1n;}
      export function optional(a:string="fallback"){return a;}
      export function fail(a:string){throw new TypeError(a);}
    `,
        { fileName: "strings.ts", target, jsStringBuiltins: true, ir: true },
      );
      expect(result.errors).toEqual([]);
      const h = buildCompiledImports(result);
      const { instance } = await instantiateWasm(result.binary, h.env);
      h.setInstance(instance);
      const raw = instance.exports as Record<string, any>;
      const api = wrapCompiledExports(result, instance);
      expect(raw.__js2b_mailbox).toBeUndefined();
      expect(raw.__js2b_text_pack).toBeUndefined();
      expect(raw.__js2b_memory).toBeUndefined();
      expect(result.capabilityRequirements).toEqual([]);
      expect(
        WebAssembly.Module.imports(new WebAssembly.Module(result.binary as BufferSource)).map((row) => [
          row.module,
          row.name,
        ]),
      ).toEqual(["intoCharCodeArray", "fromCharCodeArray", "length"].map((name) => ["wasm:js-string", name]));
      for (const text of ["", "\u0000\uFEFF", "\ud800a\udc00😃", "ä💡".repeat(8192)]) {
        expect(raw.combine(text, 7, "suffix")).toBe(text + "7suffix");
        expect(raw.size(text)).toBe(text.length);
        expect(api.combine("α", 1, text)).toBe("α1" + text);
        expect(api.same({ [text]: [text, "other"] })).toEqual({ [text]: [text, "other"] });
      }
      expect(api.shortened("x" + "Ä🍏".repeat(24000) + "y")).toBe("Ä🍏".repeat(24000));
      expect(api.shortened("xaay")).toBe("aa");
      expect(raw.format(13)).toBe("n=13");
      expect(api.test("ok")).toBe(true);
      expect(api.test("no")).toBe(false);
      expect(api.optional()).toBe("fallback");
      expect(api.optional("")).toBe("");
      expect(api.same(1234567890123456789n)).toBe(1234567890123456789n);
      expect(() => api.fail("thrown")).toThrow("thrown");
      expect(() => raw.combine("valid", 1, {})).toThrow();
      expect(raw.combine("a", 2, "b")).toBe("a2b");
    },
    180000,
  );

  it(
    target + " returns console text and error messages as whole JS strings",
    async () => {
      await yieldToRpc();
      const result = await compile(
        `export function show(n:number):number{
          if (n < 0) throw new TypeError("Fehler 💡");
          console.log("Hallo 💡", n);
          return n;
        }`,
        { fileName: "output.ts", target, jsStringBuiltins: true, ir: true, optimize: 3 },
      );
      expect(result.errors).toEqual([]);
      const h = buildCompiledImports(result);
      const { instance } = await instantiateWasm(result.binary, h.env);
      h.setInstance(instance);
      const raw = instance.exports;
      expect(typeof raw.__js2b_stdout_text).toBe("function");
      expect(typeof raw.__js2b_exception_text).toBe("function");
      const lines: string[] = [];
      const api = wrapCompiledExports(
        result,
        {
          ...raw,
          __stdout_char: () => {
            throw new Error("unexpected per-unit read");
          },
          __exn_render_char: () => {
            throw new Error("unexpected per-unit read");
          },
        },
        { print: (line) => lines.push(line) },
      );
      expect(api.show(1)).toBe(1);
      expect(() => api.show(-1)).toThrow("Fehler 💡");
      expect(api.show(2)).toBe(2);
      expect(lines).toEqual(["Hallo 💡 1", "Hallo 💡 2"]);
    },
    180000,
  );

  it(
    target + " carries page strings during start, callbacks, exceptions and reentry",
    async () => {
      await yieldToRpc();
      const result = await compile(
        `
      const ready=indexedDB.open("start");
      export function invoke(a:string){return indexedDB.open(a);}
      export function start(){return ready;}
      export function join(a:string,b:string):string{return a+b;}
      export function recover(){try{indexedDB.open("fail");}catch(e){return e.message;}return "miss";}
    `,
        { fileName: "page.ts", target, jsStringBuiltins: true, platform: "web", ir: true, optimize: 3 },
      );
      expect(result.errors.filter((e) => e.severity === "error")).toEqual([]);
      expect(result.capabilityProviderDiagnostics ?? []).toEqual([]);
      const seen: string[] = [];
      let api: Record<string, any>;
      const h = buildCompiledImports(result, undefined, {
        pageAccess: "trusted",
        pageGlobals: {
          indexedDB: {
            open(value: string) {
              seen.push(value);
              if (value === "outer") return api.join("before ", api.invoke("inner"));
              if (value === "fail") throw new Error("host failure");
              return value + "!";
            },
          },
        },
      });
      const transfers: (string | null)[] = [];
      const transfer = h.env.__page_text!;
      h.env.__page_text = (s: string | null) => {
        transfers.push(s);
        return transfer(s);
      };
      const { instance } = await instantiateWasm(result.binary, h.env);
      h.setInstance(instance);
      api = wrapCompiledExports(result, instance);
      expect(api.start()).toBe("start!");
      expect(api.invoke("outer")).toBe("before inner!");
      expect(api.recover()).toBe("host failure");
      const text = "😃\ud800".repeat(1024);
      for (const s of ["", "__proto__", "__proto__", text]) expect(api.invoke(s)).toBe(s + "!");
      expect(seen).toEqual(["start", "outer", "inner", "fail", "", "__proto__", "__proto__", text]);
      expect(transfers.filter((t) => t === text)).toHaveLength(1);
      expect(transfers).toContain(null);
    },
    180000,
  );
}
