// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames, watFunctionVersions } from "./helpers/wat-functions.js";

it.each([
  ["fixed", "", false],
  ["resize", "buffer.resize(7);", false],
  ["transfer", "buffer.transfer();", true],
  ["explicit detach", "__js2wasm_detach_array_buffer(buffer);", true],
] as const)(
  "checks detachment only for reachable buffer operations (%s)",
  async (operation, change, checks) => {
    const resize = operation === "resize";
    const source = `function read(o, i) { return o[i]; }
    var buffer = new ArrayBuffer(16${resize ? ", {maxByteLength: 32}" : ""}), view = new Uint8Array(buffer, 3, 5);
    view[0] = 77;
    var out = read([1], 0) + ":" + read(view, 0) + ":";
    ${change}
    out += read(view, 0) + ":" + read(view, 5);
    if (out !== "1:77:${checks || resize ? "undefined" : "77"}:undefined") throw out;`;
    const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    const { exports } = instantiatePreparedArtifact(result).instance;
    (exports.__module_init as () => void)();
    const wat = result.wat!;
    const names = watFunctionNames(wat);
    const name = names.find((name) => name.endsWith("typed-array-read-number"));
    expect(name).toBeDefined();
    expect(watCallTargets(wat, watFunctionVersions(wat, "read"))).toContain(name);
    const read = watFunction(wat, name!);
    expect(read).toContain("array.get_u");
    const general = names.find((name) => name.endsWith("typed-array-element-get"));
    expect(general).toBeDefined();
    for (const body of [read, watFunction(wat, general!)]) {
      expect(body.includes("ref.is_null")).toBe(checks);
      expect(watCallTargets(wat, body).includes("__realm_buffer_view-byte-length")).toBe(resize);
    }
  },
  300_000,
);
