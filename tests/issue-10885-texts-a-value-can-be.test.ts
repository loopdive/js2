// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10885: the analysis knows the few texts that a value can be, and does at compile time what the language makes of them,
 * as `PropertyBinding` of three.js cuts the name of a field out of ".position".
 */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { placesIn } from "../src/ir/classes/sealed-places.js";
import { comparedWithNode } from "./helpers/functions-that-run.js";
import { check } from "./helpers/sealed-programs.js";

/** The keys of each access of the program under a name that is not spelled there. */
function keysIn(source: string): Record<string, string> {
  const files = { "./a.js": source };
  const { entryFile, checker } = analyzeMultiSource(files, "./a.js", undefined, { allowJs: true });
  const known = knownTypes(entryFile, checker, { isCompiled: true, isScript: true })!;
  return Object.fromEntries(
    placesIn(entryFile).accesses.flatMap((access) =>
      "argumentExpression" in access ? [[access.getText(), known.keysOf(access).map(String).sort().join()]] : [],
    ),
  );
}

const names = (count: number): string => Array.from({ length: count }, (_, i) => `f("n${i}")`).join(";");

/** The keys of `o[k]` in each program. What an array holds is read with an undefined, for an index that it lacks. */
const KEYS: Record<string, string> = {
  "function f(k){return o[k]} f('a');f('b')": "a,b",
  "function f(k){return o[k]} f('a'+'b')": "ab",
  "function f(k,n){return o[k]} f(`a${'b'}c`)": "abc",
  "function f(k){return o[k]} f(/\\.(\\w+)$/.exec('.position')[1])": "position,undefined",
  "function f(k){return o[k]} f(/^(a)$/u.exec('a')[1])": "a,undefined",
  "function f(k){return o[k]} f(/^(b)$/v.exec('b')[1])": "b,undefined",
  "function f(k){return o[k]} function g(s){f(new RegExp('(a)',s).exec('Aa')[1])} g();g('i')": "A,a,undefined",
  "function f(k){return o[k]} f(new RegExp('(' + 'b' + ')').exec('abc')[1])": "b,undefined",
  "function f(k){return o[k]} f(/x/.source.replace('x','y'))": "y",
  "function f(k){return o[k]} f('aB'.trim().toLowerCase().concat('c','d'))": "abcd",
  "function f(k){return o[k]} f('a-b'.replaceAll('-',''));f('ab'.toUpperCase())": "AB,ab",
  "function f(k){return o[k]} function g(t){f(/(a|b)/.exec(t)[1])} g('xa');g('xb')": "a,b,undefined",
  "function f(k){switch(k){case 'a':return o[k]}} f('a')": "a",
};
/** Programs in which the analysis must not tell. */
const UNTOLD: readonly string[] = [
  "function f(k){return o[k]} f('a'.concat(...[1,2]))",
  "function f(k){return o[k]} f('a'.concat(1))",
  `function f(k){return o[k]} ${names(9)}`,
  "function f(k){return o[k]} f('a b')",
  "function f(k){return o[k]} f('a');f(String(Math.random()))",
  "function f(k){return o[k]} var r=/(a|b)/g;f(r.exec('ab')[1]);f(r.exec('ab')[1])",
  "function f(k){return o[k]} var r=/(a)/y;f(r.exec('ab')[1])",
  "function f(k){return o[k]} var r=/(a)/;r.compile('(b)');f(r.exec('ab')[1])",
  "class R extends RegExp{} function f(k){return o[k]} var r=new R('(a)');r.compile('(b)');f(r.exec('ab')[1])",
  "function f(k){return o[k]} f(/(a+)+$/.exec('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab')[1])",
];

