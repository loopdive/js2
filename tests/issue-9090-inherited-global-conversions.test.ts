// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9090 — `toString`, `valueOf` and the other properties the global object inherits, by their bare names, in programs that
// may write a member under a computed key.
import { expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { programObjects } from "../src/ir/objects/source-plain-objects.js";
import {
  foldsBuiltinMember,
  pristineBuiltinGlobal,
  unboundProgramGlobal,
} from "../src/ir/realm/builtin-global-binding.js";
import { ts } from "../src/ts-api.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const SLOW = 180_000;
const PUT = `function put(o, k, v) { o[k] = v; return o; }\n`;

it.each([
  [
    "validator's table of its functions",
    `var api = { toString: toString }; var out = "" + api + (api.toString === {}.toString);`,
  ],
  [
    "each conversion's type and identity",
    `var o = {}; var out = [typeof toString, valueOf === o.valueOf, toLocaleString === o.toLocaleString].join();`,
  ],
  [
    "a call through the value",
    `var out = toString.call([]) + toString.call(null) + hasOwnProperty.call({ a: 1 }, "a");`,
  ],
  ["a bare call", `var out = toString(); try { valueOf(); } catch (e) { out += e instanceof TypeError; }`],
  [
    "beside a store under a computed key",
    `${PUT}var out = toString.call(put({}, "a", 1)) + hasOwnProperty.call(put({}, "a", 1), "a");`,
  ],
  // Both rows put the method back: node runs them in this worker's realm, since a `vm` realm's global inherits this one's.
  [
    "replaced on Object.prototype",
    `${PUT}var saved = Object.prototype.toString;
put(Object.prototype, "to" + "String", function () { return "new"; });
var out = toString() + typeof valueOf; put(Object.prototype, "to" + "String", saved);`,
  ],
  [
    "deleted from Object.prototype",
    `var saved = Object.getOwnPropertyDescriptor(Object.prototype, "toString");
function drop(o, k) { delete o[k]; } drop(Object.prototype, "to" + "String");
var out = typeof toString; try { toString; } catch (e) { out += e instanceof ReferenceError; }
Object.defineProperty(Object.prototype, "to" + "String", saved);`,
  ],
  // (#9169) The read asks the global object when it runs.
  ...["toString", "constructor"].map((name) => [
    `${name}, shadowed on the global object`,
    `function f(g) { this["${name}"] = g; } f(function () { return "mine"; });
var out = ${name}(); delete globalThis["${name}"];`,
  ]),
  // (#9244) The property that is no method.
  ["the constructor", `var out = typeof constructor + constructor.name + (constructor === {}.constructor);`],
  [
    "the constructor of a with statement's object",
    `var out = ""; with ([]) { out += constructor.name; }
with (Promise.resolve()) { out += constructor.name; } with (Object.create(null)) { out += constructor.name; }`,
  ],
  ["shadowed", `function f(toString) { return typeof toString; } var out = f(1);`],
])("%s agrees with node", async (_, source) => agreesWithNode(source, true, runnerOptions()), SLOW);

it.each([
  `function f(g) { this["toString"] = g; } f(function () { return "mine"; }); var out = toString();`,
  `var g = globalThis; g.toString = function () { return "mine"; }; var out = toString();`,
])(
  "(#9254) a name the program puts on the global object is read from there: %s",
  (shadowed) => agreesWithNode(shadowed, true, runnerOptions()),
  SLOW,
);

// `agreesWithNode` runs node's side as a function body, where a `var` makes no property.
it(
  "a script's var of such a name is a property of the global object's own",
  async () =>
    printsAsNode(`var toString = function () { return "mine"; }, isPrototypeOf = 8;
print(String(this) + this); print(this.isPrototypeOf + isPrototypeOf);
print(Object.prototype.hasOwnProperty.call(this, "toString"));`),
  SLOW,
);

it("importing or exporting under such a name holds no more than another name does", () => {
  const holds = (entry: string) => {
    const files = { "./entry.ts": entry, "./u.ts": `const toString = 1, a = 1; export { toString, a };` };
    const { checker, sourceFiles } = analyzeMultiSource(files, "./entry.ts");
    const globals = {
      isPristineGlobal: pristineBuiltinGlobal(checker, sourceFiles),
      foldsBuiltinMember: foldsBuiltinMember(checker, sourceFiles),
      replacesFunction: () => false,
    };
    return programObjects(sourceFiles, false, globals).realmFamilies.has("object");
  };
  expect(
    holds(`import { toString as x } from "./u.js"; export { toString } from "./u.js"; export { x as valueOf };`),
  ).toBe(false);
  expect(holds(`import { a } from "./u.js"; export const x = [a, toString];`)).toBe(true);
});

it("a name another module declares is not bound here; beside a direct eval the global object is asked", () => {
  const read = (other: string) => {
    const files = { "./entry.ts": `import "./other.js"; hidden;`, "./other.ts": other };
    const ast = analyzeMultiSource(files, "./entry.ts");
    const entry = ast.sourceFiles.find((file) => file.fileName.endsWith("entry.ts"))!;
    const { expression } = entry.statements.at(-1) as ts.ExpressionStatement;
    return unboundProgramGlobal(ast.checker, ast.sourceFiles, new Set())(expression as ts.Identifier);
  };
  expect(read(`const hidden = 1; export const x = hidden;`)).toBe("absent");
  expect(read(`const hidden = 1; export const x = eval("hidden");`)).toBe("global-object");
});
