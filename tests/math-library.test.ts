// #7566 — the Math library agrees with the running node.
//
// One accuracy test, parameterised by subject: a member joins in the change
// that ports it to `src/stdlib/math/`. The expectation is always the running
// node on a generated input set; nothing is stored. Every subject also runs a
// wrong twin (its result scaled by two ulp), which must be reported as
// disagreeing, so each comparison is known to be able to fail.
//
// `pow` (#7665) is compared by two rules, because node's own `pow` changed:
// V8's algorithm up to node 22, the platform's `pow` afterwards. Where every
// correct `pow` returns the same double the rule is `Object.is`; elsewhere it
// is "the same kind of value, at most one ulp from the running node".
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

type Target = "standalone" | "wasi" | "gc";
type Fn = (...args: number[]) => number;
type Args = readonly number[];
type Pair = readonly [number, number];

interface Subject {
  readonly label: string;
  /** Export name; subjects with the same entry share one compiled function. */
  readonly entry: string;
  /** The expression under test, over `x` and (for pairs) `y`. */
  readonly expression: string;
  readonly node: Fn;
  readonly inputs: readonly Args[];
  readonly agrees: (ours: number, node: number) => boolean;
}

const view = new DataView(new ArrayBuffer(8));
function fromWords(hi: number, lo: number): number {
  view.setUint32(0, hi);
  view.setUint32(4, lo);
  return view.getFloat64(0);
}
function bitsOf(x: number): bigint {
  view.setFloat64(0, x);
  return view.getBigInt64(0);
}
function neighbour(x: number, ulps: number): number {
  view.setBigInt64(0, bitsOf(x) + BigInt(ulps));
  return view.getFloat64(0);
}

/** xorshift32 with a fixed seed: the same inputs on every run and every machine. */
function seededRandom(): { next: () => number; unit: () => number } {
  let state = 0x7566abcd;
  const next = (): number => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state;
  };
  return { next, unit: () => next() / 4294967296 };
}

function unaryInputs(): number[] {
  const { next, unit } = seededRandom();
  // Constants, range-reduction thresholds of the reference algorithms, and the extremes.
  const pivots = [
    0,
    1,
    2,
    10,
    0.5,
    Math.E,
    Math.PI,
    Math.LN2,
    Math.LN10,
    Math.SQRT2,
    Math.SQRT1_2,
    709.782712893384,
    745.1332191019411,
    2 ** -28,
    0.34657359027997264,
    1.0397207708399179,
    Number.MAX_VALUE,
    Number.MIN_VALUE,
    2.2250738585072014e-308,
    Number.EPSILON,
    0.4375,
    0.6875,
    0.9749999046325684,
    1.1875,
    2.4375,
    2 ** -27,
    2 ** -57,
    // Where expm1, log1p and the hyperbolic functions change their form (#8996).
    2 ** -54,
    2 ** -29,
    2 ** 28,
    2 ** 53,
    0.292893648147583,
    0.4142136573791504,
    2.000001907348633,
    14.2,
    22,
    38.81622314453125,
    709.7822265625,
    710.4758600739439,
    2 ** 66,
  ];
  const inputs = [NaN, Infinity, -Infinity, -0, 709.78, -745.13, 1e-5, 1e-4, 20, -20, 0.1, 0.3, 1e22];
  for (const pivot of pivots) {
    inputs.push(pivot, -pivot);
    if (pivot > 0) inputs.push(neighbour(pivot, 1), neighbour(pivot, -1), -neighbour(pivot, 1), -neighbour(pivot, -1));
  }
  for (let e = -1074; e <= 1023; e++) inputs.push(2 ** e);
  for (let e = -323; e <= 308; e++) inputs.push(Number(`1e${e}`));
  for (let i = -50; i <= 50; i++) inputs.push(i, i + 0.5);
  for (let i = 0; i < 200; i++) inputs.push(fromWords(next(), next()));
  for (const width of [2, 4, 100, 1500]) for (let i = 0; i < 1000; i++) inputs.push((unit() - 0.5) * width);
  for (let i = 0; i < 2000; i++) inputs.push(unit() * 10 ** Math.floor(unit() * 40 - 20));
  return inputs;
}

