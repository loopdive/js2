// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9090 — `toString`, `valueOf` and the other methods the global object inherits, by their bare names, in programs that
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
  ["shadowed", `function f(toString) { return typeof toString; } var out = f(1);`],
])("%s agrees with node", async (_, source) => agreesWithNode(source, true, runnerOptions()), SLOW);

it("a program that puts the name on the global object calls what it put there", async () => {
  const shadowed = `function f(g) { this["toString"] = g; } f(function () { return "mine"; }); var out = toString();`;
  try {
    await agreesWithNode(shadowed, true, runnerOptions());
  } finally {
    // node runs the program in this worker's realm.
    Reflect.deleteProperty(globalThis, "toString");
  }
});

it("importing or exporting under such a name holds no more than another name does", () => {
  const holds = (entry: string) => {
    const files = { "./entry.ts": entry, "./u.ts": `const toString = 1, a = 1; export { toString, a };` };
    const { checker, sourceFiles } = analyzeMultiSource(files, "./entry.ts");
    const globals = {
      isPristineGlobal: pristineBuiltinGlobal(checker, sourceFiles),
      foldsBuiltinMember: foldsBuiltinMember(checker, sourceFiles),
    };
    return programObjects(sourceFiles, false, globals).realmFamilies.has("object");
  };
  expect(
    holds(`import { toString as x } from "./u.js"; export { toString } from "./u.js"; export { x as valueOf };`),
  ).toBe(false);
  expect(holds(`import { a } from "./u.js"; export const x = [a, toString];`)).toBe(true);
});

it("a name another module declares is not bound here, but may be in the text of its direct eval", () => {
  const read = (other: string, reader = `import "./other.js"; hidden;`) => {
    const ast = analyzeMultiSource({ "./entry.ts": reader, "./other.ts": other }, "./entry.ts");
    const entry = ast.sourceFiles.find((file) => file.fileName.endsWith("entry.ts"))!;
    const { expression } = entry.statements.at(-1) as ts.ExpressionStatement;
    return unboundProgramGlobal(ast.checker, ast.sourceFiles, new Set())(expression as ts.Identifier);
  };
  expect(read(`const hidden = 1; export const x = hidden;`)).toBe("absent");
  // (#9243) A direct eval in the module changes nothing for another one. A source that is no module may be its text.
  const evaluating = `const hidden = 1; export const x = eval("hidden");`;
  expect(read(evaluating)).toBe("global-object");
  expect(read(evaluating, `hidden;`)).toBe(undefined);
});
