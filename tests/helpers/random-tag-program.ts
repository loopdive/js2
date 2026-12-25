// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9627) Random objects with a tag, some of which change it later, and code that asks for the tag in several ways.

import { seededPick } from "./seeded-pick.js";

const TAGS = ['"A"', '"B"', '"C"', "1", '"1"'];
const VALUES = ["1", "0.5", '"x"', "null", "true", "[2]", "{ inner: 3 }", "() => 4"];
const FIELDS = ["a", "b", "c"];
/** What happens to an object `o` before the code asks. */
const CHANGES = [
  "",
  "",
  "",
  "",
  "o.type = T;",
  "o.a = V;",
  "delete o.type;",
  'o["ty" + id("pe")] = T;',
  'Object.defineProperty(o, "type", { get: () => T });',
  'Object.defineProperty(o, "type", { value: T });',
  "Object.assign(o, { type: T });",
  "JSON.stringify(o);",
];
/** Code that asks for the tag of `n`, which some of it changes. */
const QUESTIONS = [
  "if (n.type === T) R else R",
  "if (n.type !== T) { R return; } R",
  "if (n.type === T || n.type === T) R else R",
  "if (n && n.type === T && n.b) R",
  "if (!(T === n.type)) R else if (n.type === T) R else R",
  "(n.type === T ? () => { R } : () => { R })();",
  "switch (n.type) { case T: R case T: R break; default: R case T: R }",
  "switch (n.type) { case T: case T: { R return; } case id(T): R break; case T: R }",
  "switch (n.type) { case T: later.push(() => { R }); f(); break; case T: function f() { R } R default: f(); }",
  "class Q { a = n.type === T ? n.a : n.b; } n = new Q(); R",
  "if (n.type === T) { n = all[1]; R }",
  "if (n.type === T) { n.type = T; R }",
  "if (n.type === T) { arguments[0] = all[2]; R }",
  "for (var m of all) if (m && m.type === T) later.push(() => { var n = m; R });",
  "for (const m of all) if (m && m.type === T) later.push(() => { const n = m; R });",
];

export function randomTagProgram(seed: number): string {
  const pick = seededPick(seed);
  const filled = (code: string): string =>
    code
      .replaceAll(/\bR\b/g, () => `show(n.${pick(FIELDS)});`)
      .replaceAll(/\bT\b/g, () => pick(TAGS))
      .replaceAll(/\bV\b/g, () => pick(VALUES));
  const literal = (): string => {
    const fields = FIELDS.filter(() => pick([true, true, false])).map((name) => `${name}: ${pick(VALUES)}`);
    return `{ ${[`type: ${pick(TAGS)}`, ...fields].join(", ")} }`;
  };
  const made = Array.from(
    { length: 6 },
    (_, at) => `var o${at} = ${literal()}; ${filled(pick(CHANGES)).replaceAll(/\bo\b/g, `o${at}`)}`,
  );
  const asked = Array.from({ length: 5 }, (_, at) => `function ask${at}(n) { ${filled(pick(QUESTIONS))} }`);
  return `
var out = [], later = [];
function id(x) { return x; }
function show(x) { out.push(typeof x === "object" && x !== null ? "object" : typeof x === "function" ? "function" : String(x)); }
${made.join("\n")}
var all = [${made.map((_, at) => `o${at}`).join(", ")}, ${pick(["null", "o0", "undefined"])}];
${asked.join("\n")}
function attempt(ask, n) { try { ask(n); } catch (e) { out.push(e instanceof TypeError ? "T" : "?"); } }
function test() {
  for (const ask of [${asked.map((_, at) => `ask${at}`).join(", ")}]) for (const n of all) attempt(ask, n);
  for (const run of later) attempt(run);
  return out.join();
}`;
}
