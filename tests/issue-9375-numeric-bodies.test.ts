// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, expect, it } from "vitest";
import { useFunctionStore, type FunctionStore } from "../src/ir/function-objects/function-stage.js";
import { loweringTrace } from "../src/ir/lowering/lowering-trace.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { prepareIrProgramSources } from "../src/ir/prepared-program/program-source.js";
import { sourceInput } from "./helpers/typed-program-fixtures.js";

const checking = preparedValidationEnabled();
afterEach(() => {
  useFunctionStore(undefined);
  setPreparedValidation(checking);
});

function cache(validate = false) {
  setPreparedValidation(validate);
  const saved = new Map<string, Uint8Array>();
  const decoder = new TextDecoder();
  const hits: string[] = [];
  const store: FunctionStore = {
    read(bytes) {
      const key = decoder.decode(bytes);
      const answer = saved.get(key);
      if (answer) hits.push(key);
      return answer;
    },
    write(bytes, answer) {
      const key = decoder.decode(bytes);
      if (key.startsWith("numeric-body-v1:") || key.startsWith("numeric-init-v1:")) saved.set(key, answer);
    },
  };
  useFunctionStore(store);
  return { saved, hits, store };
}

function bodies(files: Record<string, string>) {
  const input = sourceInput(files);
  const result = prepareIrProgramSources({ ...input, policy: { ...input.policy, stringConst: { storage: "native" } } });
  if (result.kind !== "prepared") throw new Error(result.detail);
  return result.ir.functions;
}

const single = (expression: string) => ({
  "./entry.ts": `export function main(x:number,y:number){return ${expression}}`,
});

it("distinguishes literals, operators, parameter order and grouping", () => {
  const { hits, saved } = cache();
  for (const expr of ["x+y*2", "y+x*2", "(x+y)*2", "x+y/2", "x+y*3"]) bodies(single(expr));
  expect(saved.size).toBe(5);
  hits.length = 0;
  bodies(single("x+y*2"));
  expect(hits.length).toBeGreaterThan(0);
});

it.each([false, true])(
  "rebinds each nested call and repeated global read after moving a unit (checking %s)",
  (validate) => {
    const { hits } = cache(validate);
    const first = {
      "./math.ts": "export function add(x:number){return x+1}",
      "./entry.ts": 'import {add} from "./math"; let a=3;export function main(x:number){return add(add(x)+a)-a}',
    };
    const changed = {
      "./other.ts": "export function sub(x:number){return x-4} export function mul(x:number){return x*5}",
      "./entry.ts":
        'import {sub,mul} from "./other"; let a=3,b=7;export function next(x:number){return mul(sub(x)+b)-a}',
    };
    bodies(first);
    hits.length = 0;
    const reused = bodies(changed);
    expect(hits.length).toBeGreaterThan(0);
    useFunctionStore(undefined);
    expect(reused).toStrictEqual(bodies(changed));
  },
);

it("keeps position observers and expressions with control flow on the ordinary path", () => {
  const { saved, hits } = cache();
  const files = single("x+y");
  bodies(files);
  expect(saved.size).toBe(1);
  hits.length = 0;
  let observed = 0;
  loweringTrace.record(() => bodies(files), {
    observe: () => {
      observed++;
    },
  });
  expect(observed).toBeGreaterThan(0);
  bodies(single("x ? x+y : y"));
  expect(hits).toHaveLength(0);
  expect(saved.size).toBe(1);
});

it("replaces a damaged answer and checks a valid but wrong one against fresh lowering", () => {
  const { saved } = cache();
  const files = single("x+y");
  const expected = bodies(files);
  const [key, answer] = [...saved][0]!;
  saved.set(key, answer.slice(1));
  expect(bodies(files)).toStrictEqual(expected);
  expect(saved.get(key)).toEqual(answer);
  bodies(single("x-y"));
  saved.set(key, [...saved.values()][1]!);
  setPreparedValidation(true);
  expect(() => bodies(files)).toThrow(/stored numeric body differs/);
});

it("rechecks a global read when a new call precedes its initialization", () => {
  const { hits } = cache();
  const after = "let value=4; export function main(x:number){return x+value}";
  bodies({ "./entry.ts": after });
  const earlier = { "./entry.ts": "main(0);" + after };
  hits.length = 0;
  const reused = bodies(earlier);
  expect(hits.length).toBe(0);
  useFunctionStore(undefined);
  expect(reused).toStrictEqual(bodies(earlier));
});

