// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10175 — The proposal ShadowRealm. No JavaScript engine here has it, so the expected lines are the proposal's.
import { describe, expect, it } from "vitest";
import { wasmErrorSite } from "../scripts/lib/wasm-exn-render.mjs";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { stdoutOf } from "./helpers/prepared-stdout.js";

const SLOW = 300_000;

const importableModules = {
  "./a/values.js": `
const hidden = 20;
export var one = 1;
export let sum = hidden + one, again = 0;
export function next() { return ++again; }
export class Made {}
let calls = 0
const count = () => { calls++; return () => 0 }
const same = count
export { hidden as renamed, calls }
(() => 1)()`,
  "./a/throws.js": `throw new Error("no");`,
  "./a/invalid.js": `This is no module.`,
};

/** The lines `source` prints, with the reactions of its promises; and where it stops, if it does. */
async function printed(source: string, module = false): Promise<readonly string[]> {
  const goal = module ? { scriptGoal: false, moduleGoal: true, inferModuleStrictArguments: true } : {};
  const compiled = await compileAfterRpc(source, {
    ...runnerOptions(),
    ...goal,
    fileName: "./a/test.js",
    importableModules,
  });
  expect(compiled.errors.map(({ message }) => message)).toEqual([]);
  const { exports } = instantiatePreparedArtifact(compiled).instance;
  let stop: readonly string[] = [];
  try {
    (exports.__module_init as () => void)();
    (exports.__drain_microtasks as (() => void) | undefined)?.();
  } catch (error) {
    stop = [`stops in ${wasmErrorSite(error).frames.slice(0, 2).join(" in ")}`];
  }
  return [...stdoutOf(exports).split("\n").filter(Boolean), ...stop];
}

const NAME_OF_ERROR = `
function nameOf(run) {
  try { run(); } catch (error) {
    const { constructor } = error;
    return constructor === TypeError ? "TypeError" : constructor === SyntaxError ? "SyntaxError" : "another realm's";
  }
  return "none";
}
const realm = new ShadowRealm();
`;

describe("#10175 ShadowRealm.prototype.evaluate", () => {
  it(
    "runs a text in a global scope of its own",
    async () => {
      const source = `${NAME_OF_ERROR}
var shared = 1;
console.log(realm.evaluate("typeof shared"));
realm.evaluate("var shared = 2; globalThis.other = 3;");
console.log(realm.evaluate("shared + other"), shared, typeof other);
console.log(new ShadowRealm().evaluate("typeof other"));`;
      expect(await printed(source)).toEqual(["undefined", "5 1 undefined", "undefined"]);
    },
    SLOW,
  );

  it(
    "lets only primitive values and functions pass, and throws errors of the caller's realm",
    async () => {
      const source = `${NAME_OF_ERROR}
console.log(nameOf(() => realm.evaluate("({})")), nameOf(() => realm.evaluate("throw new Error('inner')")));
console.log(nameOf(() => realm.evaluate("...")), nameOf(() => realm.evaluate(1)), nameOf(() => ShadowRealm()));
const add = realm.evaluate("(function add(a, b) { return a + b; })");
console.log(add(1, 2), add.name, add.length, Object.getPrototypeOf(add) === Function.prototype);
console.log(nameOf(() => add({}, 1)), nameOf(() => new add()));
const twice = realm.evaluate("(call) => call(call(2))");
console.log(twice((x) => x * 5), nameOf(() => twice(() => ({}))));`;
      expect(await printed(source)).toEqual([
        "TypeError TypeError",
        "SyntaxError TypeError TypeError",
        "3 add 2 true",
        "TypeError TypeError",
        "50 TypeError",
      ]);
    },
    SLOW,
  );

  it(
    "keeps the statements of a text apart, and what the program does to built-ins out of its calls",
    async () => {
      const source = `${NAME_OF_ERROR}
realm.evaluate("globalThis.log = ''; globalThis.f = () => { log += 'called'; return 1; }; globalThis.v = 0; 0");
realm.evaluate("if (true) v = f\\nlog\\n0");
console.log(realm.evaluate("typeof v + log"), realm.evaluate("let m = 1; if (m) m = 5\\nelse m = 6\\nm"));
const typeOf = realm.evaluate("(function (x) { return typeof x; })");
const unnamed = () => 1;
Object.defineProperty(unnamed, "name", { get() { throw 1; } });
console.log(nameOf(() => typeOf(unnamed)));
Object.defineProperty(Array.prototype, "0", { configurable: true, set() { console.log("setter"); } });
console.log(typeOf(5));
delete Array.prototype[0];
try { globalThis.eval("..."); } catch {}
console.log(nameOf(() => realm.evaluate(["..", "."].join(""))));`;
      expect(await printed(source)).toEqual(["function 5", "TypeError", "number", "SyntaxError"]);
    },
    SLOW,
  );

  it(
    "gives the realm every global, each configurable",
    async () => {
      const source = `${NAME_OF_ERROR}
console.log(realm.evaluate(\`
  Object.entries(Object.getOwnPropertyDescriptors(globalThis))
    .filter((entry) => entry[1].configurable === false).map(([name]) => name).join();
\`));`;
      expect(await printed(source)).toEqual(["NaN,Infinity,undefined"]);
    },
    SLOW,
  );

  it(
    "stops at a text that the compiler has not seen, or whose eval would see the compiler's own function",
    async () => {
      const source = `${NAME_OF_ERROR}
console.log("start");
realm.evaluate(Math.random() < 2 ? "eval('typeof arguments')" : String(Math.random()));`;
      const [start, stop] = await printed(source);
      expect([start, stop]).toEqual(["start", expect.stringContaining("in __js2wasm_realm_code")]);
    },
    SLOW,
  );
});

const IMPORTS = `
const own = (error) => error.constructor === TypeError ? "TypeError" : "another realm's";
const realm = new ShadowRealm();
const other = new ShadowRealm();
const log = (value) => console.log(value);
const failed = (error) => console.log(own(error));
(async () => {
  await realm.importValue("./values.js", "sum").then(log, failed);
  await realm.importValue("./values.js", "renamed").then(log, failed);
  const next = await realm.importValue("./values.js", "next");
  console.log(next(), next(), await realm.importValue("./values.js", "again"));
  console.log((await other.importValue("./values.js", "next"))());
  await realm.importValue("./values.js", "calls").then(log, failed);
  await realm.importValue("./values.js", "hidden").then(log, failed);
  await realm.importValue("./values.js", "Made").then((made) => console.log(typeof made), failed);
  await realm.importValue("./throws.js", "x").then(log, failed);
})();`;
const IMPORTED = ["21", "20", "1 2 2", "1", "0", "TypeError", "function", "TypeError"];

describe("#10175 ShadowRealm.prototype.importValue", () => {
  it(
    "runs a module once in each realm, from a Script",
    async () => {
      expect(await printed(IMPORTS)).toEqual(IMPORTED);
    },
    SLOW,
  );

  it(
    "does so from a module, whose own strict code sees no name of it",
    async () => {
      const module = `${IMPORTS}\nconsole.log((function () { return this; })(), typeof one);\nexport {};`;
      expect(await printed(module, true)).toEqual(["undefined undefined", ...IMPORTED]);
    },
    SLOW,
  );

  it(
    "rejects a module with a syntax error",
    async () => {
      const source = `
new ShadowRealm().importValue("./invalid.js", "x").catch((error) => console.log(error.constructor === TypeError));`;
      expect(await printed(source)).toEqual(["true"]);
    },
    SLOW,
  );
});
