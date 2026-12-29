// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { finalIr } from "../scripts/annotate-ir.mts";
import { ARRAY_CREATIONS } from "../src/shared/contracts/array-literals.js";
import { calledIntrinsic, forEachBodyInstruction } from "../src/ir/core/node-questions.js";
import { type Backend, buildNumberProgram, expectSameNumber } from "./helpers/number-programs.js";
import { expectedTexts, textProgram } from "./helpers/text-programs.js";

const bodies = {
  "own undefined and inherited holes": `
    let calls = "";
    Object.defineProperty(Array.prototype, 1, {
      set(v) { calls += v; }, get() { return "inherited"; }, configurable:true
    });
    try {
      const a = [1, undefined], b = [1, ,], c = [1, , 3];
      return calls + a[1] + b[1] + c[1] + Object.keys(a).join() + b.length;
    } finally { delete Array.prototype[1]; }`,
  "fresh identity and shared elements": `
    const v = { x: 4 };
    function row() { return [v, v, -0]; }
    const a = row(), b = row();
    a[0].x++; a[1] = null;
    return "" + (a === b) + (b[0] === b[1]) + b[1].x + a[1] + 1/b[2];`,
  "data descriptors, shrink and grow": `
    const a = [false, null, undefined, "a"];
    const d = Object.getOwnPropertyDescriptor(a,"2");
    const l = Object.getOwnPropertyDescriptor(a,"length");
    a.length = 1; a.push(9); a.length = 4;
    return "" + d.writable + d.enumerable + d.configurable + l.value + l.writable +
        l.enumerable + l.configurable + a[1] + (2 in a) + a[3] + Array.isArray(a);`,
  "left to right evaluation and abrupt completion": `
    let log = "";
    function f(i) { log += i; if(i === 4) throw i; return i; }
    const a = [f(0),f(1)];
    try { [f(2),f(3),f(4),f(5)]; } catch(e) { log += ":" + e; }
    return log + a[1];`,
};
const names = Object.keys(bodies);
const source = textProgram("", Object.values(bodies));
const expected = expectedTexts(source, names.length);

describe.each<Backend>(["wasmgc", "linear"])("#10444 short literal initialization (%s)", (backend) => {
  it("keeps source length conversion when no other operation needs arrays or accessors", async () => {
    await expectSameNumber(
      [
        "",
        `
      const a = [1, 2, 3];
      let calls = 0;
      a.length = {valueOf(){calls++;return 1;}};
      return calls * 10 + a.length;
    `,
      ],
      backend,
    );
  });
  it("only replaces complete short literals", () => {
    const { ir } = finalIr(
      "input.js",
      `export function run(x) {
      return [[x], [x, x], [x, 1, 2], [x, 2, 3, 4], [x,,], [x,,2], []];
    }`,
      backend,
    );
    const calls: string[] = [];
    forEachBodyInstruction(ir.functions.find((f) => f.name === "run")!, (i) => {
      const name = calledIntrinsic(i);
      if (name && (ARRAY_CREATIONS.has(name) || name === "js.object.create-index")) calls.push(name);
    });
    expect(calls.filter((n) => n === "js.object.create-index")).toHaveLength(10);
    expect(calls.filter((n) => n !== "js.object.create-index")).toEqual([
      "js.object.create-array-1",
      "js.object.create-array-2",
      "js.object.create-array-3",
      "js.object.create-array-4",
      ...Array(4).fill("js.object.create-array"),
    ]);
  });
  const answers = buildNumberProgram(source, backend).then(({ value, run }) => [
    value,
    ...names.slice(1).map(() => run()),
  ]);
  it.each(names)("%s", async (name) => {
    const index = names.indexOf(name);
    expect((await answers)[index]).toBe(expected[index]);
  });
});
