// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the tests of copied objects (#10000, #10006) share: many small bodies in one program, and records. */
import { describe, expect, it } from "vitest";
import type { Backend } from "./neutral-programs.js";
import { buildNumberProgram, expectedNumber } from "./number-programs.js";
import { compileAfterRpc } from "./prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./prepared-node-agreement.js";
import { watFunctionNames } from "./wat-functions.js";

const COMPILE_TIMEOUT = 300_000;

/**
 * One test per body and backend: each body returns a text and answers as in the JS engine. `show(o)` in a body spells an
 * object. `more` adds tests for a backend.
 */
export function describeBodies(
  title: string,
  bodies: Readonly<Record<string, string>>,
  more: (backend: Backend) => void = () => {},
): void {
  const names = Object.keys(bodies);
  /** Each call of `run` answers the hash of what the next body returns. */
  const program = `function show(o) { let text = "{"; for (const k of Object.keys(o)) { const x = o[k]; text += k + ":" + typeof x + (Object.is(x, -0) ? "-0" : x) + ","; } return text + "}"; }
function numberOf(text) { let n = 0; for (let i = 0; i < text.length; i++) n = (n * 31 + text.charCodeAt(i)) % 1000000007; return n; }
${names.map((name, index) => `function body${index}() { ${bodies[name]} }`).join("\n")}
const bodies = [${names.map((_, index) => `body${index}`).join()}];
let at = 0;
export function run() { return numberOf(bodies[at++]()); }`;
  const expected = names.map((_, index) => expectedNumber(program.replace("at = 0", `at = ${index}`)));

  describe.each<Backend>(["wasmgc", "linear"])(`${title} (%s)`, (backend) => {
    const answers = buildNumberProgram(program, backend).then(({ value, run }) => [
      value,
      ...names.slice(1).map(() => run()),
    ]);
    // The first one waits for the compiler.
    it.each(names)(
      "%s",
      async (name) => {
        const index = names.indexOf(name);
        expect((await answers)[index]).toBe(expected[index]);
      },
      COMPILE_TIMEOUT,
    );
    more(backend);
  });
}

const CONSTRUCTORS = `
var out = "";
function put(v) { out += String(v) + ";"; }
function show(o) { var s = []; for (var k in o) s.push(k + "=" + o[k]); put(s.join()); }
function Pair(a, b) { this.a = a; this.b = b; }
Pair.prototype.sum = function () { return this.a + this.b; };
function Row() { for (var i = 0; i < 12; i++) this["f" + i] = i; }
`;
/** How a program makes objects that have no table: `compact-records.ts` and `wide-records.ts`. */
const RECORDS: Readonly<Record<string, string>> = {
  __create_compact_record: `function make(which, a, b) { return which === "pair" ? new Pair(a, b) : new Row(); }`,
  __create_wide_record: `(function (o) { ${Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ")} delete o.wide0; })({});
var makers = { pair: function () { return Pair; }, row: function () { return Row; } };
function make(which, a, b) { return new (makers[which]())(a, b); }`,
};

/**
 * `source` has records and answers as in the JS engine. It makes them by `make("pair", a, b)` and `make("row")`, spells
 * objects by `show(o)` and values by `put(v)`.
 */
export function describeRecordPrograms(title: string, source: string): void {
  describe(title, () => {
    it.each(Object.entries(RECORDS))(
      "%s",
      async (creates, maker) => {
        const program = `"use strict"; ${maker} ${CONSTRUCTORS} ${source} put("caller");`;
        const { wat } = await compileAfterRpc(program, { ...runnerOptions(), emitWat: true });
        expect(watFunctionNames(wat!)).toContain(creates);
        await agreesWithNode(program, false, runnerOptions(), freshRealmOut);
      },
      COMPILE_TIMEOUT,
    );
  });
}