/**
 * What the argument reduction of sin, cos and tan adds (#7896): its thresholds, the doubles at and beside the first
 * multiples of pi/2 and beside multiples up to 2^1023, and a million arguments too large for its short path, half of
 * them negative.
 */
function trigInputs(): number[] {
  const { next, unit } = seededRandom();
  const inputs: number[] = [];
  const around = (x: number): void => {
    for (const ulps of [-1, 0, 1]) inputs.push(neighbour(x, ulps), -neighbour(x, ulps));
  };
  for (const hi of [0x3e300000, 0x3e400000, 0x3fd33333, 0x3fd33334, 0x3fe59428, 0x3fe90001, 0x3fe921fc, 0x3ff921fb]) {
    around(fromWords(hi, 0));
  }
  for (const hi of [0x3ff921fc, 0x4002d97c, 0x404921fb, 0x413921fb, 0x413921fc]) around(fromWords(hi, 0));
  for (let n = 1; n <= 4000; n++) around((n * Math.PI) / 2);
  for (let e = 12; e <= 1023; e++) around((Math.floor(unit() * 4096) + 1) * (Math.PI / 2) * 2 ** (e - 12));
  inputs.push(1e22, -1e22, 2 ** 1023, -(2 ** 1023), Number.MAX_VALUE, -Number.MAX_VALUE);
  for (let i = 0; i < 500_000; i++) {
    const magnitude = fromWords(0x413921fc + Math.floor(unit() * (0x7ff00000 - 0x413921fc)), next());
    inputs.push(magnitude, -magnitude);
  }
  return inputs;
}

function pairInputs(): Pair[] {
  const { next, unit } = seededRandom();
  const signed = (values: readonly number[]): number[] => [...values.flatMap((v) => [v, -v]), NaN];
  // Every special value of ES5 15.8.2.13, the interval boundaries of the reference's
  // logarithm (sqrt(3/2), sqrt(3)), and bases one ulp and 2^-20 either side of 1.
  const bases = signed([
    0,
    1,
    2,
    10,
    0.5,
    1.5,
    3,
    Math.E,
    Math.SQRT2,
    Math.SQRT1_2,
    1.224744871391589,
    1.7320508075688772,
    // Where the intervals of the logarithm's table start (#9446).
    fromWords(0x3fe69555, 0),
    neighbour(fromWords(0x3fe69555, 0), -1),
    fromWords(0x3ff69555, 0),
    neighbour(fromWords(0x3ff69555, 0), -1),
    neighbour(1, 1),
    neighbour(1, -1),
    1 + 2 ** -20,
    1 - 2 ** -21,
    1e-320,
    Number.MIN_VALUE,
    2.2250738585072014e-308,
    Number.MAX_VALUE,
    Infinity,
  ]);
  // Odd, even and fractional exponents, and the thresholds of both algorithms: 2^31, 2^53, 2^63, 2^64, +-1024, -1075.
  const exponents = signed([
    0,
    1,
    2,
    3,
    4,
    5,
    17,
    0.5,
    1 / 3,
    1.5,
    2.5,
    1e-10,
    Number.MIN_VALUE,
    1023,
    1024,
    1074,
    1075,
    2 ** 31,
    2 ** 31 + 1,
    2 ** 32,
    2 ** 53 - 1,
    2 ** 53,
    2 ** 53 + 2,
    2 ** 63,
    2 ** 64,
    2 ** 65,
    1e300,
    Number.MAX_VALUE,
    Infinity,
  ]);
  const pairs: Pair[] = [];
  for (const base of bases) for (const exponent of exponents) pairs.push([base, exponent]);
  for (let base = 2; base <= 20; base++) {
    for (let exponent = -22; exponent <= 22; exponent++) pairs.push([base, exponent], [-base, exponent]);
  }
  for (let i = 0; i < 2000; i++) pairs.push([unit() * 100, (unit() - 0.5) * 60]);
  for (let i = 0; i < 1000; i++) pairs.push([unit() * 10 ** Math.floor(unit() * 40 - 20), (unit() - 0.5) * 40]);
  for (let i = 0; i < 500; i++) pairs.push([Math.floor(unit() * 200) - 100, Math.floor(unit() * 40) - 20]);
  for (let i = 0; i < 500; i++) pairs.push([2 ** Math.floor(unit() * 200 - 100), (unit() - 0.5) * 30]);
  for (let i = 0; i < 500; i++) {
    pairs.push([1 + (unit() - 0.5) * 2 ** -Math.floor(unit() * 40), (unit() - 0.5) * 2 ** Math.floor(unit() * 70)]);
  }
  for (let i = 0; i < 500; i++) pairs.push([unit() * 4, (unit() - 0.5) * 2200]);
  // Results on both sides of 2^1021, 2^-1021, the overflow and the last subnormal (#9446).
  for (const [from, to] of [
    [1019, 1025],
    [-1077, -1019],
  ] as const) {
    for (let i = 0; i < 1000; i++) {
      const base = 1.5 + unit() * 100;
      pairs.push([base, (from + unit() * (to - from)) / Math.log2(base)]);
    }
  }
  for (let i = 0; i < 300; i++) pairs.push([fromWords(next() >>> 12, next()), unit() - 0.5]);
  for (let i = 0; i < 500; i++) pairs.push([fromWords(next(), next()), fromWords(next(), next())]);
  return pairs;
}

