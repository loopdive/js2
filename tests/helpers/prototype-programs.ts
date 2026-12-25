// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9083) Random programs that set and change the prototypes of a few constructors in many ways, in any order, make
// instances in between and call their methods.

/** Ways to make the instances of `child` inherit from `parent`, as declarations of functions with these two parameters. */
const HELPERS = [
  "function h0(c, p) { function F() {} F.prototype = p.prototype; c.prototype = new F(); c.parent = p; }",
  "function h1(c, p) { c.prototype = Object.create(p.prototype); c.prototype.constructor = c; }",
  "function h2(c, p) { c.prototype = new p(1); return c; }",
  "function h3(c, p) { if (count++ % 2) return; c.prototype = Object.create(p.prototype); }",
  "function h4(c, p) { var F = function () {}; F.prototype = p.prototype; var o = new F(); c.prototype = o; c.prototype.m = function () { return 'h4'; }; }",
  "function h5(c, p) { for (var i = 0; i < 2; i++) c.prototype = new p(i); }",
  "function h6(c, p) { c.prototype.m = function () { return 'h6'; }; c.prototype = Object.create(p.prototype); }",
  "function h7(c, p) { var make = function () { c.prototype = new p(7); }; if (count % 2) make(); late = make; }",
  "function h8(c, p) { extend(c.prototype, p.prototype); return c.prototype; }",
  "function h9(c, p) { try { count.none.none; } catch (e) { c.prototype = new p(9); return; } c.prototype = null; }",
  "Object.prototype.inherits = function (p) { function F() {} F.prototype = p.prototype; this.prototype = new F(); };",
];

const PROLOGUE = `
var count = 0, late = null, out = "", key = "m", x0 = null, x1 = null, x2 = null, p0 = null, p1 = null;
function say(what) { out += what + " "; }
function extend(to, from) { for (var k in from) to[k] = from[k]; return to; }
function swap(c) { c.prototype.m = function () { return "swap" + this.v; }; }
function A(v) { this.v = v; } function B(v) { this.v = v; } function C(v) { this.v = v; this.w = null; }
function D(v) { A.call(this, v); }
function make() { return function (v) { if (this.init) this.init(v); else this.v = v; }; }
var E = make(), G = make(); E.prototype = { init: function (v) { this.v = -v; } };
function use(o) { try { say(o.m(1)); } catch (e) { say("no m"); } try { say(o.n(o)); } catch (e) { say("no n"); } }
function useA(v) { use(new A(v)); } function useB(v) { var b = new B(v); try { say(b.m()); } catch (e) { say("-"); } }
function useC(v) { var c = new C(v); try { say(c.n(c)); } catch (e) { say("-"); } }
function useE(v) { use(new E(v)); } function useG(v) { var g = new G(v); try { say(g.m(5)); } catch (e) { say("-"); } }
function useD(v) { var d = new D(v); try { say(d.m(2) + d.m(3)); } catch (e) { say("-"); } }
`;

export function prototypeProgram(seed: number): string {
  let state = seed * 2654435761 + 12345;
  const below = (limit: number): number => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 3266489917) | 0;
    return ((state >>> 8) & 0xffff) % limit;
  };
  const one = <T>(of: readonly T[]): T => of[below(of.length)]!;
  let functions = 0;
  const rare = Array.from({ length: below(4) }, () => 16 + below(19));
  const method = (): string => {
    const id = ++functions;
    return one([
      `function (a) { return "f${id}" + this.v; }`,
      `function () { return ${id}; }`,
      `function (o) { return this.v === o ? null : this.v; }`,
    ]);
  };
  const anyOne = (): string => one(["A", "A", "B", "B", "C", "D", "E", "G"]);
  const statement = (isUse: boolean, depth = 0): string => {
    const [c, p, k] = [anyOne(), anyOne(), one(["m", "n"])];
    const helper = below(HELPERS.length - 1);
    const ways: (() => string)[] = [
      () => `${c}.prototype.${k} = ${method()};`,
      () => `${c}.prototype.${k} = ${method()};`,
      () => `${c}.prototype.${k} = ${method()};`,
      () => `h${helper}(${c}, ${p});`,
      () => `h${helper}(${c}, ${p});`,
      () => `h0(${c}, ${p});`,
      () => `${c}.inherits(${p});`,
      () => `${c}.inherits(${p});`,
      () => `${c}.prototype = new ${p}(${below(5)});`,
      () => `${c}.prototype = Object.create(${p}.prototype);`,
      () => `${c}.prototype = { ${k}: ${method()} };`,
      () => `${c}.prototype = extend(new ${p}(3), { ${k}: ${method()} });`,
      () => `${c}.prototype = extend(Object.create(${p}.prototype), { ${k}: ${method()} });`,
      () => `use(new ${c}(${below(9)}));`,
      () => `use${c}(${below(9)});`,
      () => `use${c}(${below(9)});`,
      () => `var x${below(3)} = new ${c}(1);`,
      () => `if (x${below(3)}) use(x${below(3)});`,
      () => `var p${below(2)} = ${c}.prototype;`,
      () => `if (p0) p0.${k} = ${method()};`,
      () => `${c}.prototype[key] = ${method()};`,
      () => `Object.assign(${c}.prototype, { ${k}: ${method()} });`,
      () => `Object.setPrototypeOf(${c}.prototype, { ${k}: ${method()} });`,
      () =>
        `Object.defineProperty(${c}.prototype, "${k}", { get: function () { return ${method()}; }, configurable: true });`,
      () => `delete ${c}.prototype.${k};`,
      () => `swap(${c});`,
      () => `late = function () { swap(${c}); };`,
      () => `if (late) late();`,
      () => `[${c}, ${p}].forEach(function (each) { each.prototype.${k} = ${method()}; });`,
      () => `h${helper}(${c}, ${p}), h${below(HELPERS.length - 1)}(${p}, ${c});`,
      () => `h${helper}.call(null, ${c}, ${p});`,
      () => `(count % 2 ? h1 : h0)(${c}, ${p});`,
      () => `(function (c) { c.prototype.${k} = ${method()}; use(new c(4)); })(${c});`,
      () => `${c}.prototype = h2(${p}, ${c}).prototype;`,
      () => `Object.freeze(${c}.prototype);`,
    ];
    // What breaks most proofs is in some programs only, so that others keep some.
    const way = below(9) < rare.length ? one(rare) : isUse ? 13 + below(3) : below(13);
    const text = ways[way]!();
    if (depth > 0 || below(14) > 0) return text;
    return one([
      `if (count++ % ${1 + below(3)} === 0) { ${text} ${statement(isUse, 1)} }`,
      `for (var i = 0; i < 2; i++) { ${text} }`,
      `try { ${text} } catch (e) { count++; }`,
      `late = function () { ${text} };`,
    ]);
  };
  // Most programs set the prototypes before they make instances.
  const [definitions, isMixed] = [4 + below(9), below(3) === 0];
  const body = Array.from({ length: definitions + 5 }, (_, at) =>
    statement(isMixed ? below(2) > 0 : at >= definitions),
  );
  const end = `export function test() { if (late) try { late(); useA(1); } catch (e) {}
    useA(1); useB(2); useC(3); useD(4); useE(5); useG(6); return out; }`;
  // A cycle of prototypes and a frozen object end the program: what it did until then counts.
  const code = body.join("\n");
  const helpers = HELPERS.filter((helper) => code.includes(/h\d|inherits/.exec(helper)![0]));
  return [PROLOGUE, ...helpers, code, end].join("\n");
}