/** Each calls `ran`, in a place that a wrong proof takes for dead or a function that it does not see called. */
const RUNS: readonly string[] = [
  "function f(k){if(k==='a')ran()};f('b');f('a')",
  "function f(k){if(k==='a'+'')ran()};f('a')",
  "function f(k){if(k!=='a')ran()};f('b')",
  "function f(k){if(k=='1')ran()};f(1)",
  "function f(k){if(k=='a')ran()};f({toString(){return 'a'}})",
  "function f(k){if(k=='a')ran()};f(['a'])",
  "function f(k){if(k==='a');else ran()};f(undefined)",
  "function f(k){if(k===undefined)ran()};f()",
  "function f(k){if(k!==undefined)ran()};f();f('a')",
  "function f(k){switch(k){case 'a':break;default:ran()}};f('b')",
  "function f(k){switch(k){case 'b':case 'a':ran()}};f('b')",
  "function f(k){switch(k){case 'b':k=1;case 'a':ran()}};f('b')",
  "function f(k){switch(k){case 'b':{break}case 'a':ran()}};f('a')",
  "function f(k){switch(k){default:k=1;case 'a':ran()}};f('b')",
  "function f(k){switch(k){case 'a':if(k===1)break;case 'c':ran()}};f('a')",
  "function f(k){switch(k){case 'a':function g(){ran()}default:g()}};f('b')",
  "function f(k){switch(k){case 'a':l:function g(){ran()}default:g()}};f('b')",
  "function f(k){switch(k){case (ran(),'a'):}};f('b')",
  "function f(k){if(k)ran()};f('');f('0')",
  "function f(k){if(!k)ran()};f('a');f('')",
  "var o={ab(){ran()}};function f(k){o[k]()};f('a'+'b')",
  "var o={ab(){ran()}};function f(a,b){o[a+b]?.()};f('x','b');f('a','y');f('a','b')",
  "var o={a1(){ran()}};function f(a){o['a'+a]?.()};f('x');f(1)",
  "var o={position(){ran()}};o[/\\.([a-z]+)$/.exec('x.position')[1]]()",
  "var o={b(){ran()}};var r=/(a)/;r.compile('(b)');o[r.exec('ab')[1]]()",
  "var o={b(){ran()}};class R extends RegExp{};var r=new R('(a)');r.compile('(b)');o[r.exec('ab')[1]]()",
  "var o={b(){ran()}};var r=/(a)/;(function(x){x.compile('(b)')})(r);o[r.exec('ab')[1]]()",
  "var o={b(){ran()}};var r=/(a)/;RegExp.prototype.compile.call(r,'(b)');o[r.exec('ab')[1]]()",
  "var o={b(){ran()}};var r=/[ab]/g;r.exec('ab');o[r.exec('ab')[0]]()",
  "var o={b(){ran()}};var r=new RegExp(/(b)/);o[r.exec('ab')[1]]()",
  "var o={b(){ran()}};var r=new RegExp(/(b)/,'i');o[r.exec('ab')[1]]()",
  "var o={b(){ran()}};var r=/(a)/;r.exec=()=>['b','b'];o[r.exec('ab')[1]]()",
  "var o={b(){ran()}};RegExp.prototype.exec=()=>['b','b'];o[/(a)/.exec('ab')[1]]()",
  "var o={undefined(){ran()}};o[/a(b)?/.exec('a')[1]]()",
  "if(/a/.exec('b')===null)ran()",
  "var m=/(a)|(b)/.exec('b');if(m[1]===undefined)ran()",
  "var m=/(a)/.exec('a');m[1]='b';({b(){ran()}})[m[1]]()",
  "var o={'a-$&'(){ran()},'a-b'(){ran()}};o['a-x'.replace('x','b')]()",
  "var o={xx(){ran()}};o['x'.replace('x','$&$&')]()",
  "var o={b(){ran()}};o['a'.replace({[Symbol.replace]:()=>'b'},'c')]()",
  "var o={b(){ran()}};String.prototype.replace=()=>'b';o['a'.replace('a','c')]()",
  "var o={b(){ran()}};String.prototype.toLowerCase=()=>'b';o['A'.toLowerCase()]()",
  "var o={a1(){ran()}};o['a'.concat(1)]()",
  "var o={a12(){ran()}};o['a'.concat(...['1','2'])]()",
  "var o={b(){ran()}};o[new String('B').toLowerCase()]()",
  "var o={bundefined(){ran()}};o['b'.concat(undefined)]()",
  "var o={xundefined(){ran()}};o['xa'.replace('a')]()",
  "var t={};t['con'+'structor'].constructor('ran()');({}[('con'+'structor')]).prototype.go=()=>ran();t.go()",
  "var k=/([a-z]+)$/.exec('.constructor')[1];({})[k].prototype.go=()=>ran();({}).go()",
  "var t='constructor';var k='xconstructor'.slice(1);({})[k].prototype.go=()=>ran();({}).go()",
  "var t='constructor';var k='CONSTRUCTOR'.toLowerCase();({})[k].prototype.go=()=>ran();({}).go()",
  "var t='constructor';var k='con-structor'.split('-').join('');({})[k].prototype.go=()=>ran();({}).go()",
  "var o={a(){ran()}};for(var k of 'ab')if(o[k])o[k]()",
  "var o={a(){ran()}};var k='ab'[0];o[k]()",
  "var l=[()=>ran()];function f(k){l[k]()};f('0')",
  "String.prototype.go=function(){ran()};function f(k){k.go()};f('a');f('b')",
  "Object.defineProperty(String.prototype,'got',{get(){ran()}});function f(k){return k.got};f('a')",
  `var o={n9(){ran()}};function f(k){if(o[k])o[k]()};${names(10)}`,
  "var o={a(){ran()}};var k='';for(var i=0;i<1;i++)k+='a';o[k]()",
  "var o={['__pro'+'to__']:{a(){ran()}}};try{o.a()}catch{ran()}",
  "var o={};o['__pro'+'to__']={a(){ran()}};o.a()",
  "function f(k){setTimeout(k)};try{f(()=>ran());ran()}catch{ran()}",
];