/** The exponent r when |x| is a normal 2^r. */
function binaryExponentOfPowerOfTwo(x: number): number | undefined {
  view.setFloat64(0, x);
  const field = (view.getUint32(0) >>> 20) & 0x7ff;
  const fractionIsZero = (view.getUint32(0) & 0xfffff) === 0 && view.getUint32(4) === 0;
  return fractionIsZero && field !== 0 && field !== 0x7ff ? field - 1023 : undefined;
}

// Whether x ** y is fixed by the specification's special-value table or is exactly
// representable, so that any `pow` with an error below one ulp returns the same double.
function everyPowAgrees([x, y]: Pair): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x === 0 || y === 0 || Math.abs(x) === 1) return true;
  if (!Number.isInteger(y)) return x < 0;
  const binaryExponent = binaryExponentOfPowerOfTwo(x);
  if (binaryExponent !== undefined) return binaryExponent * y >= -1074 && binaryExponent * y <= 1023;
  if (!Number.isInteger(x) || y < 0 || y > 1023) return false;
  const power = BigInt(Math.abs(x)) ** BigInt(y);
  return power.toString(2).length <= 1024 && BigInt(Number(power)) === power;
}

function kindOf(value: number): string {
  if (value === 0 || !Number.isFinite(value)) return Object.is(value, -0) ? "-0" : String(value);
  return value < 0 ? "negative" : "positive";
}

function sameKindWithinOneUlp(ours: number, node: number): boolean {
  if (kindOf(ours) !== kindOf(node)) return false;
  if (!Number.isFinite(node) || node === 0) return true;
  const distance = bitsOf(ours) - bitsOf(node);
  return distance >= -1n && distance <= 1n;
}

const unary = unaryInputs().map((x): Args => [x]);
const reduced = [...unary, ...trigInputs().map((x): Args => [x])];
const pairs = pairInputs();
const determinedPairs = pairs.filter(everyPowAgrees);
const roundedPairs = pairs.filter((pair) => !everyPowAgrees(pair));

const POW_SPELLINGS: readonly Pick<Subject, "entry" | "expression" | "node">[] = [
  { entry: "pow", expression: "Math.pow(x, y)", node: Math.pow },
  { entry: "exponentiation", expression: "x ** y", node: (x, y) => x! ** y! },
];

// prettier-ignore
const UNARY_MEMBERS = [
  "exp", "log", "round", "sign", "atan", "asin", "acos",
  "expm1", "log1p", "log2", "log10", "cbrt", "sinh", "cosh", "tanh", "asinh", "acosh", "atanh",
] as const;

