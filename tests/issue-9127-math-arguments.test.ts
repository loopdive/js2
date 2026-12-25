// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9127) An element that may be missing as an argument of `Math`: ToNumber makes NaN of it, so the array stays memory
 * of numbers. Each program runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
} from "./helpers/number-programs.js";

const FILL = "const a = []; for (let i = 0; i < 9; i++) a.push(i * 1.5 - 3); let k = 20; k += 0; let s = 0;\n";
/** Shows a NaN in a sum. */
const TOLD = "const told = (x) => (x !== x ? 7 : x);\n";

/** The array stays memory of numbers. */
const MEMORY: Readonly<Record<string, NumberProgram>> = {
  "an element there is": ["", `${FILL} return Math.floor(a[3]);`],
  "a missing element": ["", `${FILL} const x = Math.floor(a[100]); return x === x ? 1 : 2;`],
  "a negative index": ["", `${FILL} const x = Math.abs(a[-1]); return x === x ? 1 : 2;`],
  "an unknown index": ["", `${FILL} const x = Math.sqrt(a[k]); return x === x ? 1 : 2;`],
  "max of a missing one": ["", `${FILL} const x = Math.max(a[k], 1); return x === x ? 1 : 2;`],
  "min of present ones": ["", `${FILL} return Math.min(a[1], a[8]);`],
  "three arguments": ["", `${FILL} return Math.max(a[1], a[2], a[8]);`],
  "an argument that is dropped": ["", `${FILL} return Math.floor(a[4], a[k]);`],
  "a calculation": ["", `${FILL} return Math.floor(a[8] * 2 + 0.7);`],
  "a chosen element": ["", `${FILL} return Math.abs(k > 3 ? a[0] : a[k]);`],
  "a local": ["", `${FILL} const x = a[k]; return Math.abs(x) > 0 ? 1 : 2;`],
  "in a loop past the end": ["", `${FILL} for (let i = 0; i < 12; i++) s += Math.ceil(a[i]) > 0 ? i : 1; return s;`],
};

/** Whatever the arrays are, the answer is that of the JS engine. */
const EITHER: Readonly<Record<string, NumberProgram>> = {
  "a `Math` of the program": [
    "",
    `${FILL} const Math = { floor: (v) => (v === undefined ? 5 : 6) }; return Math.floor(a[k]);`,
  ],
  "a replaced method": ["Math.floor = (v) => (v === undefined ? 5 : 6);", `${FILL} return Math.floor(a[k]);`],
  "a computed method": ["", `${FILL} const x = Math["floor"](a[k]); return x === x ? 1 : 2;`],
  "parseInt, which makes a string": [TOLD, `${FILL} return told(Number.parseInt(a[k], 36));`],
  "a spread": ["", `${FILL} return Math.max(...a);`],
  "strings and booleans": [
    "",
    `const v = ["12.7", "x"]; return Math.floor(v[0]) + Math.max(true, "3") + Math.min("", 4);`,
  ],
  "null and undefined": [
    TOLD,
    `const v = [null, undefined]; return told(Math.floor(v[0])) + told(Math.floor(v[1])) * 10 + told(Math.floor(undefined)) * 100;`,
  ],
  "a string or a number": ["", `${FILL} return Math.floor(k > 3 ? "4.5" : 2) + Math.abs(s || "-6") * 10;`],
  "an object": ["", `const o = { valueOf() { return 4.5; } }; return Math.floor(o) + Math.max(o, 2, [6]);`],
  "all arguments before the first conversion": [
    "let log = 0; const part = (d) => ({ valueOf() { log = log * 10 + d; return d; } }); const seen = (d) => ((log = log * 10 + d), part(d + 2));",
    "const m = Math.max(seen(1), seen(2)); return log * 10 + m;",
  ],
  "a getter": [
    "let log = 0; const o = { get x() { log += 1; return { valueOf() { log *= 10; return 3.5; } }; } };",
    "return Math.floor(o.x) + Math.max(o.x, o.x) + log * 100;",
  ],
  "a BigInt": ["", "try { return Math.floor(5n); } catch (e) { return e instanceof TypeError ? 1 : 2; }"],
  "a BigInt in a variable": [
    "",
    "const v = [5n]; try { return Math.max(1, v[0]); } catch (e) { return e instanceof TypeError ? 1 : 2; }",
  ],
  "a symbol": ["", "try { return Math.floor(Symbol()); } catch (e) { return e instanceof TypeError ? 1 : 2; }"],
  "an optional read": [
    TOLD,
    "const o = { x: 2.5 }; let p; return told(Math.floor(o?.x)) + told(Math.floor(p?.x)) * 10;",
  ],
  "an assignment": [
    "",
    `${FILL} let t; const x = Math.floor((t = "3.5")); return x + (typeof t === "string" ? 10 : 20);`,
  ],
};

describe.each(["wasmgc", "linear"] as const)("arguments of Math on %s", (backend) => {
  const compare = async (program: NumberProgram) => {
    const source = numberProgramSource(program);
    const built = await buildNumberProgram(source, backend);
    expect(built.value).toBe(expectedNumber(source));
    return built;
  };

  it.each(Object.entries(MEMORY))("%s", async (_name, program) => {
    expect((await compare(program)).realm).toBe(false);
  });
  it.each(Object.entries(EITHER))("%s", async (_name, program) => void (await compare(program)));
});
