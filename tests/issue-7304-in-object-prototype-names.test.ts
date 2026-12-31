// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7304: `key in receiver` answers for the names of Object.prototype too, with a key in the source and with one that is
// a value, on standalone and on WASI, unless the receiver has no prototype.
import { describe, expect, it } from "vitest";
import { compile, wrapCompiledExports } from "../src/index.js";
import { allAnswersWith, js2Exports, nodeExports } from "./helpers/both-answers.js";
import { instantiateOnWasi } from "./helpers/on-wasi.js";

const OPTIONS = { fileName: "issue-7304.js", skipSemanticDiagnostics: true };

const RECEIVERS: Record<string, string> = {
  "an empty object": "({})",
  "a Number wrapper": "Object(1)",
  "a String wrapper": "Object('s')",
  "a Boolean wrapper": "Object(true)",
  "a function": "(function () {})",
  "an arrow": "(() => 1)",
  "an Error": "new Error('m')",
  "an object after setPrototypeOf(null)":
    "(function () { var q = { x: 1 }; Object.setPrototypeOf(q, null); return q; })()",
  "an instance of a constructor whose prototype is Object.create(null)":
    "(function () { function G() { this.x = 1; } G.prototype = Object.create(null); return new G(); })()",
  "Object.create(null)": "Object.create(null)",
  "a constructor instance": "(function () { function F() { this.x = 1; } return new F(); })()",
};
const KEYS = ["toString", "hasOwnProperty", "valueOf", "constructor", "x"];

/** One export a key and a way to spell it, so that a receiver is one program. */
function program(receiver: string): string {
  const literals = KEYS.map((key, i) => `export function literal${i}() { return ${JSON.stringify(key)} in make(); }`);
  const dynamic = KEYS.map((key, i) => `export function dynamic${i}() { return has(make(), ${JSON.stringify(key)}); }`);
  return `function make() { return ${receiver}; }
function has(p, k) { return k in p; }
${[...literals, ...dynamic].join("\n")}
`;
}

describe("#7304 `in` sees the names of Object.prototype", () => {
  for (const [label, receiver] of Object.entries(RECEIVERS)) {
    it(`${label} (standalone)`, async () => {
      const { js2, node } = await allAnswersWith(OPTIONS, program(receiver));
      expect(js2).toEqual(node);
    });

    it(`${label} (wasi)`, async () => {
      const source = program(receiver);
      const result = await compile(source, { ...OPTIONS, target: "wasi" });
      const { instance } = await instantiateOnWasi(result.binary as BufferSource);
      const js2 = wrapCompiledExports(result, instance);
      for (const [name, answer] of Object.entries(nodeExports(source)))
        expect(Number(js2[name]!()), name).toBe(Number(answer()));
    });
  }
});

describe("#7304 a deleted member of Object.prototype is not answered", () => {
  it.each(["delete Object.prototype.toString;", "Reflect.deleteProperty(Object.prototype, 'toString');"])(
    "%s",
    async (removal) => {
      const { toStringIn, valueOfIn } = await js2Exports(
        `${removal}
function has(p, k) { return k in p; }
export function toStringIn() { return has({}, "toString"); }
export function valueOfIn() { return has({}, "valueOf"); }`,
        OPTIONS,
      );
      expect([toStringIn!(), valueOfIn!()].map(Number)).toEqual([0, 1]);
    },
  );
});
