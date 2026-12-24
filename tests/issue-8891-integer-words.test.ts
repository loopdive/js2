// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8891: a number that is always an integer is computed as an i32 on both backends, and answers what the JS engine does.
 * The first table holds loops whose IR has no f64. The second one sits where an i32 and a JS number part: at -0, NaN,
 * fractions, 2^31, 2^32 and 2^53, and where a global or an array gets a value of another kind later.
 */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { expected, runAll } from "./helpers/number-vector-programs.js";

const TARGETS = ["standalone", "linear"] as const;

const MODULE = `const BYTES = new Uint8Array(64); const WORDS = new Uint32Array(16); const INTS = new Int32Array(16);
const K = [1116352408, 1899447441, 3049323471, 3921009573];
const ZEROS = [0, -0]; const DEBUG = 0;
let position = 0; let seed = 1; let ratio = 1;
export function fill() {
  for (let i = 0; i < 64; i++) BYTES[i] = i * 37;
  for (let i = 0; i < 16; i++) { WORDS[i] = i * 987654321; INTS[i] = i * 987654321; }
  position = 0; seed = 1; ratio = 1;
  return 0;
}
`;

/** Each has one innermost loop, which is the last one. */
const INTEGER_LOOPS: Record<string, string> = {
  "a hash round": `let h = 7; for (let i = 0; i < 16; i++) h = (((h >>> 7) | (h << 25)) + WORDS[i & 15]) >>> 0; return h;`,
  "bytes put together to a word": `let h = 0; for (let i = 0; i < 15; i++) h ^= (BYTES[i * 4] << 24) | (BYTES[i * 4 + 1] << 16) | BYTES[i * 4 + 2]; return h;`,
  "a comparison of two uint32": `let n = 0; for (let i = 0; i < 15; i++) if (WORDS[i] < WORDS[i + 1]) n = (n + 1) | 0; return n;`,
  "a test of an integer for zero": `let n = 0; for (let i = 0; i < 64; i++) if (BYTES[i] & 3) n = (n + 1) | 0; return n;`,
  "a quotient whose fraction is dropped": `let n = 0; for (let i = 0; i < 64; i++) n = (n + ((BYTES[i] / 10) | 0)) | 0; return n;`,
  "a sum whose range only its use wraps": `let n = 0; for (let i = 0; i < 16; i++) n = (n + INTS[i] + INTS[i] - 3) | 0; return n;`,
  "a variable of one of two integers": `let n = 0; for (let i = 0; i < 64; i++) { const byte = BYTES[i]; const digit = byte > 57 ? byte - 87 : byte - 48; n = (n * 3 + digit) | 0; } return n;`,
  "integers handed on from one variable to the next": `let a = 0; let b = 0; let c = 0; let d = 0; let n = 0; for (let i = 0; i < 64; i++) { n = n ^ d; d = c + 1; c = b + 1; b = a + 1; a = BYTES[i]; } return n;`,
  "a variable that keeps its integer or gets another": `let a = 0; let n = 0; for (let i = 0; i < 64; i++) { if (i & 1) a = BYTES[i]; n = n ^ (a * 40000000); } return n;`,
  "a counter that one of two conditions stops": `let n = 0; let k = 0; for (let i = 0; k < 9 && i < 64; i++) { k = k + (BYTES[i] & 1); n = (n * 3 + i * 9000000) | 0; } return n;`,
  "what an earlier loop left in its counter": `let n = 0; let i = 0; for (; i < 50; i++) if (BYTES[i] === 7) break; for (let j = 0; j < 9; j++) n = (n ^ (i * 40000000 + j)) >>> 0; return n;`,
};

