// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8781 — `$262.createRealm()` on the Prepared path answers a copy of the program's realm: its own built-ins, its own
// errors and RegExp getters, the agent's one symbol registry. The program is the Test262 prelude and a test body; node
// answers the same source with a `vm` context as the other realm.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { wasmErrorSite } from "../scripts/lib/wasm-exn-render.mjs";

const SLOW = 300_000;
const PRELUDE = readFileSync(new URL("../scripts/test262-fyi-runtime.js", import.meta.url), "utf8");

/** node's `out` for `body` after the prelude, whose private entry answers a fresh context's global object. */
const inTwoRealms = (body: string): string =>
  String(new Function("__js2wasm_create_realm", `${body}\nreturn out;`)(() => runInNewContext("globalThis")));

/** The innermost frames of the trap that ends `body` after the prelude. */
async function stopOf(body: string): Promise<readonly string[]> {
  const { exports } = instantiatePreparedArtifact(
    await compileAfterRpc(`${PRELUDE}\n${body}`, runnerOptions()),
  ).instance;
  try {
    (exports.__module_init as () => void)();
  } catch (error) {
    return wasmErrorSite(error).frames.slice(0, 2);
  }
  return ["no stop"];
}

const OTHER = "var other = $262.createRealm().global;\nvar out = '';\n";
/** The innermost frame of another realm's global object's stop. */
const OTHER_GLOBAL_OBJECT = "native-realm:builtins:unmodelled:%GlobalObject%:realm-1";

describe("#8781 a second realm on the Prepared path", () => {
  it(
    "answers its own built-ins, errors and getters, and shares the symbol registry",
    async () => {
      await agreesWithNode(
        `${PRELUDE}
var other = $262.createRealm().global;
var second = $262.createRealm().global;
var out = [other === globalThis, other.Array === Array, other.Array === second.Array, typeof other.Array].join();
out += ";" + [other.Object.prototype === Object.prototype, other.RegExp.prototype === RegExp.prototype].join();
out += ";" + [other.Object.getPrototypeOf(other.Array) === other.Function.prototype, other.Array.isArray([])].join();
out += ";" + [other.Symbol.for("k") === Symbol.for("k"), other.Symbol.keyFor(Symbol.for("k"))].join();
var get = Object.getOwnPropertyDescriptor(RegExp.prototype, "global").get;
var otherGet = Object.getOwnPropertyDescriptor(other.RegExp.prototype, "global").get;
try { get.call(other.RegExp.prototype); out += ";none"; } catch (e) { out += ";" + [e instanceof TypeError, e instanceof other.TypeError]; }
try { otherGet.call(RegExp.prototype); out += ";none"; } catch (e) { out += ";" + [e instanceof TypeError, e.constructor === other.TypeError]; }
try { other.JSON.parse("{"); out += ";none"; } catch (e) { out += ";" + [e instanceof SyntaxError, e instanceof other.SyntaxError]; }
out += ";" + [[] instanceof other.Array, other.Array.of(1) instanceof Array].join();`,
        true,
        runnerOptions(),
        inTwoRealms,
      );
    },
    SLOW,
  );

  it(
    "stops at the entry past the realms the Script makes",
    async () => {
      const result = await compileAfterRpc(
        `${PRELUDE}\nfunction make() { return $262.createRealm(); }\nfor (var i = 0; i < 2; i++) make();`,
        runnerOptions(),
      );
      const { exports } = instantiatePreparedArtifact(result).instance;
      let trap: unknown;
      try {
        (exports.__module_init as () => void)();
      } catch (error) {
        trap = error;
      }
      expect((trap as Error).message).toBe("unreachable");
      expect(wasmErrorSite(trap).frames.slice(0, 2)).toEqual([
        "realm-copies:create-realm-past-the-copies",
        "native-realm:source-objects:js.object.create-realm",
      ]);
    },
    SLOW,
  );

  it(
    "stops at the named row a copy does not model",
    async () => {
      const result = await compileAfterRpc(
        `${PRELUDE}\nvar other = $262.createRealm().global;\nother.parseInt("1");`,
        runnerOptions(),
      );
      const { exports } = instantiatePreparedArtifact(result).instance;
      let trap: unknown;
      try {
        (exports.__module_init as () => void)();
      } catch (error) {
        trap = error;
      }
      expect(wasmErrorSite(trap).frames.slice(0, 2)).toEqual([
        OTHER_GLOBAL_OBJECT,
        "native-realm:builtins:unmodelled:realm-1",
      ]);
    },
    SLOW,
  );

  it(
    "keeps the Script's declarations off a copy's global object",
    async () => {
      // A fresh realm's global object has no enumerable property (§19). Not node's answer: in a worker started with
      // `--expose-gc` each context has an enumerable `gc`.
      await agreesWithNode(
        `${PRELUDE}\n${OTHER}var names = [];\nfor (var k in other) names.push(k);\nout = Object.keys(other).join() + ";" + names.join();`,
        true,
        runnerOptions(),
        () => ";",
      );
    },
    SLOW,
  );

  it(
    "stops where another realm's object may lack a key, and at a name the realm does not store",
    async () => {
      const stops: readonly (readonly [string, string])[] = [
        ["out = Object.getOwnPropertyNames(other).length;", OTHER_GLOBAL_OBJECT],
        ["out = typeof Object.getOwnPropertyDescriptor(other, 'out');", OTHER_GLOBAL_OBJECT],
        ["Object.defineProperty(other, 'out', { value: 1 });", OTHER_GLOBAL_OBJECT],
        ["out = Object.keys(Object.assign({}, other)).length;", OTHER_GLOBAL_OBJECT],
        [
          "out = Object.getOwnPropertyNames(other.Array.prototype).length;",
          "native-realm:builtins:unmodelled:%Array.prototype%:realm-1",
        ],
        [
          "out = Object.getOwnPropertyNames(other.Object.prototype).length;",
          "realm-copies:partial-receiver-of-another-realm",
        ],
        [
          "out = other.Object.getOwnPropertyNames(Object.prototype).length;",
          "realm-copies:partial-receiver-of-another-realm",
        ],
        // (#8781) Names the source reads in a way the survey of member names misses are not stored.
        ["out = typeof other['Ma' + 'p'];", OTHER_GLOBAL_OBJECT],
        ["with (other) out = typeof Map;", OTHER_GLOBAL_OBJECT],
      ];
      for (const [body, frame] of stops) expect([body, (await stopOf(OTHER + body))[0]]).toEqual([body, frame]);
    },
    SLOW,
  );

  it(
    "holds no copy where the Script never calls $262.createRealm",
    async () => {
      const body =
        "var o = { createRealm: function () { return 1; } };\no.createRealm();\nvar out = typeof $262.createRealm;";
      const result = await compileAfterRpc(`${PRELUDE}\n${body}`, {
        ...runnerOptions(),
        emitWat: true,
      });
      expect(result.wat).not.toContain(":realm-1");
      expect(result.wat).not.toContain("js.object.create-realm");
    },
    SLOW,
  );
});
