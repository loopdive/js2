// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import {
  quickjsArtifactCacheDir,
  quickjsArtifactCacheKey,
  readQuickjsArtifact,
} from "../scripts/quickjs-eval-provider.mjs";
import { defaultRuntimeEvalProviderCacheDir } from "../scripts/runtime-eval-provider.mjs";
import { instantiateArtifact } from "../scripts/quickjs-artifact/wasi-stub.mjs";
import { JS_TAG, jsValue } from "../src/shared/contracts/quickjs-layout.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { emitBinary } from "../src/emit/binary.js";
import {
  INPUT,
  I32,
  nullable,
  reserveRecord,
  run,
  lower,
  instantiate,
  reserveBodies,
} from "./helpers/neutral-programs.js";
import { laneOptions } from "./helpers/backend-parity.js";

const objects = [
  "{x:n}",
  "[n]",
  "shared",
  "function(){return n}",
  "new Proxy({x:n},{})",
  "/a/",
  "new Date(n)",
  "new Number(n)",
  "new Map()",
  "new Set()",
  "new Uint8Array(2)",
  "new ArrayBuffer(4)",
  "Promise.resolve(7)",
  'new Error("ok")',
  "Object.create(null)",
  "Array.prototype.map",
  "new WeakMap()",
  "new DataView(new ArrayBuffer(4))",
];
const source = `
  const shared:any = {x: 41};
  export let current:any = shared;
  function value(n:number):any {
    ${objects.map((code, i) => `if(n===${i}) return ${code};`).join("\n")}
    return n === -1 ? null : "text";
  }
  export function select(n:number):number {
    current = value(n);
    return typeof current === "function" ? 1 : 0;
  }
  export function update(n:number):number {
    if(current !== shared) return -1;
    current.x += n;
    return shared.x;
  }
`;
let compiled: Promise<WebAssembly.Module> | undefined;
async function compileProgram() {
  const result = await compileAfterRpc(
    source,
    {
      ...laneOptions("linear"),
      optimize: false,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    },
    undefined,
    "refuse",
  );
  expect(result.errors).toEqual([]);
  return new WebAssembly.Module(result.binary as BufferSource);
}

async function program() {
  const instance = new WebAssembly.Instance(await (compiled ??= compileProgram()));
  return instance.exports as { current: WebAssembly.Global; select(n: number): number; update(n: number): number };
}

it("keeps the public object tag through startup, subtype widening, mutation and calls", async () => {
  const e = await program();
  const first = e.current.value;
  expect(first >> 32n).toBe(-1n);
  expect(e.update(1)).toBe(42);
  for (const [i, code] of objects.entries()) {
    expect(e.select(i), code).toBe(i === 3 || i === 15 ? 1 : 0);
    const value = e.current.value;
    expect(value >> 32n, code).toBe(-1n);
    expect(value & 0xffffffffn, code).not.toBe(0n);
    expect(e.update(1), code).toBe(code === "shared" ? 43 : -1);
  }
  e.select(-1);
  expect(e.current.value).toBe(jsValue(JS_TAG.NULL, 0));
  e.select(-2);
  expect(e.current.value >> 32n).toBe(BigInt(JS_TAG.STRING));
}, 60000);

const artifact = readQuickjsArtifact(
  process.env.JS2WASM_QUICKJS_ARTIFACT_DIR ??
    quickjsArtifactCacheDir(defaultRuntimeEvalProviderCacheDir(), quickjsArtifactCacheKey()),
);

it.skipIf(!artifact)(
  "agrees with the linked wasm32 QuickJS value reader on the exact eight bytes",
  async () => {
    const e = await program();
    const { instance } = await instantiateArtifact(artifact!.binary);
    const q = instance.exports as {
      memory: WebAssembly.Memory;
      qjs_malloc_raw(n: number): number;
      qjs_free_raw(p: number): void;
      qjs_tag(p: number): number;
      qjs_handle_raw(p: number): bigint;
      qjs_abi_jsvalue_size(): number;
      qjs_abi_tag_offset(): number;
      qjs_abi_payload_offset(): number;
      qjs_abi_tag_object(): number;
    };
    expect(q.qjs_abi_jsvalue_size()).toBe(8);
    expect(q.qjs_abi_payload_offset()).toBe(0);
    expect(q.qjs_abi_tag_offset()).toBe(4);
    expect(q.qjs_abi_tag_object()).toBe(JS_TAG.OBJECT);
    // Only inspect value bits. The address in the low word belongs to the compiled heap.
    // Never pass this scratch cell to a property operation or JS_FreeValue.
    const cell = q.qjs_malloc_raw(8);
    expect(cell).not.toBe(0);
    try {
      const memory = new DataView(q.memory.buffer);
      for (const i of [...objects.keys(), -1, -2]) {
        e.select(i);
        const value = e.current.value;
        memory.setBigInt64(cell, value, true);
        expect(q.qjs_handle_raw(cell)).toBe(value);
        expect(q.qjs_tag(cell)).toBe(i === -1 ? JS_TAG.NULL : i === -2 ? JS_TAG.STRING : JS_TAG.OBJECT);
      }
    } finally {
      q.qjs_free_raw(cell);
    }
  },
  60000,
);

it("keeps receiver and internal records with identical fields distinct when widening", () => {
  const e = run("linear", (tx) => {
    const base = reserveRecord(tx, "base", [I32], -1, "js-object");
    const child = reserveRecord(tx, "child", [I32, I32], base);
    const internal = reserveRecord(tx, "internal", [I32]);
    const reserve = (name: string) => tx.reserveFunction(name, name, { params: [I32], results: [{ kind: "anyref" }] });
    const make = reserve("make"),
      other = reserve("other");
    tx.freezeReservations();
    tx.defineExport("export:make", "make", make);
    tx.defineExport("export:other", "other", other);
    tx.fillFunction(make, {
      locals: [{ name: "widened", type: nullable(base) }],
      body: [
        INPUT,
        INPUT,
        { op: "record.new", type: child },
        { op: "local.set", index: 1 },
        { op: "local.get", index: 1 },
      ],
    });
    tx.fillFunction(other, { locals: [], body: [INPUT, { op: "record.new", type: internal }] });
  });
  expect((e.make!(42) as bigint) >> 32n).toBe(-1n);
  expect((e.other!(42) as bigint) >> 32n).toBe(-3n);
});

it("rejects a receiver subtype that would change its tag when widened", () => {
  expect(() =>
    run("linear", (tx) => {
      const base = reserveRecord(tx, "internal", [I32]);
      reserveRecord(tx, "child", [I32, I32], base, "js-object");
      tx.freezeReservations();
    }),
  ).toThrow(/incompatible JavaScript object family/);
});

it("keeps the same private representation for objects in closed modules", () => {
  function binary(role?: "js-object") {
    const module = lower("linear", (tx) => {
      const receiver = reserveRecord(tx, "receiver", [I32], -1, role);
      const holder = reserveRecord(tx, "holder", [{ kind: "anyref" }]);
      const fill = reserveBodies(tx, {
        read: [
          INPUT,
          { op: "record.new", type: receiver },
          { op: "record.new", type: holder },
          { op: "record.get", type: holder, field: 0 },
          { op: "object.as", type: receiver },
          { op: "record.get", type: receiver, field: 0 },
        ],
      });
      tx.freezeReservations();
      fill();
    });
    return emitBinary(module);
  }
  const bytes = binary("js-object");
  expect(bytes).toEqual(binary());
  expect(instantiate(bytes).read!(89)).toBe(89);
});
