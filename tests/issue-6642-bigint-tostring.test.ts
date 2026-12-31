// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#6642 dynamic-receiver toString for number and bigint (standalone)", () => {
  itAnswersAsNode([
    [
      "answers §21.1.3.6 / §21.2.3.3 through an `any` receiver, both arities",
      {
        "/__main.js": `function ask(x, r) { return x.toString(r); }
function ask0(x) { return x.toString(); }

// 1 = the spec answer, 0 = any other value, -1 = threw.
export function numRadix16()  { try { return ask(255, 16) === "ff" ? 1 : 0; } catch (e) { return -1; } }
export function numRadix2()   { try { return ask(255, 2) === "11111111" ? 1 : 0; } catch (e) { return -1; } }
export function numRadix10()  { try { return ask(123456789, 10) === "123456789" ? 1 : 0; } catch (e) { return -1; } }
// §21.1.3.6 step 2 — an \`undefined\` radix means 10 and SKIPS the range check.
export function numUndefined(){ try { return ask(255, undefined) === "255" ? 1 : 0; } catch (e) { return -1; } }
// §21.1.3.6 step 4 — the KIND matters: the base threw a TypeError here, so
// "it throws" alone would have passed on the base.
export function numRadix1()   { try { ask(255, 1); return 0; } catch (e) { return e instanceof RangeError ? 1 : (e instanceof TypeError ? 2 : 3); } }
export function numRadix40()  { try { ask(255, 40); return 0; } catch (e) { return e instanceof RangeError ? 1 : (e instanceof TypeError ? 2 : 3); } }

export function bigRadix16()  { try { return ask(255n, 16) === "ff" ? 1 : 0; } catch (e) { return -1; } }
// 18 significant decimal digits — past an f64's ~15.95, so a
// \`__str_to_number\` round trip would answer ...792 and this row is what
// pins the answer to the exact i64 formatter.
export function bigRadix10()  { try { return ask(217175010123456789n, 10) === "217175010123456789" ? 1 : 0; } catch (e) { return -1; } }
export function bigNoArg()    { try { return ask0(217175010123456789n) === "217175010123456789" ? 1 : 0; } catch (e) { return -1; } }
export function bigNegative() { try { return ask0(-12n) === "-12" ? 1 : 0; } catch (e) { return -1; } }
export function bigZero()     { try { return ask0(0n) === "0" ? 1 : 0; } catch (e) { return -1; } }
export function bigUndefined(){ try { return ask(255n, undefined) === "255" ? 1 : 0; } catch (e) { return -1; } }
// §21.2.3.3 step 3 — RangeError, not the base's TypeError.
export function bigRadix1()   { try { ask(255n, 1); return 0; } catch (e) { return e instanceof RangeError ? 1 : (e instanceof TypeError ? 2 : 3); } }
export function bigRadix40()  { try { ask(255n, 40); return 0; } catch (e) { return e instanceof RangeError ? 1 : (e instanceof TypeError ? 2 : 3); } }

// CONTROLS — identical on base and branch.
export function numNoArg()      { try { return ask0(255) === "255" ? 1 : 0; } catch (e) { return -1; } }
export function staticNumRadix(){ try { return (255).toString(16) === "ff" ? 1 : 0; } catch (e) { return -1; } }
export function staticBigRadix(){ try { return (255n).toString(16) === "ff" ? 1 : 0; } catch (e) { return -1; } }`,
      },
      {},
    ],
    [
      "stringifies a bigint through every ToString route, and moves no other receiver",
      {
        "/__main.js": `function str(x) { return String(x); }
function tmpl(x) { return \`\${x}\`; }
function cat(x) { return "" + x; }

export function strSmallBig() { try { return str(12n) === "12" ? 1 : 0; } catch (e) { return -1; } }
export function strLargeBig() { try { return str(217175010123456789n) === "217175010123456789" ? 1 : 0; } catch (e) { return -1; } }
export function strNegBig()   { try { return str(-5n) === "-5" ? 1 : 0; } catch (e) { return -1; } }

// CONTROLS — every other ToString receiver, identical on base and branch.
// The template and \`+\` spellings ALREADY answered correctly on the base
// (\`__to_primitive\` has its own bigint arm); they are here because the one
// real hazard of a prepended arm is displacing a route that already works.
export function tmplBig()  { try { return tmpl(12n) === "12" ? 1 : 0; } catch (e) { return -1; } }
export function catBig()   { try { return cat(12n) === "12" ? 1 : 0; } catch (e) { return -1; } }
export function strNum()   { try { return str(5) === "5" ? 1 : 0; } catch (e) { return -1; } }
export function strStr()   { try { return str("q") === "q" ? 1 : 0; } catch (e) { return -1; } }
export function strObj()   { try { return str({}) === "[object Object]" ? 1 : 0; } catch (e) { return -1; } }
export function strArr()   { try { return str([1,2]) === "1,2" ? 1 : 0; } catch (e) { return -1; } }
export function strNull()  { try { return str(null) === "null" ? 1 : 0; } catch (e) { return -1; } }
export function strUndef() { try { return str(undefined) === "undefined" ? 1 : 0; } catch (e) { return -1; } }
export function strBool()  { try { return str(true) === "true" ? 1 : 0; } catch (e) { return -1; } }`,
      },
      {},
    ],
    [
      "seeds a callable realm `BigInt` (links 3 + 4)",
      {
        "/__main.js": `export function bigIntPresent() { try { return globalThis.BigInt !== undefined ? 1 : 0; } catch (e) { return -1; } }
export function bigIntTypeof()  { try { return typeof globalThis.BigInt === "function" ? 1 : 0; } catch (e) { return -1; } }
export function bigIntCallStr() { try { var s = "12"; return globalThis.BigInt(s) === 12n ? 1 : 0; } catch (e) { return -1; } }
export function bigIntCallNum() { try { var n = 12; return globalThis.BigInt(n) === 12n ? 1 : 0; } catch (e) { return -1; } }
// The polyfill's converter, verbatim: \`globalThis.BigInt(t.toString(10))\`
// where \`t\` reaches the call through an \`any\` binding.
export function polyfillShape()  {
  try { var t = 217175010123456789n; return globalThis.BigInt(t.toString(10)) === 217175010123456789n ? 1 : 0; }
  catch (e) { return -1; }
}`,
      },
      {},
    ],
  ]);
});