const PROGRAMS: Record<string, string> = {
  "a sum of two int32 past int32": `let s = 0; for (let i = 0; i < 16; i++) s = s + (INTS[i] + INTS[(i + 1) & 15]); return s;`,
  "a uint32 as a number": `let s = 0; for (let i = 0; i < 16; i++) s = s + WORDS[i] / 2; return s;`,
  "a uint32 less a uint32": `let s = 0; for (let i = 0; i < 15; i++) s = s * 0.5 + (WORDS[i] - WORDS[i + 1]); return s;`,
  "a uint32 beside an int32 in a comparison": `let n = 0; for (let i = 0; i < 16; i++) if (WORDS[i] > INTS[i]) n = n * 2 + 1; return n;`,
  "a uint32 beside its int32 in an equality": `let n = 0; for (let i = 0; i < 16; i++) if (WORDS[i] === INTS[i]) n = n * 2 + 1; return n;`,
  "a product past the safe integers under a mask": `let n = 0; for (let i = 0; i < 16; i++) n = (n ^ (WORDS[i] * WORDS[(i + 3) & 15])) | 0; return n;`,
  "a product that fits under a mask": `let n = 0; for (let i = 0; i < 64; i++) n = (n ^ (BYTES[i] * 40503 * 257)) | 0; return n;`,
  "a sum of many uint32 under a mask": `let n = 0; for (let i = 0; i < 16; i++) n = (n + WORDS[i] + WORDS[i] + WORDS[i] + K[i & 3]) >>> 0; return n;`,
  "a sum that grows past the safe integers": `let x = 1; let n = 0; for (let i = 0; i < 80; i++) { x = x + x + 1; n = (n * 5 + (x | 0)) | 0; } return n;`,
  "zero times a negative integer": `let n = 0; for (let i = 0; i < 4; i++) { const z = i * -3; n = n * 3 + (1 / z < 0 ? 1 : 2); } return n;`,
  "a negated zero": `let n = 0; for (let i = 0; i < 4; i++) { const z = -(i & 1); n = n * 3 + (1 / z < 0 ? 1 : 2); } return n;`,
  "a quotient that keeps its fraction in one use": `let s = 0; for (let i = 0; i < 64; i++) { const q = (INTS[i & 15] | 0) / 7; s = s + q + (q | 0); } return s;`,
  "negative quotients": `let n = 0; for (let i = -20; i < 20; i++) n = n * 3 % 100003 + ((i / 3) | 0) + ((i / 3) >> 1); return n;`,
  "a quotient by zero, by a negative and by a fraction": `let n = 0; for (let i = -3; i < 9; i++) n = n * 3 % 100003 + ((i / 0) | 0) + ((i / -2) | 0) + ((i / 0.5) | 0); return n;`,
  "a uint32 divided": `let n = 0; for (let i = 0; i < 16; i++) n = (n * 3 + ((WORDS[i] / 3) | 0)) | 0; return n;`,
  "the truth of an integer, a fraction and NaN": `let n = 0; for (let i = 0; i < 6; i++) { const w = i & 1; const f = i / 4 - 1; const m = f / (f + 1); n = n * 8 % 1000003 + (w ? 1 : 0) + (f ? 2 : 0) + (m * 0 ? 0 : 4); } return n;`,
  "a shift by more than 31": `let n = 0; for (let i = 0; i < 80; i++) n = (n * 3 + (1 << i) + (-7 >>> i) + (-9 >> i)) | 0; return n;`,
  "an index past int32": `let n = 0; for (let i = 2147483640; i < 2147483660; i++) n = n * 3 % 100003 + (BYTES[i & 63] === BYTES[i] ? 1 : 2); return n;`,
  "an index before the array, past it, and a uint32": `let n = 0; for (let i = -3; i < 20; i++) n = n * 3 % 100003 + (INTS[i] | 0) % 1000 + (INTS[i >>> 0] | 0) % 1000; return n;`,
  "a fractional index": `let n = 0; for (let i = 0; i < 10; i++) n = n * 3 % 100003 + (BYTES[i / 2] | 0); return n;`,
  "a missing element beside another": `let n = 0; for (let i = 60; i < 70; i++) n = n * 2 + (BYTES[i] === BYTES[i + 1] ? 1 : 0); return n;`,
  "a global that gets a fraction in a later call": `let s = 0; for (let i = 0; i < 3; i++) { s = s * 10 + ratio; ratio = i === 1 ? 0.5 : ratio + 1; } const last = ratio; ratio = 1; return s + last / 8;`,
  "a variable that gets a fraction on one way": `let x = 0; let s = 0; for (let i = 0; i < 9; i++) { x = x + 1; if (i === 5) x = x / 2; s = s * 2 + x; } return s;`,
  "variables that take each other's value": `let a = 1; let b = 2147483647; let s = 0; for (let i = 0; i < 40; i++) { const t = a; a = (b + i) | 0; b = t ^ i; s = s + a / 4 + b; } return s;`,
  "a variable whose start nobody reads": `let x; let s = 0; for (let i = 0; i < 5; i++) { if (i === 0) x = 7; s = s * 3 + (x | 0); } return s;`,
  "Math.min and Math.max of a uint32 and an int32": `let s = 0; for (let i = 0; i < 16; i++) s = s * 0.5 + Math.min(WORDS[i] >>> 0, INTS[i] | 0) + Math.max(WORDS[i] >>> 0, 7); return s;`,
  "zero times a negative integer under | 0": `let n = 0; for (let i = 0; i < 4; i++) { const z = (0 * ((BYTES[i] & 3) - 9)) | 0; n = n * 3 + (1 / (z + z) < 0 ? 1 : 2) + (1 / (z * 5) < 0 ? 1 : 2) + (1 / (z - 0) < 0 ? 1 : 2); } return n;`,
  "a counter that its square lets be zero only": `let n = 0; let i = BYTES[0] >> 31; while (i * i < 1) { n = n * 9 + (1 / (i + i) < 0 ? 1 : 2) + (1 / i < 0 ? 3 : 6); i = i - 1; } return n;`,
  "a counter that a fraction below zero lets be zero only": `let n = 0; for (let i = BYTES[0] >> 31; i >= -0.5; i = i - 1) n = n * 9 + (1 / (i + i) < 0 ? 1 : 2) + (1 / i < 0 ? 3 : 6); return n;`,
  "a table with a negative zero": `let n = 0; for (let i = 0; i < 6; i++) n = n * 3 + (1 / (ZEROS[BYTES[i] & 1] * 1) < 0 ? 1 : 2); return n;`,
  "a missing element beside a present one of 2^16": `INTS[0] = 65536; WORDS[0] = 65536; let n = 0; for (let i = 15; i < 18; i++) n = n * 2 + (INTS[0] === INTS[i] ? 1 : 0) + (WORDS[0] === INTS[i] ? 1 : 0); return n;`,
  "a condition behind the body": `let s = 0; let i = WORDS[3] >>> 1; do { s = s + (i + i); } while (i < 5 && (i = (i + 1) & 7) > 0); return s;`,
  "a loop nest before a branch": `const a = []; const c = []; for (let i = 0; i < 81; i++) { a.push(i); c.push(i); } for (let i = 0; i < 8; i++) { let s = 0; for (let k = 0; k < 8; k++) s += a[i * 9 + k] * a[k]; c[i] = s; } if (c[3] > 5) return c[7]; return 2;`,
  "a decided branch in a loop": `const debug = 0; let n = 0; for (let i = 0; i < 9; i++) { if (debug) { n = -1; break; } if (i >= 0) n = n * 2 + 1; else n = 0.5; if (i > 100) continue; } return n;`,
  "a decided branch in the arm of another": `const on = 1; const off = 0; let s = 0; for (let i = 0; i < 9; i++) s = s * 3 + (on ? (off ? 1 : (on ? i / 2 : 2)) : 3); return s;`,
  "a branch that always leaves the loop": `let n = 0; for (let i = 0; i < 9; i++) { n = n + 1; if (i >= 0) break; n = 100; } return n;`,
};

