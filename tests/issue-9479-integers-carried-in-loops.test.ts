// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9479: a loop that carries an integer from turn to turn through a sum has a copy for its usual turns, which computes in
 * i32 and i64. The copy is left at the first value that is no int32, and the answers stay those of the JS engine.
 */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { engineAnswerOf, run } from "./helpers/sealed-programs.js";

/** The multiplication of big numbers in limbs of 28 bits, and what its arrays hold afterwards. */
const LIMBS = `
function Limbs(values) { this.array = new Array(); for (var i = 0; i < values.length; i++) this.array[i] = +values[i]; }
Limbs.prototype.am = function (i, x, w, j, c, n) {
  var this_array = this.array; var w_array = w.array;
  var xl = x & 0x3fff, xh = x >> 14;
  while (--n >= 0) {
    var l = this_array[i] & 0x3fff; var h = this_array[i++] >> 14; var m = xh * l + h * xl;
    l = xl * l + ((m & 0x3fff) << 14) + w_array[j] + c;
    c = (l >> 28) + (m >> 14) + xh * h; w_array[j++] = l & 0xfffffff;
  }
  return c;
};
Limbs.prototype.text = function () { var s = ""; for (var i = 0; i < this.array.length; i++) s += show(this.array[i]) + ","; return s; };
function show(v) { return v === 0 && 1 / v < 0 ? "-0" : String(v); }
`;

const FULL = "268435455, 268435455, 268435455, 268435455, 268435455, 268435455";

/** The arrays of both numbers, and the arguments of `am`. */
const CALLS: Readonly<Record<string, readonly [of: string, into: string, args: string]>> = {
  "limbs that are full": [FULL, FULL, "0, 268435455, w, 0, 0, 6"],
  "no turn": [FULL, FULL, "0, 5, w, 0, -0, 0"],
  "a carry of -0": [FULL, FULL, "0, 5, w, 0, -0, 3"],
  "a carry past int32": [FULL, FULL, "0, 5, w, 0, 4294967296, 3"],
  "a carry past 2^53": [FULL, FULL, "0, 5, w, 0, 9007199254740993, 3"],
  "a carry of a fraction": [FULL, FULL, "0, 5, w, 0, 0.5, 3"],
  "a carry that is NaN": [FULL, FULL, "0, 5, w, 0, NaN, 3"],
  "a carry that is missing": [FULL, FULL, "0, 5, w, 0, undefined, 3"],
  "a carry of the least int32": [FULL, "-2147483648, 2147483647, 0", "0, -2147483648, w, 0, -2147483648, 3"],
  "an element of 2^31": ["1, 2, 3, 4", "5, 2147483648, 7, 8", "0, 268435455, w, 0, 0, 4"],
  "an element past 2^53": ["1, 2, 3, 4", "5, 6, 1e300, 8", "0, 268435455, w, 0, 0, 4"],
  "an element of 2^31 in the factor": ["1, 2147483648, -2147483649, 4", "5, 6, 7, 8", "0, 77777, w, 0, 0, 4"],
  fractions: ["1, 2.5, -0.5, 4", "5, 6.75, 7, 8.5", "0, 77777, w, 0, 0, 4"],
  "-0, NaN and infinity": ["-0, NaN, Infinity, 4", "-0, 6, NaN, -Infinity", "0, 77777, w, 0, 0, 4"],
  "zeros alone": ["-0, -0", "-0, -0", "0, -1, w, 0, -0, 2"],
  "an undefined element": ["1, 2, undefined, 4", "5, undefined, 7, 8", "0, 77777, w, 0, 0, 4"],
  "a read and a store behind the end": ["1, 2, 3", "5, 6", "0, 77777, w, 0, 0, 5"],
  "a start in front of the array": ["1, 2, 3", "5, 6", "-2, 77777, w, -1, 0, 5"],
  "a start between two elements": ["1, 2, 3", "5, 6, 7", "0.5, 77777, w, 1, 0, 2"],
  "a start at -0": ["1, 2, 3", "5, 6, 7", "-0, 77777, w, -0, 0, 3"],
  "a count of a fraction": ["1, 2, 3", "5, 6, 7", "0, 77777, w, 0, 0, 2.5"],
  "one number on both sides": [FULL, FULL, "0, 268435455, a, 1, 0, 5"],
};

