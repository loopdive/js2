// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9702, #9690) Random programs that define accessors on prototypes, and use properties as variables, early and late. */

const CONSTRUCTORS = ["A", "B", "D"];
const KEYS = ["k", "j"];
const NAMES = ["u", "v", "w"];
const HEIRS = [
  "function D(x) { B.call(this, x); } D.prototype = Object.create(B.prototype);",
  "class D extends B { constructor(x) { super(x); } }",
  "function D(x) { this.z = 1; this._x = x; }",
];
const GETTERS = [
  "function () { return this._x; }",
  "function () { return S.p; }",
  "function () { S.q = 3; return this._x + 1; }",
  "function () { return u; }",
  "undefined",
];
const SETTERS = [
  "function (z) { this._x = z; }",
  "function (z) { S.p = z; }",
  "function (z) { u = z; this._x = 1; }",
  "undefined",
];

export function randomAccessorProgram(seed: number): string {
  let state = (seed * 2654435761 + 99) | 0;
  const random = (count: number): number => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 3266489917) | 0;
    return (((state >>> 8) ^ (state >>> 20)) & 0xfffff) % count;
  };
  const pick = <T>(from: readonly T[]): T => from[random(from.length)]!;
  let count = 0;

  const number = (): string => pick(["1", "2.5", "-0", "chance()", "S.p", "S.q", "0"]);
  const value = (): string =>
    pick([number(), number(), `new ${pick(CONSTRUCTORS)}(${number()})`, pick(NAMES), "undefined", "null", "'t'"]);
  const descriptor = (): string =>
    pick([
      `get: ${pick(GETTERS)}`,
      `get: ${pick(GETTERS)}, set: ${pick(SETTERS)}`,
      `set: ${pick(SETTERS)}`,
      `value: ${number()}, writable: true`,
    ]);
  const seen = (code: string): string => `see(function () { ${code} });`;
  const use = (): string =>
    pick([
      seen(`return new ${pick(CONSTRUCTORS)}(1).${pick(KEYS)};`),
      seen(`return ${pick(NAMES)}.${pick([...KEYS, "_x"])};`),
      seen(`return ${pick(NAMES)};`),
      seen(`return S.${pick(["p", "q"])};`),
      seen(`${pick(NAMES)}.${pick(KEYS)} = ${number()}; return ${pick(NAMES)}._x;`),
      seen(`return ${pick(NAMES)}.m(${number()});`),
      seen(`${pick(NAMES)}.${pick(KEYS)} += 1; return S.p;`),
      seen(`var t = ${pick(NAMES)}, r = t && t._x; t = r ? r * 2 : ${pick(NAMES)}; return t;`),
    ]);
  const define = (): string =>
    `Object.defineProperty(${pick(CONSTRUCTORS)}.prototype, "${pick(KEYS)}", { configurable: true, ${descriptor()} });`;
  const store = (): string =>
    pick([
      `define(${pick(CONSTRUCTORS)}, "${pick(KEYS)}", { configurable: true, ${descriptor()} });`,
      `S.${pick(["p", "q"])} = ${number()};`,
      `${pick(["", "var "])}${pick(NAMES)} = ${value()};`,
      `${pick(CONSTRUCTORS)}.prototype.m = function (z) { return ${pick(["this._x + z", "S.p", "z", "this.k"])}; };`,
    ]);
  const nested = (depth: number): string => {
    const code = body(depth);
    const id = ++count;
    return pick([
      `(function () { ${code} })();`,
      `(function (${pick(["", "h", ...NAMES])}) { ${code} })(${value()});`,
      `if (chance() > 1) { ${code} }`,
      `try { ${code} if (chance() > 1) throw 1; ${store()} } catch (e) { ${use()} }`,
      `function f${id}() { ${code} } f${id}();${pick(["", ` f${id}();`])}`,
      `for (var i${id} = 0; i${id} < 2; i${id}++) { ${code} }`,
    ]);
  };
  const statement = (depth: number): string => {
    const kind = random(10);
    return kind < 3 ? use() : kind < 5 ? define() : kind < 7 || depth === 0 ? store() : nested(depth - 1);
  };
  const body = (depth: number): string => Array.from({ length: 2 + random(3) }, () => statement(depth)).join("\n");

  return `var out = "", number = ${seed}, depth = 0, u, v, w, S = {}; S.p = 0.5; ${pick(["", "S.q = 1;"])}
    function A(x) { this._x = x; } function B(x) { this._x = x; this.y = 2; } ${pick(HEIRS)}
    function chance() { number = (number * 75 + 74) % 65537; return number % 4; }
    function define(C, key, descriptor) { Object.defineProperty(C.prototype, key, descriptor); }
    function shown(r) { return typeof r === "object" && r ? (r instanceof A ? "A" : r instanceof B ? "B" : "O") : r === 0 && 1 / r < 0 ? "-0" : String(r); }
    function see(f) {
      if (++depth > 200) return;
      try { out += shown(f()) + ","; } catch (e) { out += (e instanceof TypeError ? "TypeError" : "thrown") + ","; }
    }
    ${Array.from({ length: 5 }, () => statement(2)).join("\n")}
    function test() { ${use()} ${use()} S.p = 7; ${use()} ${use()} return out; }`;
}
