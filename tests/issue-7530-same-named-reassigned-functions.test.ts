// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode, itCompletesAsNode } from "./helpers/answers-as-node.js";

describe("#7530 same-named reassigned functions (standalone, IR on)", () => {
  itAnswersAsNode([
    [
      "fixed: A dep reassigns its own f; entry calls its own f",
      {
        "entry.ts": `import { swap } from "./dep"; function f(): number { return 1; } export function main(): number { swap(); return f() * 10 + 2; }`,
        "dep.ts": "function f(): number { return 3; } export function swap(): void { f = () => 4; }",
      },
      { main: [] },
    ],
    [
      "fixed: C both reassign their own f",
      {
        "entry.ts": `import { swap, callF } from "./dep"; function f(): number { return 1; } export function main(): number { f = () => 2; swap(); return f() * 10 + callF(); }`,
        "dep.ts":
          "function f(): number { return 3; } export function swap(): void { f = () => 4; } export function callF(): number { return f(); }",
      },
      { main: [] },
    ],
    [
      "fixed: D′ dep reads its own f before and after its swap",
      {
        "entry.ts": `import { get, swap } from "./dep"; function f(): number { return 1; } export function main(): number { const a = get(); swap(); return a * 100 + f() * 10 + get(); }`,
        "dep.ts":
          "function f(): number { return 3; } export function swap(): void { f = () => 4; } export function get(): number { return f(); }",
      },
      { main: [] },
    ],
    [
      "fixed: F import of a reassigned f, and a third file's own f",
      {
        "entry.ts": `import { f, swap } from "./dep"; import { h } from "./c"; export function main(): number { const a = f(); swap(); return a * 100 + f() * 10 + h(); }`,
        "dep.ts": "export function f(): number { return 1; } export function swap(): void { f = () => 2; }",
        "c.ts": "function f(): number { return 5; } export function h(): number { return f(); }",
      },
      { main: [] },
    ],
    [
      "fixed: G renamed import k of a reassigned f, read as a value, beside the entry's own f",
      {
        "entry.ts": `import { f as k, swap } from "./dep"; function f(): number { return 7; } export function main(): number { const a = k(); swap(); const h = k; return a * 100 + h() * 10 + f(); }`,
        "dep.ts": "export function f(): number { return 1; } export function swap(): void { f = () => 2; }",
      },
      { main: [] },
    ],
    [
      "fixed: H entry imports a never-reassigned f; dep reassigns its own f",
      {
        "entry.ts": `import { f } from "./lib"; import { swap } from "./dep"; export function main(): number { swap(); return f() * 10 + 2; }`,
        "lib.ts": "export function f(): number { return 1; }",
        "dep.ts": "function f(): number { return 3; } export function swap(): void { f = () => 4; }",
      },
      { main: [] },
    ],
    [
      "fixed: X dep reassigns its own f inside a returned closure",
      {
        "entry.ts": `import { mk } from "./dep"; function f(): number { return 1; } export function main(): number { mk()(); return f() * 10 + 2; }`,
        "dep.ts":
          "function f(): number { return 3; } export function mk(): () => void { return () => { f = () => 4; }; }",
      },
      { main: [] },
    ],
    [
      "fixed: Y2 cyclic import, both files declare f; dep reassigns its own",
      {
        "entry.ts": `import { g } from "./dep"; function f(): number { return 1; } export function k(): number { return f(); } export function main(): number { return g() * 10 + f(); }`,
        "dep.ts": `import { k } from "./entry"; function f(): number { return 3; } export function g(): number { f = () => 4; return f() + k() * 0; }`,
      },
      { main: [] },
    ],
    [
      "fixed: Z dep's module init calls, then reassigns, its own f",
      {
        "entry.ts": `import { r } from "./dep"; function f(): number { return 1; } export function main(): number { return r * 10 + f(); }`,
        "dep.ts": "function f(): number { return 3; } export const r = f(); f = () => 4;",
      },
      { main: [] },
    ],
    [
      "kept: I renamed import k of a reassigned f, read as a value; a third file's own k",
      {
        "entry.ts": `import { f as k, swap } from "./dep"; import { h } from "./c"; export function main(): number { swap(); const g = k; return g() * 10 + h(); }`,
        "dep.ts": "export function f(): number { return 1; } export function swap(): void { f = () => 2; }",
        "c.ts": "function k(): number { return 5; } export function h(): number { return k(); }",
      },
      { main: [] },
    ],
    [
      "kept: B entry reassigns its own f; dep calls its own f",
      {
        "entry.ts": `import { callF } from "./dep"; function f(): number { return 1; } export function main(): number { f = () => 3; return f() * 10 + callF(); }`,
        "dep.ts": "function f(): number { return 4; } export function callF(): number { return f(); }",
      },
      { main: [] },
    ],
    [
      "kept: B2 entry reads, then reassigns its own f",
      {
        "entry.ts": `import { callF } from "./dep"; function f(): number { return 1; } export function main(): number { const a = f(); f = () => 3; return a * 10 + callF(); }`,
        "dep.ts": "function f(): number { return 4; } export function callF(): number { return f(); }",
      },
      { main: [] },
    ],
    [
      "kept: B3 entry reassigns its own f, then dep calls its own f",
      {
        "entry.ts": `import { callF } from "./dep"; function f(): number { return 1; } export function main(): number { f = () => 3; return callF() * 10 + 2; }`,
        "dep.ts": "function f(): number { return 4; } export function callF(): number { return f(); }",
      },
      { main: [] },
    ],
    [
      "kept: E import of a reassigned f, no clash",
      {
        "entry.ts": `import { f, swap } from "./dep"; export function main(): number { const a = f(); swap(); return a * 10 + f(); }`,
        "dep.ts": "export function f(): number { return 1; } export function swap(): void { f = () => 2; }",
      },
      { main: [] },
    ],
    [
      "kept: Y3 cyclic import: dep reassigns its exported f",
      {
        "entry.ts": `import { f, swap } from "./dep"; export const base = 10; export function main(): number { const a = f(); swap(); return a * 10 + f(); }`,
        "dep.ts": `import { base } from "./entry"; export function f(): number { return 1; } export function swap(): void { f = () => 2 + base * 0; }`,
      },
      { main: [] },
    ],
    [
      "kept: Y5 lib reassigns, dep imports f from lib",
      {
        "entry.ts": `import { g } from "./dep"; import { swap } from "./lib"; export function main(): number { const a = g(); swap(); return a * 10 + g(); }`,
        "lib.ts": "export function f(): number { return 1; } export function swap(): void { f = () => 5; }",
        "dep.ts": `import { f } from "./lib"; export function g(): number { return f(); }`,
      },
      { main: [] },
    ],
    [
      "kept: AB2 block function f in a module beside let f in another",
      {
        "entry.ts": `import { d } from "./dep"; let f = 1; export function main(): number { f = 2; return f * 10 + d(); }`,
        "dep.ts":
          "export function d(): number { let r = 0; { function f(): number { return 3; } r = f(); } return r; }",
      },
      { main: [] },
    ],
    [
      "EV1 dep's eval rebinds its own f; entry has its own f: one live global per eval-rebindable f",
      {
        "entry.ts": `import { run } from "./dep"; function f(): number { return 1; } export function main(): number { return run() * 10 + f(); }`,
        "dep.ts": `function f(): number { return 3; } export function run(): number { eval("f = function () { return 4; }"); return f(); }`,
      },
      {},
    ],
    [
      "EV2 dep's eval rebinds its own f; no clash: one live global per eval-rebindable f",
      {
        "entry.ts": `import { run } from "./dep"; export function main(): number { return run() * 10; }`,
        "dep.ts": `function f(): number { return 3; } export function run(): number { eval("f = function () { return 4; }"); return f(); }`,
      },
      {},
    ],
    [
      "EV3 as EV1, with the other f in a third file imported after dep: one live global per eval-rebindable f",
      {
        "entry.ts": `import { run } from "./dep"; import { g } from "./c"; export function main(): number { return run() * 10 + g(); }`,
        "dep.ts": `function f(): number { return 3; } export function run(): number { eval("f = function () { return 4; }"); return f(); }`,
        "c.ts": "function f(): number { return 1; } export function g(): number { return f(); }",
      },
      {},
    ],
    [
      "EV4 as EV3, with the third file imported before dep: one live global per eval-rebindable f",
      {
        "entry.ts": `import { g } from "./c"; import { run } from "./dep"; export function main(): number { return run() * 10 + g(); }`,
        "dep.ts": `function f(): number { return 3; } export function run(): number { eval("f = function () { return 4; }"); return f(); }`,
        "c.ts": "function f(): number { return 1; } export function g(): number { return f(); }",
      },
      {},
    ],
  ]);
});

/** Each script throws when something is wrong. */
const SCRIPTS = {
  "kept: an Annex B block function keeps an eval-only binding eval-only": `function never(s) { return eval(s); }
var o = {};
function f() { "use strict"; return this === o; }
{ function f() { "use strict"; return this === o; } }
if (!f.call(o)) throw new TypeError("receiver dropped");`,
};

describe("#7530 same-named reassigned functions (standalone, IR on) (scripts)", () => {
  itCompletesAsNode(SCRIPTS);
});