const callOf = ([of, into, args]: readonly [string, string, string], i: number): string =>
  `function p${i}() { var a = new Limbs([${of}]); var w = new Limbs([${into}]);
    var c = a.am(${args}); return show(c) + "|" + a.text() + "|" + w.text(); }`;

/** A loop of numbers in the fields of an object, by what it shows. */
const LOOPS: Readonly<Record<string, string>> = {
  "a hash": "for (let i = 0; i < 9; i++) h = (h * 31 + a[i]) | 0;",
  "a carry that grows past int32":
    "for (let i = 0; i < 9; i++) { const s = a[i] + h; h = (s >> 1) + (s & 65535) * 70000; }",
  "a carry that is subtracted":
    "for (let i = 0; i < 9; i++) { const s = a[i] - h; h = (s & 65535) * -70000 - (s >> 3); }",
  "a carry that can be -0": "for (let i = 0; i < 9; i++) { const s = (a[i] + h) & 1; h = s * -3000000000; }",
  "a carry that is rounded": "for (let i = 0; i < 9; i++) { const s = (a[i] + h) | 0; h = (s | 5) * (s | 7) * 3 + 1; }",
  "a store of the carry": "for (let i = 0; i < 8; i++) { const s = a[i] + h; h = (s >> 2) * 5; a[i] = h; }",
  "a store before the next element is read": "for (let i = 0; i < 8; i++) { a[i + 1] = i; h = (h + a[i]) | 0; }",
  "a condition with a step": "let i = 9; while (i-- > 0) h = (h + a[i] * 3) & 0xffff; h = h * 100 + i;",
  "a store in the condition": "let n = 8, s = 0; while (s = a[n] + h, h = (s >> 2) * 5, a[n] = s & 255, n-- > 0) {}",
  "a condition that writes what is read behind the loop":
    "let i = 0, v = 0; while ((v = a[i]) !== undefined && i < 8) { h = (h + v) | 0; i++; } h = (v | 0) + i * 7 + h / 2;",
  "an index that two loops move":
    "let i = 0; for (; i < 4; i++) h = (h + a[i]) | 0; i += (a[1] & 1) / 2; for (; i < 9; i++) h = (h ^ a[i]) | 0; h += i;",
  "an index that starts again in an outer loop":
    "let i = 0; for (let k = 0; k < 3; k++) { i = k * 2; while (i < k * 2 + 3) { h = (h + a[i]) | 0; i++; } } h += i;",
  "an index that a loop over values moves":
    "let i = 0; for (const v of [3, 1, 2]) { h = (h + a[i] * v) | 0; i += 2; } h += i;",
  "a loop inside of one": "for (let k = 0; k < 3; k++) for (let i = 0; i < 9; i++) h = (h ^ (a[i] + k + h)) >>> 0;",
};
const ELEMENTS = [
  "i * 1234567",
  "i * -987654321",
  "i === 5 ? 0.5 : i",
  "i === 7 ? 2147483648 : i",
  "i === 3 ? -0 : -i",
  "i === 4 ? NaN : i",
];
/** A function that makes the numbers of a list, and a method that runs `body` over them as `a`. */
const methodOf = (list: string, body: string, i: number): string =>
  `Limbs.prototype.loop${i} = function () { var a = this.array; ${body} };
  function p${i}() { var a = new Limbs(${list}); return a.loop${i}() + "|" + a.text(); }`;

const loopMethods = Object.values(LOOPS).flatMap((loop, at) =>
  ELEMENTS.map((element, i) =>
    methodOf(
      `[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => ${element})`,
      `let h = 7; ${loop} return show(h);`,
      at * ELEMENTS.length + i,
    ),
  ),
);