const unarySubject =
  (inputs: readonly Args[]) =>
  (member: (typeof UNARY_MEMBERS)[number] | "sin" | "cos" | "tan"): Subject => ({
    label: `Math.${member}`,
    entry: member,
    expression: `Math.${member}(x)`,
    node: Math[member] as Fn,
    inputs,
    agrees: Object.is,
  });

const SUBJECTS: readonly Subject[] = [
  ...UNARY_MEMBERS.map(unarySubject(unary)),
  ...(["sin", "cos", "tan"] as const).map(unarySubject(reduced)),
  {
    label: "Math.atan2",
    entry: "atan2",
    expression: "Math.atan2(x, y)",
    node: Math.atan2,
    inputs: pairs,
    agrees: Object.is,
  },
  ...POW_SPELLINGS.flatMap((spelling): Subject[] => [
    {
      ...spelling,
      label: `${spelling.expression}, results every pow agrees on`,
      inputs: determinedPairs,
      agrees: Object.is,
    },
    {
      ...spelling,
      label: `${spelling.expression}, rounded results`,
      inputs: roundedPairs,
      agrees: sameKindWithinOneUlp,
    },
  ]),
];

const twinOf = (entry: string): string => `${entry}_twin`;

async function compileSubjects(target: Target, subjects: readonly Subject[]): Promise<Record<string, Fn>> {
  const functions = new Map(subjects.map((subject) => [subject.entry, subject]));
  const source = [...functions.values()]
    .map(({ entry, expression, inputs }) => {
      const params = ["x", "y"].slice(0, inputs[0]!.length).map((name) => `${name}: number`);
      return `
export function ${entry}(${params}): number { return ${expression}; }
export function ${twinOf(entry)}(${params}): number { return (${expression}) * 1.0000000000000004; }`;
    })
    .join("\n");
  const result = await compile(source, { target });
  if (!result.success) throw new Error(`${target} compile failed: ${JSON.stringify(result.errors)}`);
  const imports = buildImports(result.imports, undefined, result.stringPool);
  const { instance } = await WebAssembly.instantiate(result.binary, imports as WebAssembly.Imports);
  imports.setExports?.(instance.exports as Record<string, Function>);
  return instance.exports as unknown as Record<string, Fn>;
}

const agreesAt =
  (subject: Subject, ours: Fn) =>
  (args: Args): boolean =>
    subject.agrees(ours(...args), subject.node(...args));

/** The inputs on which `ours` does not agree with node under the subject's rule, as readable lines. */
function disagreements(subject: Subject, ours: Fn): string[] {
  const agrees = agreesAt(subject, ours);
  const show = (value: number): string => (Object.is(value, -0) ? "-0" : String(value));
  return subject.inputs
    .filter((args) => !agrees(args))
    .map(
      (args) =>
        `${subject.label} at (${args.map(show)}) = ${show(ours(...args))}, node: ${show(subject.node(...args))}`,
    );
}

function expectAgreement(subject: Subject, exports: Record<string, Fn>): void {
  expect(disagreements(subject, exports[subject.entry]!).slice(0, 10)).toEqual([]);
  // Stops at the first disagreement: a trigonometric member's twin has about a million.
  const twinAgrees = subject.inputs.every(agreesAt(subject, exports[twinOf(subject.entry)]!));
  expect(twinAgrees, `${subject.label}, twin`).toBe(false);
}

describe("#7566 Math library agrees with node", () => {
  for (const entry of new Set(SUBJECTS.map((subject) => subject.entry))) {
    const subjects = SUBJECTS.filter((subject) => subject.entry === entry);
    it(`${subjects[0]!.expression} — standalone, in a module that uses no other member`, async () => {
      const exports = await compileSubjects("standalone", subjects);
      for (const subject of subjects) expectAgreement(subject, exports);
    });
  }

  for (const target of ["wasi"] as const) {
    it(`every ported member — ${target}`, async () => {
      const exports = await compileSubjects(target, SUBJECTS);
      for (const subject of SUBJECTS) expectAgreement(subject, exports);
    });
  }
});
