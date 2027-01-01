// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { captureNativeStdout } from "../scripts/test262-native-drain.mjs";
import { requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { BACKENDS } from "./helpers/neutral-programs.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { ORDINARY_INSTANCES } from "./helpers/ordinary-instances.js";
import { freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { LARGE_PROTOTYPE } from "./helpers/value-list-programs.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

// Exercise the same call site from its first use through descriptor changes and restoration.
const readers = `
var calls = 0;
function readProto(x) {
  try { return Object.getPrototypeOf(x); } finally { calls++; }
}
function shadow(Object) {
  try { return Object.getPrototypeOf(); } finally { calls++; }
}
`;
const program = `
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
out += ":" + (readProto([]) === Array.prototype) + ":" + calls;
`;

// Keep the compact-record probe in Get even when a constructor could use a struct.
const records = `"use strict";
${ORDINARY_INSTANCES}
${LARGE_PROTOTYPE}
function Record(a) { this.x = a; this.y = 2; this.z = 3; }
`;
it.each(
  BACKENDS.flatMap((backend) => [
    { backend, records: false },
    { backend, records: true },
  ]),
)(
  "$backend probes live builtin data and preserves the receiver on misses (records=$records)",
  async ({ backend, records: withRecords }) => {
    const prelude = (withRecords ? records : "") + readers;
    const source = program + (withRecords ? 'out += ":" + (readProto(new Record(4)) === Record.prototype);' : "");
    // Keep the mutations in a host call so startup evaluation cannot consume the test.
    const result = await compileAfterRpc(prelude + "export function run() {" + source + "console.log(out);}", {
      ...runnerOptions(),
      ...laneOptions(backend),
      scriptGoal: false,
      emitWat: true,
    });
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    const { exports } = instantiatePreparedArtifact(result).instance;
    (exports.__module_init as () => void)();
    const lines: string[] = [];
    (exports.run as () => void)();
    captureNativeStdout(exports, (line: string) => lines.push(line));
    expect(lines).toEqual([freshRealmOut(prelude + source)]);

    // General Get alone would produce the same output. Check the inlined lookup and its miss continuation.
    const wat = result.wat!;
    expect(wat.includes("(func $__create_compact_record ")).toBe(withRecords);
    const read = watFunction(wat, "readProto");
    // A shadowing object may still load its own field. Look for the entry key.
    const lookup = backend === "wasmgc" ? "array.get" : "i64.load offset=0";
    expect(read).toContain(lookup);
    expect(watCallTargets(wat, read)).toContain("native-realm:source-objects:js.object.get");
    expect(watFunction(wat, "shadow")).not.toContain(lookup);
  },
  180_000,
);
