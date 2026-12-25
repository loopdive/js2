// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9117) Random programs whose classes come from a helper that returns a constructor, as `Class.create` of Prototype.js
// does: called for each class, in a loop or by another helper, with classes that inherit, lack `initialize` or get
// another one, and with calls that pass too much, too little or their own `arguments`.

const PROLOGUE = `
var out = "", late = null, count = 0, steps = 0;
function say(what) { out += what + " "; }
function tick() { if (++steps > 50) throw "endless"; }
function attempt(run) { steps = 0; try { say(run()); } catch (e) { say(e instanceof TypeError ? "TypeError" : "" + e); } }
function mix(to, from) { for (var k in from) to[k] = from[k]; return to; }
`;

/** Declarations of `create`, which gives a new class. */
const CREATE = [
  "var Class = { create: function () { return function () { this.initialize.apply(this, arguments); }; } };",
  "var Class = { create: function () { return function (a, b) { this.initialize(a, b); }; } };",
  "var Class = { create: function () { return function () { return this.initialize.apply(this, arguments); }; } };",
  "var Class = { create: function () { return function () { if (this.initialize) this.initialize.apply(this, arguments); }; } };",
  "var Class = { create: function (body) { var made = function () { this.initialize.apply(this, arguments); }; made.prototype.tag = 'made'; return made; } };",
  "var Class = { create: function () { function Made(a) { this.first = a; this.initialize.apply(this, arguments); } return Made; } };",
  "var Class = { create: function () { return function () { arguments[0] = 5; this.initialize.apply(this, arguments); }; } };",
  "var Class = { create: function () { return function (a) { a = 6; this.initialize.apply(this, arguments); }; } };",
  "var Class = { create: function () { var n = 0; return function () { this.n = ++n; this.initialize.apply(this, arguments); }; } };",
  "function plain() { return function () { this.initialize.apply(this, arguments); }; } var Class = { create: function () { return plain(); } };",
];

const NAMES = ["K0", "K1", "K2", "K3"];

