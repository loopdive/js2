// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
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
