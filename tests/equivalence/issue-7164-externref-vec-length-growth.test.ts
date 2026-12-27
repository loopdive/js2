// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7164 — `g.length = n` on an `any[]` that grows it adds holes, and every
// read, method and callback after it answers as in Node. The array may have
// other names (a typed parameter, a field, an alias, a reassigned `let`): the
// GUARDS below check that every name sees every store.
//
// The generated sweeps live in issue-7164-generated-sweeps.test.ts,
// issue-7164-marker-leaks.test.ts and issue-7164-escape-and-target-sweeps.test.ts.
import { describe } from "vitest";
import { type Row, programsAgreeWithNode, rowsAgreeWithNode } from "../helpers/rows-in-one-module.js";

const PROGRAMS: Record<string, string> = {
  // The issue's program: grow within the capacity `push` reserved.
  grow: `const g: any[] = []; g.push("y"); g.length = 3;`,
  // Shrink to zero, then grow (the shrink fill already marked the slots).
  zeroGrow: `const g: any[] = []; g.push("y"); g.push("z"); g.length = 0; g.length = 2;`,
  // Grow past the capacity, push into the grown range's end, grow again.
  growBig: `const g: any[] = []; g.push("y"); g.length = 9; g.push("z"); g.length = 12;`,
  // The append shape: an element write bumps length before the length store.
  append: `const g: any[] = ["a"]; g[1] = "b"; g.length = 2; g[g.length] = "c"; g.length = g.length;`,
  // Other sources of holes.
  del: `const g: any[] = []; g.push("y"); g.push("x"); g.push("z"); delete g[1];`,
  newArray: `const g: any[] = new Array(3); g[0] = "y";`,
};

const READS: Record<string, string> = {
  index: `String(g[1])`,
  in: `String(1 in g) + String(2 in g)`,
  hasOwnProperty: `String(g.hasOwnProperty(1))`,
  forIn: `(() => { let s = ""; for (const k in g) s += k + ","; return s; })()`,
  join: `g.join("|")`,
  forEach: `(() => { let n = 0; g.forEach(() => { n++; }); return String(n); })()`,
  map: `(() => { const m = g.map((x: any) => "m" + x); return m.length + ":" + (1 in m) + ":" + m.join("|"); })()`,
  objectKeys: `Object.keys(g).join(",")`,
  json: `JSON.stringify(g)`,
  spread: `(() => { const s = [...g]; return s.length + ":" + (1 in s) + ":" + String(s[1]); })()`,
  entries: `(() => { let r = ""; for (const [i, v] of g.entries()) r += i + "=" + String(v) + ","; return r; })()`,
  sort: `(() => { g.sort(); return g.join("|"); })()`,
};

describe("#7164 reads after growth", () => {
  rowsAgreeWithNode(
    Object.entries(PROGRAMS).flatMap(([program, setup]) =>
      Object.entries(READS).map(([name, read]): Row => [`${program}: ${name}`, `${setup} return ${read};`]),
    ),
  );
});

