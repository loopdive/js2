// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { captureNativeStdout } from "../scripts/test262-native-drain.mjs";
import { requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { BACKENDS } from "./helpers/neutral-programs.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

// Exercise the same call site from its first use through descriptor changes and restoration.
const program = `
function readProto(x) { return Object.getPrototypeOf(x); }
function shadow(Object) { return Object.getPrototypeOf(); }
var out = String(readProto({}) === Object.prototype), hits = 0;
var original = Object.getPrototypeOf;
function replacement(x) { return this === Object ? x + 1 : -1; }
Object.getPrototypeOf = replacement;
out += ":" + readProto(7);
Object.defineProperty(Object, "getPrototypeOf", {
  configurable: true, get: function () { hits++; return this === Object ? replacement : null; }
});
out += ":" + readProto(9) + ":" + hits;
delete Object.getPrototypeOf;
out += ":" + typeof Object.getPrototypeOf;
Object.defineProperty(Function.prototype, "getPrototypeOf", {
  configurable: true, get: function () { hits++; return this === Object ? replacement : null; }
});
out += ":" + readProto(11) + ":" + hits;
delete Function.prototype.getPrototypeOf;
Object.defineProperty(Object, "getPrototypeOf", {
  configurable: true, get: function () { hits++; throw 17; }
});
try { readProto(12); } catch (e) { out += ":" + e + ":" + hits; }
delete Object.getPrototypeOf;
Object.getPrototypeOf = 42;
try { readProto(15); } catch (e) { out += ":" + e.name; }
out += ":" + shadow({ getPrototypeOf: function () { return 16; } });
Object.getPrototypeOf = original;
out += ":" + (readProto([]) === Array.prototype);
`;

it.each(BACKENDS)(
  "%s probes a builtin's current own data and preserves the receiver on misses",
  async (backend) => {
    const result = await compileAfterRpc(program + "console.log(out);", {
      ...runnerOptions(),
      ...laneOptions(backend),
      emitWat: true,
    });
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    const { exports } = instantiatePreparedArtifact(result).instance;
    (exports.__module_init as () => void)();
    const lines: string[] = [];
    captureNativeStdout(exports, (line: string) => lines.push(line));
    expect(lines).toEqual([freshRealmOut(program)]);

    // General Get alone would produce the same output. Check the inlined lookup and its miss continuation.
    const wat = result.wat!;
    const read = watFunction(wat, "readProto");
    const lookup = backend === "wasmgc" ? "array.get" : "i64.load";
    expect(read).toContain(lookup);
    expect(watCallTargets(wat, read)).toContain("native-realm:source-objects:js.object.get");
    expect(watFunction(wat, "shadow")).not.toContain(lookup);
  },
  180_000,
);