/** As three.js animates a field that the name of a track tells. */
const ANIMATED = `
class Vector { constructor(x, y) { this.x = x; this.y = y; }
  fromArray(a, at) { this.x = a[at]; this.y = a[at + 1]; return this; } }
class Thing { constructor() { this.position = new Vector(1, 2); this.scale = new Vector(1, 1); this.name = "thing"; } }
class Binding {
  constructor(track, thing) { const found = /^(.*)\\.([^.]+)$/.exec(track); this.name = found[2]; this.thing = thing; }
  set(values) { const field = this.thing[this.name];
    if (field === undefined) return "missing " + this.name;
    if (field.fromArray) { field.fromArray(values, 0); return "set"; }
    this.thing[this.name] = values.join(""); return "stored"; }
}
function test() {
  const thing = new Thing(), log = [];
  for (const track of TRACKS) log.push(new Binding(track, thing).set([3, 4]));
  return log.join() + thing.position.x + thing.position.y + thing.scale.x + thing.name + typeof Object.prototype.x;
}`;

/** `test()` joins what these give. `V` is a struct, and the key can also be something else than a name of it. */
const OTHER_KEYS: readonly string[] = [
  "get(v), get(v, 'x'), new V(3, 4).x",
  "get(v, null), get(v, 'x'), get(v, 'y')",
  "get(v, false), get(v, 'x')",
  "get({ x: 7 }), get(v, 'x')",
  "(V.prototype.null = 'N', get(v, null)), get(v, 'x')",
  "(Object.prototype.undefined = 'U', get(v)), get(v, 'x'), delete Object.prototype.undefined",
  "put(v), put(new V(1, 2), 'x'), v.y",
  "put(v), get(v), get(new V(1, 2)), v.x",
  "add(v), add(new V(1, 2), 'y'), v.y",
  "find(v, 'a'), find(v, 'a.x'), find(v, 'a.y')",
  "late.get(v), (late.go(), late.get(v))",
  "get(v, [, 'x'][1]), get(v, [, 'x'][0])",
  "get(v, named[s]), get(v, named[t])",
  "get(v, one), get(v, two)",
  "call(v), call(v, 'sum')",
  "call(v, 'sum'), call(v, 'none')",
];
const STRUCT = `
class V { constructor(x, y) { this.x = x; this.y = y; } sum() { return this.x + this.y; } }
class Late { get(p) { return p[this.k]; } go() { this.k = "x"; } }
const v = new V(1, 2), late = new Late(), s = Symbol("s"), t = Symbol("t"), named = { [s]: "x" }, [one, two] = ["y"];
function get(p, k) { return String(p[k]); }
function put(p, k) { p[k] = 9; return p.x; }
function add(p, k) { p[k] += 5; return p.x + "," + p.y; }
function call(p, k) { try { return p[k](); } catch (error) { return error instanceof TypeError; } }
function find(p, path) { return String(p[/^(\\w+)(?:\\.(\\w+))?$/.exec(path)[2]]); }
function test() { return [EACH].join("|"); }`;

describe("#10885 the texts that a value can be", () => {
  it.each(Object.entries(KEYS))("%s", (source, keys) => {
    expect(keysIn(`var o={a:1};${source}`)["o[k]"]).toBe(keys);
  });
  it.each(UNTOLD)("does not tell in %s", (source) => {
    const keys = keysIn(`var o={a:1};${source}`)["o[k]"]!;
    expect(keys).toMatch(/Symbol/);
  });
  it.each(["u", "v"])("leaves buffer boundaries to js2 when the host lacks them in %s mode", (flags) => {
    for (const source of ["\\A", "\\z"]) {
      const key = (use: string) =>
        keysIn(`var o={a:1};function f(k){return o[k]} f(/${source}/${flags}.${use})`)["o[k]"];
      const match = key("exec('')[0]");
      const pattern = key("source");
      try {
        RegExp(source, flags);
      } catch {
        expect(match).toMatch(/Symbol/);
        expect(pattern).toMatch(/Symbol/);
        continue;
      }
      expect(match).toBe(",undefined");
      expect(pattern).toBe(source);
    }
  });
  it.each(RUNS)("sees what runs in %s", async (source) => {
    const { wrong, calls } = await comparedWithNode(source);
    expect(wrong).toEqual([]);
    expect(calls).toBeGreaterThan(0);
  });
  it.each(OTHER_KEYS)("finds what Node finds in %s", async (each) => {
    const source = STRUCT.replace("EACH", () => each);
    await check(source, expect.anything());
  });
  it("leaves alone a pattern that may search for long", () => {
    const source = `function f(k){return o[k]} f(/(a|a|a)*(b)/.exec("${"a".repeat(24)}b")[2])`;
    expect(keysIn(`var o={a:1};${source}`)["o[k]"]).toMatch(/Symbol/);
  });
  it.each(['[".position", ".scale"]', '[".position", "a.name"]', '[".position", ".none"]', '["x.constructor"]'])(
    "animates %s",
    async (tracks) => {
      await check(ANIMATED.replace("TRACKS", tracks), expect.anything());
    },
  );
});