export function classProgram(seed: number): string {
  let state = seed * 2654435761 + 12345;
  const below = (limit: number): number => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 3266489917) | 0;
    return ((state >>> 8) & 0xffff) % limit;
  };
  const one = <T>(of: readonly T[]): T => of[below(of.length)]!;
  const value = (): string => one(["1", "2", "0.5", "-3", "7", "x", "y", "'s'", "null", "undefined", "true"]);
  const number = (): string => one(["1", "2", "0.5", "-3", "7"]);
  const args = (most: number): string => Array.from({ length: below(most + 1) }, number).join(", ");
  const initialize = (): string =>
    one([
      "function (x, y) { this.x = x; this.y = y; }",
      "function (x, y) { this.x = x; this.y = y; }",
      "function (x, y) { this.x = x ? x : 0; this.y = y ? y : 0; }",
      "function (x) { this.x = x; this.y = arguments.length; }",
      "function (x, y) { x = 4; this.x = arguments[0]; this.y = y; }",
      "function (x, y) { this.x = x; if (y === undefined) throw 'no y'; this.y = y; }",
      "function (x, y) { this.x = x; this.y = y; return this; }",
      `function (x, y) { tick(); this.x = x; this.y = new ${one(NAMES)}(y, y); }`,
      "function (x, y) { this.set(x, y); }",
      "function () { this.x = 0; this.y = null; }",
      "function (x, y) { this.x = x; this.y = y; if (count++ > 40) return { x: 'other' }; }",
    ]);
  const method = (): string =>
    one([
      "function () { return this.x; }",
      "function (o) { return this.x + (o ? o.x : 0); }",
      "function (o) { this.x = this.x + 1; return this.y; }",
      `function (o) { tick(); return new ${one(NAMES)}(this.x, 1); }`,
      "function (a, b) { return a === undefined ? 'none' : a + b; }",
      "function (o) { throw 'thrown' + this.x; }",
      "function () { tick(); return this.get.apply(this, arguments); }",
      `function (o) { tick(); return ${one(NAMES)}.prototype.get.call(this, o); }`,
      `function (a, b) { tick(); return ${one(NAMES)}.prototype.sum(b, a); }`,
      "function () { return arguments.length; }",
      "function (o) { return this instanceof K1; }",
    ]);
  const body = (): string => {
    const parts = [
      ...(below(12) > 0 ? [`initialize: ${initialize()}`] : []),
      `set: function (x, y) { this.x = x; this.y = y; }`,
      `get: ${method()}`,
      ...(below(4) > 0 ? [`sum: ${below(2) ? "function (a, b) { return a.x * b.x; }" : method()}`] : []),
      ...(below(6) === 0 ? ["toString: function () { return 'text' + this.x; }"] : []),
      ...(below(6) === 0 ? ["z: 3"] : []),
    ];
    return `{ ${parts.join(", ")} }`;
  };
  const define = (name: string, at: number): string => {
    const parent = NAMES[below(Math.max(at, 1))]!;
    const made = `var ${name} = Class.create();`;
    const ways = [
      `${made} ${name}.prototype = ${body()};`,
      `${made} ${name}.prototype = ${body()};`,
      `${made} mix(${name}.prototype, ${body()});`,
      `${made} ${name}.prototype.initialize = ${initialize()}; ${name}.prototype.get = ${method()};`,
    ];
    const heirs = [
      `${made} ${name}.prototype = mix(new ${parent}(1, 2), ${body()});`,
      `${made} ${name}.prototype = mix(Object.create(${parent}.prototype), { get: ${method()} });`,
      `${made} ${name}.prototype = Object.create(${parent}.prototype); ${name}.prototype.initialize = function (x, y) { tick(); ${parent}.prototype.initialize.apply(this, arguments); this.own = x; };`,
      `${made} ${name}.prototype = Object.create(${parent}.prototype); ${name}.prototype.initialize = function (x, y) { tick(); ${parent}.call(this, y, x); };`,
      `var ${name} = ${parent};`,
    ];
    return one(at > 0 && below(3) === 0 ? heirs : ways);
  };
  const make = (): string => `new ${one(NAMES)}(${args(3)})`;
  const use = (): string =>
    one([
      () => `attempt(function () { var o = ${make()}; return o.x + "," + o.y; });`,
      () => `attempt(function () { var o = ${make()}; return o.get(o); });`,
      () => `attempt(function () { var o = ${make()}, p = ${make()}; return o.sum(p, o); });`,
      () => {
        const name = one(NAMES);
        return `attempt(function () { return ${name}.prototype.sum(new ${name}(${number()}, 2), new ${name}(3, 4)); });`;
      },
      () => `attempt(function () { var o = ${make()}; o.set(${value().replace(/[xy]/, "8")}, 1); return o.x; });`,
      () => `attempt(function () { return "" + ${make()}; });`,
      () =>
        `attempt(function () { var o = ${make()}; return (o instanceof ${one(NAMES)}) + "/" + o.z + o.tag + o.first; });`,
      () =>
        `attempt(function () { var s = 0; for (var i = 0; i < 3; i++) s += new ${one(NAMES)}(i, i).x; return s; });`,
      () =>
        `attempt(function () { var all = [${make()}, ${make()}], s = ""; for (var i = 0; i < 2; i++) s += all[i].get(all[0]); return s; });`,
    ])();
  const change = (): string =>
    one([
      () => `${one(NAMES)}.prototype.initialize = ${initialize()};`,
      () => `${one(NAMES)}.prototype.get = ${method()};`,
      () => `${one(NAMES)}.prototype = ${body()};`,
      () => `delete ${one(NAMES)}.prototype.initialize;`,
      () => `${one(NAMES)} = Class.create();`,
      () => `late = function () { ${one(NAMES)}.prototype.initialize = ${initialize()}; };`,
      () => `if (late) late();`,
      () =>
        `var Extra = []; for (var i = 0; i < 2; i++) { Extra[i] = Class.create(); Extra[i].prototype = ${body()}; } attempt(function () { return new Extra[1](1, 2).x; });`,
      () => `attempt(function () { return ${one(NAMES)}.call({ initialize: function (a) { this.q = a; } }, 1); });`,
      () => `attempt(function () { return ${one(NAMES)}(1); });`,
      () => `attempt(function () { return Reflect.construct(${one(NAMES)}, [1, 2]).x; });`,
    ])();
  const uses = Array.from({ length: 6 }, use);
  const changes = below(2) ? [] : Array.from({ length: 1 + below(2) }, change);
  const isEarly = below(3) === 0;
  return [
    PROLOGUE,
    below(2) ? CREATE[0] : one(CREATE),
    ...NAMES.map(define),
    ...(isEarly ? [use()] : []),
    ...changes,
    "export function test() {",
    ...uses,
    ...(below(5) === 0 ? [change(), use()] : []),
    "return out; }",
  ].join("\n");
}
