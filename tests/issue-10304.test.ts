// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10304) A large literal of constants is made from its JSON text, and nothing but its size shows that.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const BACKENDS = ["wasmgc", "linear"] as const;

/** As many entries as make a literal large, each written by `entry`. */
const many = (entry: (index: number) => string, count = 600): string =>
  Array.from({ length: count }, (_, index) => entry(index)).join(",\n");

const OBJECT = `
function table() {
  return { last: 1, "10": "ten", 2: "two", last: "again", "__proto__x": 0, ["__proto__"]: "own", ["comp" + "uted"]: 1,
    zero: -0, big: 1e300, hex: 0xff, half: .5, yes: !0, no: !1, on: true, off: false, none: null, wrapped: ("in" ),
    text: "\\ud800 \\u2028 \\n \\" \\\\ é 😀", template: \`plain\`, list: [1, [], {}, ["a", [null]]], deep: { a: { b: { c: [] } } },
    ${many((index) => `"key/${index}": { source: "iana", index: ${index}, extensions: ["e${index}", "x"] }`)} };
}
var first = table(), second = table();
var keys = Object.keys(first);
print(keys.length + " " + keys.slice(0, 26).join());
print(JSON.stringify(first).length + " " + JSON.stringify(first).slice(0, 700));
print(Object.is(first.zero, -0) + " " + first.big + " " + first.text.charCodeAt(0) + " " + first.text.length);
print(Object.getPrototypeOf(first) === Object.prototype);
print(Object.getPrototypeOf(first.list) === Array.prototype && Array.isArray(first.list) && first.list.length === 4);
print(JSON.stringify(Object.getOwnPropertyDescriptor(first, "key/7")));
print(first === second || first["key/3"] === second["key/3"]);
first["key/3"].extensions.push("new");
first["key/3"].added = first;
delete first["key/4"];
print(first["key/3"].extensions.join() + " " + second["key/3"].extensions.join() + " " + ("added" in second["key/3"]));
print(("key/4" in first) + " " + ("key/4" in second) + " " + first["key/599"].index);`;

it("an object has the keys, values and prototypes of its source, and is new at each evaluation", () =>
  printsAsNode(OBJECT, BACKENDS));

it("arrays alone, without a word of JSON or Array in the program", () =>
  printsAsNode(
    `var rows = [${many((index) => `[${index}, "r${index}", ${index % 2 === 0}]`)}];
     var sum = 0;
     for (var i = 0; i < rows.length; i++) if (rows[i][2]) sum += rows[i][0];
     rows.push([1]);
     print(rows.length);
     print(sum + rows[599][1]);`,
    BACKENDS,
  ));

it("a literal with one part that is no constant keeps its order of evaluation", () =>
  printsAsNode(
    `var log = [];
     function mark(value) { log.push(value); return value; }
     var table = { a: mark(1), ${many((index) => `k${index}: ${index}`)}, b: mark(2), get c() { return mark(3); } };
     var child = { ${many((index) => `k${index}: ${index}`)}, __proto__: { inherited: "yes" } };
     var holes = [${many((index) => `${index}`)}, , 1];
     print(table.a + table.b + table.c + table.k599 + " " + log.join());
     print(child.inherited + " " + Object.keys(child).length);
     print((600 in holes) + " " + holes.length);`,
    BACKENDS,
  ));

it("grows by the text of an entry, not by code for it", async () => {
  const sizeOf = async (count: number): Promise<number> => {
    const source = `const table = { ${many((index) => `"key/${index}": { source: "iana", list: ["x${index}"] }`, count)} };
      console.log(Object.keys(table).length);`;
    const result = await compile(source, { target: "wasi", ir: true, fileName: "table.js" });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    return result.binary.length;
  };
  const [some, more] = [await sizeOf(400), await sizeOf(800)];
  // As code an entry took more than 500 bytes; its text has about 45 characters.
  expect((more - some) / 400).toBeLessThan(120);
});