// Every alias must observe every store.
const GUARDS: Record<string, { pre?: string; body: string }> = {
  paramTypedStr: {
    pre: "function f(a: string[]): void { a.push('p'); }",
    body: "const xs: any[] = []; xs.push('a'); xs.length = 3; f(xs); xs.push('c'); return xs.length+':'+JSON.stringify(xs);",
  },
  paramTypedStrBefore: {
    pre: "function f(a: string[]): void { a.push('p'); }",
    body: "const xs: any[] = []; xs.push('a'); f(xs); xs.length = 4; f(xs); return xs.length+':'+JSON.stringify(xs);",
  },
  objFieldTyped: {
    body: "const o: { items: string[] } = { items: [] }; const xs: any[] = []; xs.push('a'); o.items = xs; xs.length = 3; o.items.push('b'); return JSON.stringify(xs)+'/'+JSON.stringify(o.items);",
  },
  nestedArrAlias: {
    body: "const xs: any[] = []; xs.push([1]); const ys: number[][] = xs; xs.length = 3; ys.push([2]); return xs.length+':'+ys.length+':'+JSON.stringify(xs);",
  },
  curBPattern: {
    body: "const a: any[] = []; a.push('a'); const b: any[] = []; b.push('b'); let cur: any[] = a; cur.length = 3; cur = b; cur.length = 2; cur.push('x'); return JSON.stringify(a)+JSON.stringify(b);",
  },
  boolTypedAlias: {
    body: "const xs: any[] = []; xs.push(true); const ys: boolean[] = xs; xs.length = 3; ys.push(false); return xs.length+':'+ys.length;",
  },
  elemRefTypedAlias: {
    pre: "class P { constructor(public v: number) {} }",
    body: "const xs: any[] = []; xs.push(new P(1)); const ys: P[] = xs; xs.length = 3; ys.push(new P(2)); return xs.length+':'+ys.length;",
  },
  aliasTypedStr: {
    body: "const xs: any[] = []; xs.push('a'); const ys: string[] = xs; xs.length = 5; ys.push('b'); xs.push('c'); return xs.length+':'+ys.length;",
  },
  shadowString: {
    pre: "function String(a: string[]): string { a.push('z'); return ''; }",
    body: "const xs: any[] = []; xs.push('a'); xs.length = 3; String(xs); xs.push('c'); return xs.length + ':' + JSON.stringify(xs);",
  },
  spreadAfterShrinkInc: {
    body: "const g: any[] = []; g.push('y'); g.push('z'); g.length = 1; g.length++; const s = [...g]; return s.length + ':' + (1 in s) + ':' + JSON.stringify(Object.keys(s));",
  },
  toReversedAfterShrinkInc: {
    body: "const g: any[] = []; g.push('y'); g.push('z'); g.length = 1; g.length++; g.length++; const t = g.toReversed(); let p = ''; for (let i = 0; i < t.length; i++) p += (i in t) ? 'P' : 'H'; return p + String(t[0]);",
  },
  lengthUpdateValues: {
    body: "const g: any[] = []; g.push('y'); const a = g.length++; const b = ++g.length; const c = (g.length += 2); const d = (g.length -= 1); const e = g.length--; return [a, b, c, d, e, g.length, String(g[1])].join(',');",
  },
  lengthUpdateRangeError: {
    body: "const g: any[] = []; g.push('y'); try { g.length -= 5; return 'no'; } catch (e) { return (e instanceof RangeError) + ':' + g.length; }",
  },
  nonWritableMinusEq: {
    body: "const g: any[] = ['a', 'b']; Object.defineProperty(g, 'length', { writable: false }); try { g.length -= 1; return 'no:' + g.length; } catch (e) { return (e instanceof TypeError) + ':' + g.length; }",
  },
  nonConfigurableElementDec: {
    body: "const g: any[] = ['a', 'b']; Object.defineProperty(g, 1, { value: 'b', configurable: false }); try { g.length--; return 'no:' + g.length; } catch (e) { return (e instanceof TypeError) + ':' + g.length; }",
  },
  findNotFoundIsUndefined: {
    body: "const g: any[] = []; g.push('a'); g.length = 3; const h: any[] = ['a', 1]; return String(g.find((x: any) => x === 'zz') === undefined) + String(g.findLast((x: any) => x === 'zz') === undefined) + String(h.find(() => false) === undefined) + String(h.findLast(() => false) === undefined);",
  },
  incOnlyAny: {
    body: "const g: any[] = ['a', 'b']; g.length++; return String(g[2]) + ':' + g.length;",
  },
  incOnlyMixed: {
    body: "const g: any[] = []; g.push('a'); g.push(1); g.length++; return String(g[2]) + ':' + g.length + ':' + [...g].length;",
  },
  pushPopIncSpread: {
    pre: "function fd(...r: any[]): any[] { return r; }",
    body: "const g: any[] = []; g.push('y'); g.push('z'); g.pop(); g.length++; return String(fd(...g)[1]) + ':' + g.length;",
  },
  chainPreInc: {
    body: "const o = { p: { arr: ['a'] as any[] } }; const v = ++o.p.arr.length; return v + ':' + o.p.arr.length;",
  },
  plusEqSwitched: {
    body: "const g: any[] = []; g.push('y'); g.length = 2; g.length += 2; return String(g[3]) + ':' + g.length;",
  },
  fromIndexGrowsBacking: {
    body: "const g: any[] = []; g.push('a'); g.push('b'); g.length = 2; const fi: any = { valueOf(): number { g.length = 40; g[1] = 'Q'; return 0; } }; const fj: any = { valueOf(): number { g.length = 90; g[3] = 'R'; return 0; } }; return String(g.indexOf('Q', fi)) + ':' + g.includes('R', fj);",
  },
  mixedGrowSearch: {
    body: "const g: any[] = ['a', 1]; g.length = 4; const t = (b: boolean): string => (b ? 'T' : 'F'); return [g.indexOf(undefined), g.lastIndexOf(undefined), t(g.some((x: any) => x === undefined)), t(g.every((x: any) => x !== undefined)), g.filter((x: any) => x === undefined).length].join(',');",
  },
  mixedGrowIn: {
    body: "const g: any[] = ['a', 1]; g.length = 4; return (3 in g ? 'T' : 'F') + (g.hasOwnProperty(3) ? 'T' : 'F') + g.length;",
  },
  paramGrow: {
    pre: "function p(g: any[]): string { g.length = 4; return [g.indexOf(undefined), g.some((x: any) => x === undefined) ? 'T' : 'F', 3 in g ? 'T' : 'F', g.length].join(','); }",
    body: "return p(['a', 1]);",
  },
  literalGrowIn: {
    body: "const g: any[] = ['a', 'b']; g.length = 4; return (3 in g ? 'T' : 'F') + g.filter((x: any) => x === undefined).length;",
  },
  pushGrowSearch: {
    body: "const g: any[] = []; g.push('a'); g.length = 3; return (g.includes(undefined) ? 'T' : 'F') + g.indexOf('zz') + ',' + g.lastIndexOf('a') + ',' + g.indexOf('a');",
  },
  pushGrowIndexOfUndefined: {
    body: "const g: any[] = []; g.push('a'); g.length = 3; return String(g.indexOf(undefined));",
  },
  literalGrowSearch: {
    body: "const g: any[] = ['a', 'b']; g.length = 4; return g.indexOf(undefined) + (g.includes(undefined) ? 'T' : 'F');",
  },
  cbArrayParamForEach: {
    body: "const g: any[] = []; g.push('a'); g.length = 3; g.forEach((v, i, arr) => { if (i === 0) arr.length = 5; }); return String(g[4]);",
  },
  cbArrayParamMap: {
    body: "const g: any[] = []; g.push('a'); g.length = 2; const r = g.map((v, i, a) => { if (i === 0) a.length = 20; return String(v); }); return String(g.length) + ':' + String(g[19]) + ':' + r.length;",
  },
  cbArrayParamFnExpr: {
    body: "const g: any[] = []; g.push('a'); g.length = 2; g.some(function (v, i, a) { a.length = 9; return true; }); return String(g.length) + String(g[8]);",
  },
  cbArrayParamPlusEq: {
    body: "const g: any[] = []; g.push('a'); g.length = 2; g.forEach((v, i, a) => { if (i === 0) a.length += 7; }); return String(g.length) + String(g[8]);",
  },
  cbArrayParamNamed: {
    body: "const g: any[] = []; g.push('a'); g.length = 2; const cb = (v: any, i: number, a: any[]) => { if (i === 0) a.length = 9; }; g.forEach(cb); return String(g.length) + String(g[8]);",
  },
  getterGrowSome: {
    body: "const g: any[] = []; g.push('a'); g.length = 2; const o = { get x() { g.length = 50; g[1] = 'B'; return 0; } }; return String(g.some((v, i) => o.x === 0 && v === 'B'));",
  },
  getterGrowFindIndex: {
    body: "const g: any[] = []; g.push('a'); g.length = 2; const o = { get x() { g.length = 50; g[1] = 'B'; return 0; } }; const r = g.findIndex((v, i) => o.x + i === 1 && v === 'B'); return String(r) + ':' + g.length;",
  },
  closureIndexOf: {
    body: "const g: any[] = ['a', 'b']; const f = (x: any) => g.indexOf(x); return String(f('b'));",
  },
  wrapParenForEach: {
    body: "const g: any[] = []; g.push('a'); g.length = 2; (g).forEach((v, i, a) => { if (i === 0) a.length = 9; }); return String(g[8]);",
  },
  wrapNonNullForEach: {
    body: "const g: any[] = []; g.push('a'); g.length = 2; g!.forEach((v, i, a) => { if (i === 0) a.length = 9; }); return String(g[8]);",
  },
  wrapAsForEach: {
    body: "const g: any[] = []; g.push('a'); g.length = 2; (g as any[]).forEach((v, i, a) => { if (i === 0) a.length = 9; }); return String(g[8]);",
  },
  wrapReverseForEach: {
    body: "const g: any[] = []; g.push('a'); g.length = 2; g.reverse().forEach((v, i, a) => { if (i === 0) a.length = 9; }); return String(g[8]);",
  },
  wrapOrMap: {
    body: "const g: any[] = []; g.push('a'); g.length = 2; (g || g).map((v, i, a) => { if (i === 0) a.length = 9; return v; }); return String(g[8]);",
  },
  wrapElementForEach: {
    body: "const g: any[] = []; g.push('a'); g.length = 2; g['forEach']((v: any, i: number, a: any[]) => { if (i === 0) a.length = 9; }); return String(g[8]);",
  },
  inAfterGrow: {
    body: "const g: any[] = []; g.push('a'); g.length = 3; return String(2 in g);",
  },
  calleeParenForEach: {
    body: "const g: any[] = []; g.push('a'); g.length = 2; (g.forEach)((v, i, a) => { if (i === 0) a.length = 9; }); return String(g[8]) + g.length;",
  },
  calleeCommaForEach: {
    body: "const g: any[] = []; g.push('a'); g.length = 2; try { (0, g.forEach)((v: any, i: number, a: any[]) => { if (i === 0) a.length = 9; }); } catch (e) { return 'TypeError'; } return String(g[8]) + g.length;",
  },
  calleeReverseAlias: {
    body: "const g: any[] = []; g.push('a'); g.length = 2; const h = (g.reverse)(); h.length = 9; return String(g[8]) + g.length;",
  },
  elemFillAlias: {
    body: "const g: any[] = []; g.push('a'); g.length = 2; const h = g['fill']('f', 5); h.length = 9; return String(g[8]) + g.length;",
  },
  spreadShrinkGrow: {
    body: "const g: any[] = []; g.push('y'); g.push('z'); g.length = 1; g.length = 3; const s = [...g]; return s.length+':'+(1 in s)+':'+String(s[1]);",
  },
};

