// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8781 — `$262.createRealm()` on the Prepared path answers a copy of the program's realm: its own built-ins, its own
// errors and RegExp getters, the agent's one symbol registry. The program is the Test262 prelude and a test body; node
// answers the same source with a `vm` context as the other realm.
import { readFileSync } from "node:fs";
import { createContext, runInContext, runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { wasmErrorSite } from "../scripts/lib/wasm-exn-render.mjs";

const SLOW = 300_000;
const PRELUDE = readFileSync(new URL("../scripts/test262-fyi-runtime.js", import.meta.url), "utf8");

/**
 * node's `out` for `body` after the prelude, in a fresh context whose private entry answers another one's global
 * object. Neither is the compiler's realm, which a body that writes a built-in prototype would change.
 */
const inTwoRealms = (body: string): string =>
  String(
    runInContext(
      `(function () {\n${body}\nreturn out;\n})()`,
      createContext({ __js2wasm_create_realm: () => runInNewContext("globalThis") }),
    ),
  );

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
    "constructs another realm's built-in in its realm, where new's TypeError is the running realm's, and no species of its %Array%",
    async () => {
      await agreesWithNode(
        `${PRELUDE}
${OTHER}var realm = function (v) { return v instanceof other.Object ? 1 : v instanceof Object ? 0 : "-"; };
var error = function (f) { try { f(); return "none"; } catch (e) { return e.constructor === TypeError ? 0 : e.constructor === other.TypeError ? 1 : "?"; } };
out = [realm(new other.Array(3)), new other.Array(3).length, realm(new other.Map()), realm(new other.TypeError("m"))].join();
out += ";" + [error(function () { return new (other.Array.of)(); }), error(function () { return new (other.Math.max)(); })].join();
out += ";" + [realm(Promise.resolve.call(other.Promise, 1)), realm(other.Promise.resolve.call(Promise, 1))].join();
out += ";" + realm(Promise.prototype.then.call(other.Promise.resolve(1), function () {}));
var sliced = ArrayBuffer.prototype.slice.call(new other.ArrayBuffer(8), 1);
out += ";" + [realm(sliced), sliced instanceof other.ArrayBuffer, sliced.byteLength].join();
out += ";" + [realm(Array.from.call(other.Array, [1, 2])), realm(other.Array.of.call(Array, 1))].join();
var species = 0;
Object.defineProperty(other.Array, Symbol.species, { get: function () { species++; } });
var mapped = [].map.call(new other.Array(1, 2), function (x) { return x; });
out += ";" + [realm(mapped), mapped.length, species].join();`,
        true,
        runnerOptions(),
        inTwoRealms,
      );
    },
    SLOW,
  );

  it(
    "iterates this realm's arrays in another realm's built-ins",
    async () => {
      // (Session E, #8775) The other realm's AggregateError, Map and Array.from call this realm's
      // %Array.prototype.values% and its iterator's `next` through the built-in caller.
      await agreesWithNode(
        `${PRELUDE}
${OTHER}var e = new other.AggregateError([new Error("x")]);
out = [e instanceof other.AggregateError, e.errors[0].message, other.Array.isArray(e.errors)].join();
var m = new other.Map([[1, 2]]);
out += ";" + [m.get(1), m instanceof other.Map, m instanceof Map].join();
var a = other.Array.from([1, 2], function (v) { return v * 2; });
out += ";" + [a.join(), a instanceof other.Array, Array.from(new other.Set([3, 3])).join()].join();
var hit = 0;
var values = Array.prototype[Symbol.iterator];
Array.prototype[Symbol.iterator] = function () { hit++; return values.call(this); };
out += ";" + [other.Array.from([4]).join(), hit].join();`,
        true,
        runnerOptions(),
        inTwoRealms,
      );
    },
    SLOW,
  );

  it(
    "constructs a proxy that another realm's built-in constructs in that realm, and a source function in its own",
    async () => {
      // A proxy's [[Construct]] has no realm of its own: its TypeErrors are the running realm's, the caller's.
      await agreesWithNode(
        `${PRELUDE}
${OTHER}var error = function (f) { try { f(); return "none"; } catch (e) { return e.constructor === TypeError ? 0 : e.constructor === other.TypeError ? 1 : "?"; } };
var revoked = Proxy.revocable(function () {}, {});
revoked.revoke();
var otherRevoked = other.Proxy.revocable(function () {}, {});
otherRevoked.revoke();
var primitive = new Proxy(function () {}, { construct: function () { return 1; } });
out = [error(function () { return other.Array.from.call(revoked.proxy, []); }), error(function () { return other.Array.from.call(otherRevoked.proxy, []); })].join();
out += ";" + [error(function () { return other.Array.of.call(primitive, 1); }), error(function () { return other.Promise.resolve.call(primitive, 1); })].join();
out += ";" + [error(function () { return Array.from.call(otherRevoked.proxy, []); }), error(function () { return other.Reflect.construct(revoked.proxy, []); })].join();
out += ";" + [error(function () { return other.Object.getPrototypeOf(revoked.proxy); }), error(function () { return Object.getPrototypeOf(otherRevoked.proxy); })].join();
function F() {}
F.prototype = 1;
function G() { null.x; }
out += ";" + [Object.getPrototypeOf(other.Array.of.call(F, 1)) === Object.prototype, error(function () { return other.Array.of.call(G, 1); })].join();`,
        true,
        runnerOptions(),
        inTwoRealms,
      );
    },
    SLOW,
  );

  it(
    "walks a function's [[Prototype]] links, whichever realm made it",
    async () => {
      await agreesWithNode(
        `${PRELUDE}
${OTHER}function f() {}
out = [other.Array instanceof Function, other.Array instanceof other.Function, Array instanceof other.Function].join();
out += ";" + [Function.prototype.isPrototypeOf(other.Array), other.Function.prototype.isPrototypeOf(other.Array)].join();
out += ";" + [other.Object.prototype.isPrototypeOf(other.Array.of), other.Object.prototype.isPrototypeOf(f)].join();
out += ";" + [other.Object.getPrototypeOf(f) === Function.prototype, f instanceof other.Function].join();`,
        true,
        runnerOptions(),
        inTwoRealms,
      );
    },
    SLOW,
  );

  it(
    "links a function another realm's built-in makes to that realm's Function.prototype",
    async () => {
      await agreesWithNode(
        `${PRELUDE}
${OTHER}var proto = function (f) { var p = Object.getPrototypeOf(f); return p === other.Function.prototype ? 1 : p === Function.prototype ? 0 : "?"; };
var resolve;
new other.Promise(function (r) { resolve = r; });
out = [proto(other.Array.of.bind(null, 1)), proto(resolve), resolve instanceof Function, other.Array.of.bind(null, 1)(2).length].join();
out += ";" + [proto(Function.prototype.bind.call(other.Array.of, null)), proto(other.Function.prototype.bind.call(function () {}, null))].join();`,
        true,
        runnerOptions(),
        inTwoRealms,
      );
    },
    SLOW,
  );

  it(
    "checks each realm's arrays against its own prototypes",
    async () => {
      // Equal key counts on both realms' Array.prototype: one cache of the count would skip the other realm's setter.
      await agreesWithNode(
        `${PRELUDE}
${OTHER}var hit = 0;
Array.prototype.foo = 1;
[1, 2, 3].push(4);
other.Object.defineProperty(other.Array.prototype, "3", { set: function (v) { hit = v; }, configurable: true });
var a = other.Array.of(1, 2, 3);
a.push(8);
out = hit + "," + a.length;`,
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
        // A composed name, which the survey of member names misses (`namesOfOtherRealms`), so the copy does not store it.
        `${PRELUDE}\nvar other = $262.createRealm().global;\nother["Ma" + "p"];`,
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
    "keeps the Script's declarations off a copy's global object, which lists its own names",
    async () => {
      // A fresh realm's global object has no enumerable property (§19). Not node's answer: in a worker started with
      // `--expose-gc` each context has an enumerable `gc`.
      await agreesWithNode(
        `${PRELUDE}\n${OTHER}var names = [];\nfor (var k in other) names.push(k);\nout = Object.keys(other).join() + ";" + names.join();
var own = other.Object.getOwnPropertyNames(other);
out += ";" + [own.indexOf("Array") >= 0, own.indexOf("out") < 0, own.indexOf("other") < 0].join();
var arrayNames = Object.getOwnPropertyNames(other.Array.prototype);
out += "," + (arrayNames.join() === Object.getOwnPropertyNames(Array.prototype).join());`,
        true,
        runnerOptions(),
        () => ";;true,true,true,true",
      );
    },
    SLOW,
  );

  it(
    "stops where another realm's object may lack a key, and at a name the realm does not store",
    async () => {
      const stops: readonly (readonly [string, string])[] = [
        // (#9011) Each realm answers the names of its own global object from its key table, which no other realm reads.
        ["out = Object.getOwnPropertyNames(other).length;", OTHER_GLOBAL_OBJECT],
        ["out = typeof Object.getOwnPropertyDescriptor(other, 'out');", OTHER_GLOBAL_OBJECT],
        ["Object.defineProperty(other, 'out', { value: 1 });", OTHER_GLOBAL_OBJECT],
        ["out = Object.keys(Object.assign({}, other)).length;", OTHER_GLOBAL_OBJECT],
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