const functionsOf = (bodies: readonly string[]): string =>
  MODULE +
  bodies
    .map((body, i) => `export function p${i}() { fill(); return part${i}(); }\nfunction part${i}() { ${body} }\n`)
    .join("");

/** The IR of the last loop in `run`, which is the last function of the program. Another one stores to an array too. */
function loopOf(body: string, others = ""): string {
  const store = "export function store() { BYTES[3] = 5; return 0; }";
  const ir = annotateIr("main.js", `${MODULE}${store}${others}\nexport function run() { ${body} }`);
  const loop = ir.lastIndexOf("for.loop ");
  return ir.slice(loop, ir.indexOf("} condValue=", loop));
}

describe("#8891 the IR of integers", () => {
  it.each(Object.entries(INTEGER_LOOPS))("needs no f64 in the loop of %s", (_, body) => {
    expect(loopOf(body)).toMatch(/slot \$i|slot\.read \$i/);
    expect(loopOf(body)).not.toContain("f64");
  });

  it("knows what a global can hold from every function that stores it", () => {
    const body = "let n = 0; for (let i = 0; i < 9; i++) { n = n ^ position; position = (n + i) & 63; } return n;";
    const others = (stored: string) => `export function other(a) { position = ${stored}; return 0; }`;
    const conversion = (stored: string) => loopOf(body, others(stored)).match(/i32\.trunc_sat_f64_s|js\.toint32/)?.[0];
    expect(conversion("a | 0")).toBe("i32.trunc_sat_f64_s");
    expect(conversion("a >>> 1")).toBe("i32.trunc_sat_f64_s");
    expect(conversion("a >>> 0")).toBeUndefined();
    expect(conversion("a / 2")).toBeUndefined();
  });

  it("knows the last value that a loop in another function lets a global have", () => {
    const walk =
      "export function walk() { let i = 0; for (; i < 50; i++) if (BYTES[i] === 7) break; position = i; return 0; }";
    const loop = loopOf("let n = 0; for (let i = 0; i < 9; i++) n = n ^ (position * 40000000); return n;", walk);
    expect(loop).toContain("i32.trunc_sat_f64_s");
  });

  it("tests an index that is an integer for the length only", () => {
    const loop = loopOf("let n = 0; for (let i = 0; i < 64; i++) n = n ^ BYTES[BYTES[i] * 2]; return n;");
    expect(loop.match(/binary i32\.(eq|lt_u)/g)).toEqual(["binary i32.lt_u"]);
  });

  it.each(["debug", "DEBUG", "debug * 5", "level", "mode", "(BYTES[i] ? mode : level)"])(
    "drops the arm that %s, always zero, never takes",
    (condition) => {
      const loop = loopOf(
        `const debug = 0; let mode = 0; let n = 0; for (let i = 0; i < 9; i++) { if (${condition}) n = ratio; n = n ^ i; mode = 0; } return n;`,
        "let level = 0; export function reset() { level = 0; return 0; }",
      );
      expect(loop).toContain("js.bitxor");
      expect(loop).not.toMatch(/\bif|ratio/);
    },
  );
});

describe.each(TARGETS)("#8891 integers as i32 on %s", (target) => {
  it("answers what the JS engine does where an i32 and a number part", async () => {
    const names = Object.keys(PROGRAMS);
    const source = functionsOf(Object.values(PROGRAMS));
    const { values } = await runAll(
      source,
      names.map((_, i) => `p${i}`),
      target,
    );
    const byName = (answers: readonly number[]) => Object.fromEntries(names.map((name, i) => [name, answers[i]]));
    expect(byName(values)).toEqual(byName(names.map((_, i) => expected(source, `p${i}`))));
  });
});