describe("#7164 share-group guards", () => {
  programsAgreeWithNode(
    Object.entries(GUARDS).map(([name, { pre = "", body }]) => [
      name,
      `${pre}\nexport function test(): string { ${body} }`,
    ]),
  );
});

// Every reader of the elements after a grow.
const READER_PRELUDE = `
function f3(a: any, b: any, c: any): string { return String(a) + String(b) + String(c) + (b === undefined); }
function restIn(...r: any[]): string { let s = ""; for (let i = 0; i < r.length; i++) s += (i in r) + "=" + String(r[i]) + ","; return s; }
class C2 { s: string; constructor(a: any, b: any) { this.s = String(a) + String(b) + (b === undefined); } }
class K2 { m(a: any, b: any): string { return String(a) + String(b) + (b === undefined); } }
class D2 extends C2 { constructor(...r: any[]) { super(...r); } }
function h2(a: any, b: any): string { return String(a) + String(b) + (b === undefined); }
`;
const GROW = `const g: any[] = []; g.push("y"); g.length = 3;`;
const READERS: Record<string, string> = {
  callSpread: `f3(...g)`,
  newSpread: `new C2(...g).s`,
  methodSpread: `new K2().m(...g)`,
  superSpread: `new D2(...g).s`,
  restParam: `restIn(...g)`,
  literalMidSpread: `(() => { const s: any[] = [0, ...g, 9]; return s.length + ":" + String(s[1]) + ":" + String(s[2]) + ":" + (2 in s); })()`,
  arrayOf: `(() => { const a = Array.of(...g); return a.length + ":" + (2 in a) + ":" + String(a[2]); })()`,
  arrayFrom: `(() => { const a = Array.from(g); return a.length + ":" + (2 in a) + ":" + String(a[2]); })()`,
  apply: `(h2 as any).apply(null, g)`,
  mathMax: `String(Math.max(...g))`,
  concat: `(() => { const t = g.concat(["z"]); return t.length + ":" + (1 in t) + ":" + String(t[1]) + ":" + String(t[3]); })()`,
  slice: `(() => { const t = g.slice(); return t.length + ":" + (1 in t) + ":" + String(t[1]); })()`,
  spliceResult: `(() => { const r = g.splice(1, 2); return r.length + ":" + (0 in r) + ":" + String(r[0]) + ":" + g.length; })()`,
  destructureDefault: `(() => { const [a, b = "d", c = "e"] = g; return String(a) + String(b) + String(c); })()`,
  destructureRest: `(() => { const [a, ...rest] = g; return rest.length + ":" + (0 in rest) + ":" + String(rest[0]); })()`,
  forOf: `(() => { let s = ""; for (const v of g) s += String(v) + (v === undefined) + ","; return s; })()`,
  valuesSpread: `(() => { const t = [...g.values()]; return t.length + ":" + (1 in t) + ":" + String(t[1]); })()`,
  entriesSpread: `(() => { const t = [...g.entries()]; return t.length + ":" + String(t[1][1]); })()`,
  indexOfIncludes: `String(g.indexOf(undefined)) + String(g.includes(undefined)) + String(g.lastIndexOf(undefined))`,
  joinSep: `g.join("-")`,
  toStringCall: `g.toString()`,
  stringCall: `String(g)`,
  template: "`${g}`",
  concatString: `"" + g`,
  find: `String(g.find((v: any, i: number) => i === 1)) + ":" + g.findIndex((v: any) => v === undefined)`,
  findLast: `String(g.findLast((v: any) => true)) + ":" + g.findLastIndex((v: any) => v === undefined)`,
  filter: `(() => { const t = g.filter((v: any) => true); return t.length + ":" + t.join(","); })()`,
  reduce: `g.reduce((a: any, v: any) => a + String(v), "") + ":" + g.reduceRight((a: any, v: any) => a + String(v), "")`,
  someEvery: `String(g.some((v: any) => v === undefined)) + String(g.every((v: any) => v !== undefined))`,
  at: `String(g.at(1)) + (g.at(1) === undefined) + String(g.at(-1))`,
  pop: `(() => { const v = g.pop(); return String(v) + (v === undefined) + g.length; })()`,
  shift: `(() => { const a = g.shift(); const b = g.shift(); return String(a) + String(b) + (b === undefined) + g.length; })()`,
  objectValues: `Object.values(g).length + ":" + Object.entries(g).length`,
  elementRead: `typeof g[1] + (g[1] === undefined) + (g[1] == null) + "x" + g[2]`,
  anyJoin: `(() => { const a: any = g; return a.join("-"); })()`,
};

