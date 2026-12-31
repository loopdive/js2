// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it, expect } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { planIntl } from "../src/ir-option/direct-intl.js";
import { compile } from "../src/index.js";
import { buildCompiledImports, instantiateWasm, wrapCompiledExports } from "../src/runtime.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";
import { INTL_IMPORTS } from "../src/shared/contracts/direct-intl.js";

const source = `
const decimal=new Intl.NumberFormat("de-DE");
const cash=new Intl.NumberFormat(["de-DE"], {style:"currency",currency:"EUR"});
const date=new Intl.DateTimeFormat("de-DE",{timeZone:"UTC",year:"numeric",month:"2-digit",day:"2-digit"});
const cmp=new Intl.Collator("de-DE",{numeric:true});
export function number(x:number):string{return decimal.format(x);}
export function currency(x:number):string{return cash.format(x);}
export function time(x:number):string{return date.format(x);}
export function order(a:string,b:string):number{return cmp.compare(a,b);}
`;
for (const target of ["standalone", "linear"] as const) {
  it(
    target + " retains private Intl receivers across calls and isolates instances",
    async () => {
      await yieldToRpc();
      const r = await compile(source, { fileName: "test.ts", target, directIntl: true, ir: true, optimize: 3 });
      expect(r.errors.filter((e) => e.severity === "error")).toEqual([]);
      expect(r.capabilityProviderDiagnostics ?? []).toEqual([]);
      const names = WebAssembly.Module.imports(new WebAssembly.Module(r.binary as BufferSource))
        .filter((i) => i.module === "env")
        .map((i) => i.name);
      expect(names.sort()).toEqual(Object.keys(INTL_IMPORTS).sort());
      const all = new Set<object>();
      for (let i = 0; i < 2; i++) {
        const h = buildCompiledImports(r);
        const instances = new Set<object>();
        let calls = 0;
        for (const name of names) {
          const bound = h.env[name]!;
          h.env[name] = (...args: unknown[]) => {
            if (name.endsWith("_format") || name.endsWith("_compare")) {
              expect(instances.has(args[0] as object)).toBe(true);
              calls++;
              return bound(...args);
            }
            const receiver = bound(...args);
            expect(all.has(receiver)).toBe(false);
            all.add(receiver);
            instances.add(receiver);
            return receiver;
          };
        }
        const { instance } = await instantiateWasm(r.binary, h.env);
        h.setInstance(instance);
        const api = wrapCompiledExports(r, instance);
        expect(instances.size).toBe(4);
        const nf = new Intl.NumberFormat("de-DE");
        const currency = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });
        for (const n of [0, -0, NaN, Infinity, -1234.56]) {
          expect(api.number(n)).toEqual(nf.format(n));
          expect(api.currency(n)).toEqual(currency.format(n));
        }
        expect(api.time(1704067200000)).toEqual("01.01.2024");
        expect(() => api.time(NaN)).toThrow(RangeError);
        const cmp = new Intl.Collator("de-DE", { numeric: true });
        for (const [a, b] of [
          ["a2", "a10"],
          ["Öl", "Brot"],
          ["", ""],
          ["💡", "\ud800"],
        ] as const) {
          expect(api.order(a, b)).toBe(cmp.compare(a, b));
        }
        expect(calls).toBe(16);
        expect(instances.size).toBe(4);
      }
    },
    180000,
  );
}

it("specializes direct calls only when the receiver and configuration are private", () => {
  const plan = (text: string) =>
    planIntl(analyzeMultiSource({ "test.ts": text }, "test.ts", undefined, { skipSemanticDiagnostics: true }));
  const init = 'const f=new Intl.NumberFormat("de-DE");';
  expect(plan(init + "f.format(3);")?.kinds).toEqual(["NumberFormat"]);
  for (const text of [
    init + "const escaped=f;f.format(3);",
    init + "const format=f.format;format(3);",
    init + "f.format(3n);",
    init + "try{f.format(3);}catch{}",
    'const lang="de-DE";const f=new Intl.NumberFormat(lang);f.format(3);',
    'const f=new Intl.NumberFormat("de-DE",{get style(){return "decimal";}});f.format(3);',
    "const Intl={NumberFormat:class {format(n:number){return n}}};" + init + "f.format(3);",
  ])
    expect(plan(text), text).toBeUndefined();
}, 60000);

it("uses the internal library for resolvedOptions", async () => {
  await yieldToRpc();
  const r = await compile(
    'const f=new Intl.NumberFormat("de-DE");export function run(){return f.resolvedOptions().locale;}',
    { fileName: "test.ts", target: "standalone", ir: true, directIntl: true },
  );
  expect(r.success).toBe(true);
  expect(r.imports.some((row) => row.intent.type === "direct_intl")).toBe(false);
  const host = buildCompiledImports(r);
  const { instance } = await instantiateWasm(r.binary, host.env);
  host.setInstance(instance);
  expect(wrapCompiledExports(r, instance).run()).toMatch(/^de/);
}, 180000);
