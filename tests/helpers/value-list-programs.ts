// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9968, #9991) Many bodies that return a text in one program, each compared with the JS engine. */
import { type Backend, buildNumberProgram, expectedNumber } from "./number-programs.js";

/** What a body can call: the elements of an iterable, and the values of an object with their types. */
const HELPERS = `function each(o) { let text = ""; for (const x of o) text += x + ","; return text; }
function list(o) { let text = ""; const values = Object.values(o); for (let i = 0; i < values.length; i++) { const x = values[i]; text += typeof x + (Object.is(x, -0) ? "-0" : x) + ","; } return text; }
function numberOf(text) { let n = 0; for (let i = 0; i < text.length; i++) n = (n * 31 + text.charCodeAt(i)) % 1000000007; return n; }`;

/** Programs with a prototype of 128 methods or more give their compact records other places for the values of a site. */
export const LARGE_PROTOTYPE = `
function Large() { this.a = 1; this.b = 2; }
${Array.from({ length: 140 }, (_, i) => `Large.prototype.m${i} = function () { return this.a + ${i}; };`).join("\n")}
new Large().m7();`;

/** `prelude` is module-level code. Each answer is the hash of a body's text, in the order of the names. */
export function textBodies(bodies: Readonly<Record<string, string>>, prelude = "") {
  const names = Object.keys(bodies);
  const program = `${HELPERS}
${prelude}
${names.map((name, index) => `function body${index}() { ${bodies[name]} }`).join("\n")}
const bodies = [${names.map((_, index) => `body${index}`).join()}];
let at = 0;
export function run() { return +numberOf(bodies[at++]()); }`;
  return {
    names,
    expected: names.map((_, index) => expectedNumber(program.replace("at = 0", `at = ${index}`))),
    answers: async (backend: Backend): Promise<number[]> => {
      const { value, run } = await buildNumberProgram(program, backend);
      return [value, ...names.slice(1).map(() => run())];
    },
  };
}