/** Loops of random sums, shifts and products over an array and a carry. The same seed gives the same ones. */
function randomPrograms(count: number, seed: number): string[] {
  let state = seed;
  const below = (n: number): number => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % n;
  };
  const pick = <T>(of: readonly T[]): T => of[below(of.length)]!;
  const elements = ["0", "-0", "1", "-1", "0.5", "2147483647", "-2147483648", "2147483648", "9007199254740992", "NaN"];
  const constants = ["1", "3", "-1", "-5", "255", "16384", "70000", "-3000000", "0"];
  /** An int32 made of what the turn has. */
  const word = (): string =>
    pick([
      () => `(s ${pick([">>", ">>>", "&", "|", "^", "<<"])} ${1 + below(20)})`,
      () => `(a[j] ${pick([">>", "&"])} ${1 + below(20)})`,
      () => `(m ${pick(["|", ">>", "&"])} ${below(9)})`,
    ])();
  const term = (): string => pick([word, () => `${word()} * ${pick(constants)}`, () => `${word()} * ${word()}`])();
  const sum = (): string =>
    `${term()} ${pick(["+", "-"])} ${term()} ${pick(["+", "-", "*"])} ${pick([term(), pick(constants)])}`;
  return Array.from({ length: count }, (_, i) => {
    const list = Array.from({ length: 8 }, () => (below(5) ? `${below(1 << 30) - (1 << 29)}` : pick(elements)));
    const start = pick(["0", "0", "1", "-1", "0.5"]);
    const head = pick(["for (; n-- > 0; )", "while (--n >= 0)", "for (let k = 0; k < n; k++)"]);
    const store = pick(["", `a[j] = ${word()};`, `a[j + 1] = ${sum()};`, "a[j] = c;"]);
    const step = pick(["j++;", "j++;", "j += 2;", "j--;"]);
    return methodOf(
      `[${list}]`,
      `let c = ${pick([...elements, "7"])}, j = ${start}, n = ${below(12)}, m = ${below(1 << 30)};
      ${head} { let s = m * ${pick(["1", "3"])} + a[j] ${pick(["+", "-"])} c; ${pick(["", `m = ${word()};`])}
        c = ${sum()}; ${store} ${step} }
      return show(c) + "|" + show(j) + "|" + n + "|" + show(m);`,
      i,
    );
  });
}

/** Each program answers what it does in the JS engine. */
async function agree(functions: readonly string[]): Promise<void> {
  const source = `${LIMBS}\n${functions.join("\n")}
  function test() { return [${functions.map((_, i) => `p${i}()`).join()}].join("\\n"); }`;
  const answers = (await run(source)).answer.split("\n");
  const expected = engineAnswerOf(source).split("\n");
  expect(functions.filter((_, i) => answers[i] !== expected[i])).toEqual([]);
}

describe("#9479 integers that a loop carries", { timeout: 240_000 }, () => {
  it("multiplies big numbers, whatever the numbers, the carry and the counts are", async () => {
    await agree(Object.values(CALLS).map(callOf));
  });

  const irOf = (method: string): string =>
    annotateIr("main.js", `${LIMBS}\n${method}\nexport function start() { return p0().length; }`);

  /** The IR of the copy, up to the loop behind it. */
  const copyIn = (method: string): string => {
    const ir = irOf(method);
    const own = ir.slice(ir.indexOf("Limbs.prototype.am ="));
    const copy = own.slice(own.indexOf("labeled.block"));
    return copy.slice(0, copy.indexOf("while.loop", copy.indexOf("while.loop") + 1));
  };

  it("keeps the counters in i32 and the carry in i64", () => {
    // Two calls that differ, as the arguments that all calls share are constants (#10912).
    const calls = callOf(CALLS["limbs that are full"]!, 0).replace(
      "return ",
      "c += a.am(1, 77777, w, 1, 5, 4); return ",
    );
    const copy = copyIn(calls);
    expect(copy).toMatch(/i32 = loop\.param name=i#turn/);
    expect(copy).toMatch(/i32 = loop\.param name=j#turn/);
    expect(copy).toMatch(/i64 = slot\.read \$c#turn/);
    expect(copy).toContain("i64.mul");
    expect(copy).not.toContain("call ");
  });

  it.each([
    ["a call that changes something", "while (n-- > 0) { const s = a[n] + c; c = (s >> 2) * 5; a.push(s); }"],
    ["a test behind a store", "while (n-- > 0) { const s = a[n] + c; c = (s >> 2) * 5; a[n] = s; c += a[n + 1] & 1; }"],
  ])("makes no copy for %s", (_, loop) => {
    const body = `let c = 3, n = a.length; ${loop} return show(c);`;
    expect(irOf(methodOf("[1, 2, 3]", body, 0))).not.toMatch(/\b[ckn]#turn/);
  });

  it("keeps a sum that is read as a number an f64", () => {
    const ir = irOf(methodOf("[1, 2, 3]", "let c = 3, n = a.length; while (n-- > 0) c = c + a[n]; return show(c);", 0));
    expect(ir).toMatch(/f64 = loop\.param name=(\S+\.)?c#turn/);
  });

  it("answers what the JS engine does in other loops", async () => {
    await agree(loopMethods);
  });

  it("agrees in random loops", async () => {
    await agree(randomPrograms(60, 9479));
  });
});