describe("#7164 readers after growth", () => {
  rowsAgreeWithNode(
    Object.entries(READERS).map(([name, read]) => [name, `${GROW} return ${read};`]),
    { prelude: READER_PRELUDE },
  );
});

// (#7164 r5) A callback that grows the receiver — by `length =` (which can
// now reallocate the backing) or by `push` (which always could) — must have
// the loop see its later writes: the callback loops re-read the backing array
// every iteration.
const CB_GROW: Record<string, readonly [string, string]> = {
  len: ["g.length = 6; g[1] = 'q';", "g.length = 6; g[0] = 'q';"],
  push: [
    "g.push(1); g.push(2); g.push(3); g.push(4); g.push(5); g[1] = 'q';",
    "g.push(1); g.push(2); g.push(3); g.push(4); g.push(5); g[0] = 'q';",
  ],
};
const CB_SETUP = "const g: any[] = []; g.push('y'); g.push('z');";
const cbCases = (m: string, r: string): Record<string, string> => ({
  map: `const t = g.map((v: any, i: number) => { if (i === 0) { ${m} } return String(v); }); return t.slice(0, 2).join('|');`,
  forEach: `let s = ''; g.forEach((v: any, i: number) => { if (i === 0) { ${m} } if (i < 2) s += String(v) + ','; }); return s;`,
  filter: `const t = g.filter((v: any, i: number) => { if (i === 0) { ${m} } return i < 2; }); return t.join('|');`,
  reduce: `return g.reduce((a: string, v: any, i: number) => { if (i === 0) { ${m} } return i < 2 ? a + String(v) : a; }, '');`,
  reduceRight: `return g.reduceRight((a: string, v: any, i: number) => { if (i === 1) { ${r} } return i < 2 ? a + String(v) : a; }, '');`,
  find: `return String(g.find((v: any, i: number) => { if (i === 0) { ${m} } return i === 1; }));`,
  findIndex: `return String(g.findIndex((v: any, i: number) => { if (i === 0) { ${m} } return v === 'q'; }));`,
  findLast: `return String(g.findLast((v: any, i: number) => { if (i === 1) { ${r} } return i === 0; }));`,
  findLastIndex: `return String(g.findLastIndex((v: any, i: number) => { if (i === 1) { ${r} } return v === 'q'; }));`,
  some: `let s = ''; g.some((v: any, i: number) => { if (i === 0) { ${m} } if (i < 2) s += String(v); return i >= 1; }); return s;`,
  every: `let s = ''; g.every((v: any, i: number) => { if (i === 0) { ${m} } s += String(v); return i < 1; }); return s;`,
  flatMap: `const t = g.flatMap((v: any, i: number) => { if (i === 0) { ${m} } return [String(v)]; }); return t.slice(0, 2).join('|');`,
  sort: `let once = true; g.sort((a: any, b: any) => { if (once) { once = false; ${m} } return 0; }); return g.slice(0, 2).join('|') + g.length;`,
  join: `const o = { toString(): string { ${m} return 'o'; } }; g[0] = o; return g.join('|').slice(0, 5);`,
});
describe("#7164 callbacks that grow the array", () => {
  rowsAgreeWithNode(
    Object.entries(CB_GROW).flatMap(([form, [m, r]]) =>
      Object.entries(cbCases(m, r)).map(
        ([method, body]): Row => [`${method}, grown by ${form}`, `${CB_SETUP} ${body}`],
      ),
    ),
  );
});
