// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { BACKENDS } from "./helpers/neutral-programs.js";
import { expectedNumber } from "./helpers/number-programs.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { watFunction } from "./helpers/wat-functions.js";

// The two modules use the ordinary dispatcher, even when the editor has a known layout.
const CELL = `
  var Cell = class Cell {
    constructor(s) { this.s = s; this.end = ""; }
    put(t) { this.end += t; return this; }
    name() { return this.s + this.end; }
  };`;
const ENTRY = 'import {test} from "./main.mjs"; export function run():number { return +test(); }';

function program(step: string) {
  return `let saved, count = 0;
    function mark(x) { if (++count === 3) throw 17; return x; }
    export function test() {
      let n = 0;
      for (let i = 0; i < 5; i++) {
        const input = ["abc", "x"][i % 2];
        ${step}
      }
      return n;
    }`;
}

const cases: [name: string, keepsFunction: boolean, step: string][] = [
  ["direct construction", false, 'n += ((T,s) => new T(s).put(".").name().length)(Cell,input);'],
  ["receiver", true, 'n += (function(s){return new Cell(s).put(".").name().length + this.d}).call({d:4},input);'],
  [
    "argument count",
    true,
    'n += (function(s){return new Cell(s).put(".").name().length + arguments.length})(input,42);',
  ],
  [
    "new.target",
    true,
    'n += (function(s){return new Cell(s).put(".").name().length + (new.target === undefined ? 4 : 20)})(input);',
  ],
  ["capture", true, 'n += ((s)=>new Cell(s).put(".").name().length + i)(input);'],
  [
    "identity, text and writes through an alias",
    true,
    `
    const previous = saved;
    n += (saved = (s)=>new Cell(s).put(".").name().length)(input);
    const alias = saved;
    alias.mark = i + 1;
    n += (previous === saved ? 100 : 0) + saved.mark + saved.length + saved.toString().length;`,
  ],
  [
    "a method argument throws after a visible write inside the callback",
    false,
    `
    try {
      n += ((T,s) => new T(s).put(mark(".")).name().length)(Cell, input);
    } catch (e) { n += e; }
    n += 10 * count;`,
  ],
  [
    "two retained instances, one changed through an alias",
    false,
    `
    const current = ((T,s) => new T(s))(Cell, input);
    if (i > 0) {
      const alias = saved;
      alias.put("!");
      n += (current === saved ? 100 : 0) + 10 * saved.name().length + current.name().length;
    }
    saved = current;`,
  ],
  [
    "shadowed names and a throwing argument",
    false,
    `
    const s = "outer";
    try {
      n += ((T,s) => new T(s).put(".").name().length)(Cell, mark(input));
    } catch (e) { n += e; }
    n += s.length;`,
  ],
];

describe.each(BACKENDS)("#10418 local constructor wrappers on %s", (backend) => {
  it.each(cases)(
    "%s",
    async (_name, keepsFunction, step) => {
      const source = program(step);
      const expected = expectedNumber(`${CELL}\n${source}\nfunction run() { return test(); }`);
      const result = await compileMultiAfterRpc(
        {
          "cell.mjs": CELL + "export {Cell as default};",
          "main.mjs": 'import Cell from "./cell.mjs";' + source,
          "entry.ts": ENTRY,
        },
        "entry.ts",
        {
          ...laneOptions(backend),
          allowJs: true,
          emitWat: backend === "wasmgc",
          skipSemanticDiagnostics: true,
          wholeProgram: { kind: "prepared-program-required", version: 1 },
        },
      );
      if (!result.success) throw new Error(JSON.stringify(result.errors));
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
      (exports.__module_init as (() => void) | undefined)?.();
      expect((exports.run as () => number)()).toBe(expected);
      if (backend === "wasmgc") expect(watFunction(result.wat, "test").includes("ref.func")).toBe(keepsFunction);
    },
    120_000,
  );
});