it("shares a shape in one preparation and preserves the new owner at each use", () => {
  const { store } = cache(true);
  let looks = 0;
  useFunctionStore({
    ...store,
    read(bytes) {
      looks++;
      return store.read(bytes);
    },
  });
  const result = bodies({
    "./entry.ts": "export function a(x:number){return x+1} export function b(x:number){return x+1}",
  });
  expect(looks).toBe(1);
  const a = result.find((fn) => fn.name === "a")!;
  const b = result.find((fn) => fn.name === "b")!;
  expect(a.unitId).not.toBe(b.unitId);
  expect(a.blocks).toStrictEqual(b.blocks);
});

it.each([false, true])("rebinds values and TDZ flags on disk and in the same preparation (checking %s)", (validate) => {
  const { hits, saved } = cache(validate);
  bodies({ "./entry.ts": "let old=3,other=4; export function main(){return old+other}" });
  expect([...saved.keys()].some((key) => key.startsWith("numeric-init-v1:"))).toBe(true);
  const files = {
    "./base.ts": "let x=5,y=6; export function base(n:number){return n+x-y}",
    "./next.ts": 'import {base} from "./base";let a=7,b=8; export function next(n:number){return base(n)+a-b}',
    "./last.ts": 'import {next} from "./next";let c=9,d=10; export function last(n:number){return next(n)+c-d}',
    "./entry.ts": 'import {last} from "./last";let e=11,f=12; export function main(n:number){return last(n)+e-f}',
  };
  const shared = bodies(files);
  expect(hits.filter((key) => key.startsWith("numeric-init-v1:"))).toHaveLength(1);
  const writes = shared.flatMap((fn) =>
    fn.blocks.flatMap((b) => b.instrs.flatMap((i) => (i.kind === "global.set" ? [i.target.name] : []))),
  );
  expect(writes.sort()).toStrictEqual(
    ["x", "y", "a", "b", "c", "d", "e", "f"].flatMap((key) => [key, key + "$tdz"]).sort(),
  );
  useFunctionStore(undefined);
  setPreparedValidation(true);
  expect(shared).toStrictEqual(bodies(files));
});

it("rebinds numeric values but separates declaration kinds and startup work", () => {
  const { hits, saved } = cache();
  const init = (text: string) => bodies({ "./entry.ts": text + "; export function main(){return a}" });
  init("let a=1");
  const entries = () => [...saved.keys()].filter((key) => key.startsWith("numeric-init-v1:"));
  expect(entries()).toHaveLength(1);
  for (const [source, expected] of [
    ["2", 2],
    ["1.25", 1.25],
    ["0xff", 255],
    ["1e999", Infinity],
  ] as const) {
    const functions = init("let a=" + source);
    const values = functions.flatMap((fn) =>
      fn.blocks.flatMap((block) =>
        block.instrs.flatMap((i) => (i.kind === "const" && i.value.kind === "f64" ? [i.value.value] : [])),
      ),
    );
    expect(values).toStrictEqual([expected]);
  }
  expect(hits.filter((key) => key.startsWith("numeric-init-v1:"))).toHaveLength(4);
  hits.length = 0;
  init("const a=1");
  expect(entries()).toHaveLength(2);
  init("let a=1; a+=2");
  init("let a=1+2");
  init("let a:number=1");
  expect(entries()).toHaveLength(2);
  expect(hits.filter((key) => key.startsWith("numeric-init-v1:"))).toHaveLength(0);
});

it("rechecks instantiation when a module now needs its function object", () => {
  const { hits, saved } = cache();
  bodies({ "./entry.ts": "let a=3; export function main(){return a}" });
  expect([...saved.keys()].some((key) => key.startsWith("numeric-init-v1:"))).toBe(true);
  const files = {
    "./entry.ts": "let a=3; function read(){return a} export function main(){return read === read ? 1 : 0}",
  };
  const shared = bodies(files);
  expect(hits.filter((key) => key.startsWith("numeric-init-v1:"))).toHaveLength(0);
  useFunctionStore(undefined);
  expect(shared).toStrictEqual(bodies(files));
});
