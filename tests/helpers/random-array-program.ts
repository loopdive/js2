// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9480) Random programs with arrays in fields, variables, parameters and other arrays. Each scenario makes its own arrays,
// so what one does with them says nothing about those of another.

/** Numbers below 1 from `seed` on, the same in every run. */
function randomFrom(seed: number): () => number {
  let state = (seed * 2654435761) >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

const INT32 = ["0", "1", "-1", "7", "2147483647", "-2147483648", "(3 | 0)"];
const NUMBER = [...INT32, "-0", "NaN", "0.5", "2147483648", "1e300", "-Infinity"];
const VALUE = [...NUMBER, "null", "undefined", "'s'", "true", "new P(1, 2)", "[1, 2]"];
const KEYS = ["0", "1", "2", "3", "-1", "0.5", "-0", "NaN", "undefined", "9", "4000000000"];

const PRELUDE = `
function P(x, y) { this.x = x; this.y = y; }
function show(v) {
  if (v === null) return "null";
  if (typeof v === "number") return v === 0 && 1 / v < 0 ? "-0" : String(v);
  if (typeof v === "object") return "object";
  return typeof v + String(v);
}
function tried(f) { try { return f(); } catch (e) { return e instanceof TypeError ? "TypeError" : "error"; } }
`;

function scenario(id: number, next: () => number): string {
  const of = <T>(all: readonly T[]): T => all[Math.floor(next() * all.length)]!;
  const pool = of([INT32, INT32, NUMBER, VALUE]);
  const literal = (): string => {
    const elements = Array.from({ length: Math.floor(next() * 6) }, () => of(pool));
    const hole = next() < 0.1 ? "1, , 2" : undefined;
    return `[${hole ?? elements.join(", ")}]`;
  };
  const other = of([literal, literal, literal, () => "null", () => "undefined", () => "new Array(3)"]);
  const places = [`h.a`, `h.b`, `v`, `g(h)`, `id${id}(v)`, `rows[0]`, `(h.n ? h.a : v)`];
  const read = (place: string): string[] => [
    `log.push(tried(function () { return ${place}.length; }));`,
    `for (var i = 0; i < 4; i++) log.push(tried(function () { return show(${place}[i]); }));`,
    `log.push(tried(function () { return show(${place}[${of(KEYS)}]); }));`,
    `log.push(typeof ${place}, !${place}, ${place} === v, ${place} == null, ${place} === h.a);`,
  ];
  const change = (place: string): string[] => [
    `tried(function () { ${place}[${of(KEYS)}] = ${of(pool)}; });`,
    `log.push(tried(function () { return ${place}.push(${of(pool)}); }));`,
    `log.push(tried(function () { return show(${place}.pop()); }));`,
    `tried(function () { ${place}.length = ${of(["0", "1", "5"])}; });`,
    `tried(function () { ${place}[0]++; });`,
  ];
  const isChanged = next() < 0.4;
  const steps = Array.from({ length: 7 }, () => {
    const place = of(places);
    const step = isChanged && next() < 0.5 ? of(change(place)) : of(read(place));
    return next() < 0.1 ? `h.a = ${next() < 0.5 ? "v" : literal()};` : step;
  });
  return `
function H${id}(n) { this.n = n; this.a = ${literal()}; this.b = ${other()}; }
function id${id}(x) { return x; }
function run${id}(n) {
  function g(o) { return o.${of(["a", "b"])}; }
  var log = [], h = new H${id}(n), v = ${of([() => "h.a", literal, other])()}, rows = [${of(["h.a", "v", literal()])}, ${literal()}];
  ${steps.join("\n  ")}
  log.push(rows.length, tried(function () { return show(rows[1][0]); }));
  return log.join();
}`;
}

/** The program's \`test()\` gives a string. */
export function randomArrayProgram(seed: number, count = 10): string {
  const next = randomFrom(seed);
  const scenarios = Array.from({ length: count }, (_, id) => scenario(id, next));
  const runs = scenarios.map((_, id) => `run${id}(0) + "/" + run${id}(1)`);
  return `${PRELUDE}${scenarios.join("\n")}\nfunction test() { return [${runs.join(", ")}].join("\\n"); }`;
}
