// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9141 — on the standalone Prepared path an object whose join is already running joins as the empty string, as in
// node: ECMA-262 has no rule for it, so an array that contains itself overflowed the stack.
import { afterEach, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

/** A program whose `out` lists what each of `checks` answers, or the name of what it throws. */
const program = (checks: readonly string[]) => `const J = Array.prototype.join, T = Array.prototype.toString;
const seen = [];
function check(f) { let text; try { text = String(f()); } catch (e) { text = "throws " + (e && e.name); } seen[seen.length] = text; }
${checks.map((body) => `check(function () { ${body} });`).join("\n")}
var out = seen.join("\\n");`;

it.each([
  [
    "an array in itself: String, join, a template, toLocaleString, a second array, twice the same array",
    [
      `var x = [1]; x.push(x); return String(x);`,
      `var x = [1]; x.push(x, 2); return x.join("-") + "|" + x.join(";") + "|" + \`\${x}\`;`,
      `var a = [1], b = [2]; a.push(b); b.push(a, 9); return a.join("|") + " " + b.join("-") + " " + a.toLocaleString();`,
      `var a = [1]; a.push([2, a], 3); return \`\${a}\` + "|" + a.join(" ; ");`,
      `var a = [1]; a.push(a, 3); return a.toLocaleString();`,
      `var s = [1, 2]; return [s, s, [s]].join(";");`,
      `var a = [1]; for (var i = 0; i < 300; i++) a = [a]; return a.join();`,
    ],
  ],
  [
    "code that an element, a getter or a separator runs joins the same array",
    [
      `var a = [1, { toString() { return "<" + a.join("+") + ">"; } }, 3]; return a.join();`,
      `var a = [1, { toString() { return "<" + a.toLocaleString() + ">"; } }, 3]; return a.join();`,
      `var a = [1, { toLocaleString() { return "<" + a.join() + ">"; } }, 3]; return a.toLocaleString();`,
      `var a = [1]; Object.defineProperty(a, 1, { get() { return "<" + a.join() + ">"; } }); return a.join();`,
      `var a = [1, 2]; return a.join({ toString() { return "(" + a.join("+") + ")"; } });`,
      `var log = ""; var a = [1, 2];
       a.push({ toString() { return "[" + a.join({ toString() { log += "sep"; return ";"; } }) + "]"; } });
       return a.join() + log;`,
      `var n = 0; var o = { get length() { return n++ < 1 ? J.call(o).length + 1 : 2; }, 0: "a", 1: "b" };
       return J.call(o);`,
      `var log = ""; var o = { get length() { log += "len"; return 2; }, 0: "a", 1: { toString() { return "[" + J.call(o) + "]"; } } };
       return J.call(o) + log;`,
      `var a = [1]; a.join = function () { return "J" + J.call(this); }; a.push(a); return String(a);`,
    ],
  ],
  [
    "a join that throws has ended, at every level",
    [
      `var n = 0; var a = [1, { toString() { if (n++ === 0) throw new RangeError("x"); return "ok"; } }];
       var first; try { a.join(); } catch (e) { first = e.name; } return first + "|" + a.join();`,
      `var n = 0; var i = [{ toString() { if (n++ === 0) throw new Error("x"); return "ok"; } }]; var a = [1, i]; i.push(a);
       try { a.join(); } catch (e) {} return a.join() + "|" + i.join();`,
      `var n = 0; var bad = { toString() { if (n++ === 0) throw 1; return "ok"; } };
       var a = [1, { toString() { var r; try { r = [bad].join(); } catch (e) { r = "caught"; } return r + "<" + a.join() + ">"; } }];
       return a.join() + "|" + a.join();`,
      `var x = [1, Symbol()]; var name; try { x.join(); } catch (e) { name = e.name; } x.pop(); return name + x.join();`,
      `var a = [1, 2]; try { a.join({ toString() { throw 1; } }); } catch (e) {} return a.join();`,
      `var n = 0; var a = [1, { toLocaleString() { if (n++ === 0) throw 1; return "ok"; } }];
       try { a.toLocaleString(); } catch (e) {} return a.toLocaleString();`,
    ],
  ],
  [
    "receivers that are no arrays: an array-like, and a proxy, which is not its target",
    [
      `var o = { length: 2, 0: "a", toString() { return J.call(this, "-"); } }; o[1] = o; return String(o);`,
      `var o = { length: 2, 0: "a", join: J, toString: T }; o[1] = o; return String(o);`,
      `var a = [1]; var p = new Proxy(a, {}); a.push({ toString() { return "<" + p.join() + ">"; } });
       return p.join() + "|" + a.join();`,
      `var log = ""; var p = new Proxy([1, 2], { get(t, k) { log += String(k) + " "; return k === "1" ? p.join() : t[k]; } });
       return p.join() + "|" + log;`,
    ],
  ],
])("%s", (_name, checks) => agreesWithNode(program(checks), true, runnerOptions()), SLOW);

it(
  "a TypedArray: no method joins the elements of one that is running",
  () =>
    agreesWithNode(
      program([
        `var u = new Uint8Array(2); return u.join({ toString() { return "(" + u.join("+") + ")"; } });`,
        `var u = new Uint8Array(2); return J.call(u, { toString() { return "(" + u.join("+") + ")"; } });`,
        `var u = new Uint8Array(2); Number.prototype.toLocaleString = function () { return "(" + u.toLocaleString() + ")"; };
         return u.toLocaleString();`,
        `var u = new Uint8Array(2); Number.prototype.toLocaleString = function () { return "(" + J.call(u) + ")"; };
         return J.call(u) + "|" + u.toString();`,
        `var u = new Uint8Array(2); Number.prototype.toLocaleString = function () { return "(" + u.join() + String(u) + ")"; };
         return u.toLocaleString() + "|" + Array.prototype.toLocaleString.call(u);`,
      ]),
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  SLOW,
);

it(
  "a program that converts no array has no stack of joins",
  async () => {
    const holdsStack = async (answer: string) => {
      const source = `export function f(): number { const a: any[] = [1]; return ${answer}; }`;
      const { wat } = await compile(source, { ir: true, target: "standalone", emitWat: true });
      return wat!.includes("$__join_enter");
    };
    expect(await holdsStack("a.length")).toBe(false);
    expect(await holdsStack("a.join().length")).toBe(true);
  },
  SLOW,
);
