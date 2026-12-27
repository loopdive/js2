// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Many bodies that return a text as one program: each call of `run` answers the hash of what the next one returns. */
import { expectedNumber } from "./number-programs.js";

const START = "let at = 0;";

/** `shared` is module code that the `bodies` use. */
export const textProgram = (shared: string, bodies: readonly string[]): string => `${shared}
function numberOf(text) { let n = 0; for (let i = 0; i < text.length; i++) n = (n * 31 + text.charCodeAt(i)) % 1000000007; return n; }
${bodies.map((body, index) => `function body${index}() { ${body} }`).join("\n")}
const bodies = [${bodies.map((_, index) => `body${index}`).join()}];
${START}
export function run() { return numberOf(bodies[at++]()); }`;

/** What `count` calls of `run` answer in the JS engine, each in a realm of its own. */
export const expectedTexts = (program: string, count: number): readonly number[] =>
  Array.from({ length: count }, (_, index) => expectedNumber(program.replace(START, `let at = ${index};`)));
