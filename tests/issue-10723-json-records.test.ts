// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10723) JSON.parse makes records with fixed fields. A program cannot tell them from ordinary objects. */
import { describe, expect, it } from "vitest";
import { createJsonNamesTypes } from "../src/runtime/wasmgc/values/json-names.js";
import { expectSameNumber, type NumberProgram, seen } from "./helpers/number-programs.js";

const show = `const show = (o) => out.push(Object.keys(o).join("|"), JSON.stringify(o));`;
const cases: Record<string, NumberProgram> = {
  "names of every kind, in their order": seen(
    `const texts = [
      '{"x":1,"y":2}', '{"y":2,"x":1}', '{}', '{"":1," ":2}', '{"2":"b","1":"a","x":0,"01":3,"-1":4,"4294967295":5,"4294967294":6}',
      '{"__proto__":{"x":7},"x":1}', '{"__proto__":null}', '{"constructor":1,"toString":2,"hasOwnProperty":3,"valueOf":4}',
      '{"x":1,"x":2,"y":3,"x":{"x":4}}', '{"\\\\u0078":1,"x":2,"a\\\\nb":3,"\\u00e4":4,"\\ud83d\\ude00":5,"\\\\ud800":6}',
      '{"length":3,"name":"n","prototype":null,"get":true,"set":false}', '[{"x":[{"x":[]}]},{"x":null}]',
    ];`,
    `${show} for (let again = 0; again < 3; again++) for (const json of texts) { const o = JSON.parse(json); show(o);
      out.push(o.x === undefined, typeof o.toString, Object.getPrototypeOf(o) === Object.prototype || Array.isArray(o),
        "x" in o, "z" in o, Object.hasOwn(o, "constructor"), o.length); }`,
  ),
  "more names than fields, and than a shape takes": seen(
    `const build = (n, from) => "{" + Array.from({ length: n }, (_, i) => '"k' + (i + from) + '":' + i).join(",") + "}";`,
    `${show} for (const n of [17, 18, 19, 40, 63, 64, 65, 66, 200]) for (const from of [0, 0, 5]) {
      const o = JSON.parse(build(n, from)); show(o); out.push(o.k0, o.k7, o.k18, o.k64, o.k199, o["k" + (n - 1)]);
      o.k7 = "new"; o.other = 1; delete o.k8; show(o); }
      // So many names that a parse stops to keep them: the same name is then more than one string.
      for (let i = 0; i < 700; i += 7) show(JSON.parse('{"v' + i + '":1,"w' + i + '":2,"v' + i + '":3}'));
      out.push(Object.keys(JSON.parse(build(900, 1000))).length);
      for (let i = 0; i < 700; i += 7) show(JSON.parse('{"v' + i + '":1,"w' + i + '":2,"v' + i + '":3}'));`,
  ),
  "many different shapes": seen(
    `const texts = Array.from({ length: 300 }, (_, i) => '{"n' + i + '":' + i + ',"v":' + (i % 7) + ',"w' + (i % 90) + '":1}');`,
    `for (let again = 0; again < 2; again++) texts.forEach((json, i) => { const o = JSON.parse(json);
      out.push(o["n" + i], o.v, o.w3, Object.keys(o).length); });
     const lit = { v: 1, fresh: 2 }; lit.more = 3; out.push(Object.keys(lit).join(), JSON.stringify(lit));`,
  ),
  // More refusals than it takes until the shapes are forgotten, with records of the old shapes still in use.
  "shapes that are forgotten": seen(
    `const old = JSON.parse('{"x":1,"y":2}'), lit = (x) => ({ x, y: 3 }), first = lit(1);`,
    `for (let i = 0; i < 1000; i++) { JSON.parse('{"id' + i + '":1,"x":2}'); if (i % 100 === 0) {
        const o = JSON.parse('{"x":' + i + ',"y":2,"z":3}'); o.q = i; old["p" + i] = i; first["p" + i] = i;
        out.push(o.x + o.y + o.z + o.q, JSON.stringify(o), old.x + old.y, lit(i).x, JSON.stringify(lit(i))); } }
     out.push(JSON.stringify(old), JSON.stringify(first));`,
  ),
  "what a program does to an object afterwards": seen(
    `const json = '{"x":1,"y":{"x":2},"z":[1,2],"s":"t","n":null}';`,
    `${show} const parse = () => JSON.parse(json);
     let o = parse(); delete o.x; show(o); o.x = 5; show(o);
     o = parse(); Object.defineProperty(o, "x", { get() { return this.s + 1; } }); out.push(o.x); show(o);
     o = parse(); Object.freeze(o); try { o.x = 9; } catch (e) { out.push(e.name); } try { o.q = 9; } catch (e) { out.push(e.name); } show(o);
     o = parse(); Object.preventExtensions(o); try { o.q = 9; } catch (e) { out.push(e.name); } o.x = 8; show(o);
     o = parse(); show({ ...o, x: 7 }); show(Object.assign({ a: 0 }, o)); const { x, ...rest } = o; show(rest);
     o = parse(); for (const key in o) out.push(key); out.push(Object.entries(o).length, Object.values(o).length);
     o = parse(); Object.setPrototypeOf(o, { inherited: 4 }); out.push(o.inherited, o.x); show(o);
     o = parse(); const d = Object.getOwnPropertyDescriptor(o, "x"); out.push(d.value, d.writable, d.enumerable, d.configurable);
     o = parse(); const p = parse(); out.push(o === p, o.y === p.y); o.y.x = 3; out.push(p.y.x, o.y.x); o[Symbol.iterator] = 1; show(o);
     o = parse(); o.x++; o.x += 0.5; o.s += "u"; o["y"] = o; out.push(o.y.y.x, o.s);`,
  ),
  "revivers, and prototypes that a program changes": seen(
    `const json = '{"x":1,"y":{"x":2,"b":[3,{"x":4}]}}';`,
    `${show} show(JSON.parse(json, (key, value) => typeof value === "number" ? value * 2 : value));
     show(JSON.parse(json, function (key, value) { if (key === "x") this.seen = 1; return key === "b" ? undefined : value; }));
     show(JSON.parse(json, (key, value, { source }) => source === undefined ? value : source + "!"));
     Object.defineProperty(Object.prototype, "x", { set() { out.push("set"); }, get() { return "inherited"; }, configurable: true });
     show(JSON.parse(json)); out.push(JSON.parse("{}").x, JSON.parse(json).x); delete Object.prototype.x;
     Object.prototype.late = 6; out.push(JSON.parse(json).late); const o = JSON.parse('{"late":1}'); out.push(o.late); delete Object.prototype.late;
     for (const bad of ['{"x":1,}', '{"x"}', '{x:1}', '{"x":1', '{"a\\nb":1}']) try { JSON.parse(bad); } catch (e) { out.push(e.name); }`,
  ),
  // The program begins with this start already done, and its parses go on with what is left of the first one.
  "objects from the start and from later": seen(
    `const json = '[{"id":1,"x":2.5,"other":"a"},{"id":2,"x":3.5,"other":"b"}]'; const early = JSON.parse(json);`,
    `for (const list of [early, JSON.parse(json), early.concat(JSON.parse(json))]) { let s = 0;
      for (let i = 0; i < list.length; i++) { const p = list[i]; s += p.id * p.x + p.other.length; p.id = p.id + 1; p.extra = i; }
      out.push(s, JSON.stringify(list)); }`,
  ),
};

describe("objects of JSON.parse", () => {
  for (const [name, program] of Object.entries(cases))
    it.each(["wasmgc", "linear"] as const)(`${name}, on %s`, (backend) => expectSameNumber(program, backend));

  // Equal types would be one type to the reader of the started program, and it empties caches.
  it("find the program's names after a start that parsed", () => {
    const { kept, spelled } = createJsonNamesTypes(1);
    expect(kept).toMatchObject({ role: "cache", mutable: true });
    expect(spelled).toMatchObject({ mutable: false });
    expect(spelled).not.toHaveProperty("role");
  });
});
