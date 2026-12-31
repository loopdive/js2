// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import { byteRead } from "../src/backend/linear/byte-reads.js";
import { SOURCE_POS } from "../src/wasm/model/instructions.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction, watFunctionNames } from "./helpers/wat-functions.js";
import { emitBinary } from "../src/emit/binary.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { BACKENDS, I32, INPUT, constant, instantiate, lower, nullable, outcome } from "./helpers/neutral-programs.js";

const values = [0x80, 2, 0xee, 4, 5, 6, 7, 0xfe, 0xff];
const widths = [2, 4, 8] as const;

function read(type: number, width: number, little: number): NeutralInstr[] {
  return [
    { op: "i64.const", value: 0n },
    ...values.map(constant),
    { op: "sequence.new_fixed", type, length: values.length },
    { op: "local.tee", index: 1 },
    ...Array.from({ length: width }, (_, i): NeutralInstr[] => [
      ...(i ? [{ op: "local.get" as const, index: 1 }] : []),
      INPUT,
      constant(i),
      { op: "i32.add" },
      { op: "sequence.get_unsigned", type },
      { op: "i64.extend_i32_u" },
      constant(8 * i),
      constant(8 * (width - 1 - i)),
      constant(little),
      { op: "select" },
      { op: "i64.extend_i32_u" },
      { op: "i64.shl" },
      { op: "i64.or" },
    ]).flat(),
  ];
}

const view = new DataView(Uint8Array.from(values).buffer);
function bits(width: number, offset: number, little: boolean) {
  if (width === 8) return view.getBigInt64(offset, little);
  return BigInt(width === 2 ? view.getUint16(offset, little) : view.getUint32(offset, little));
}

it.each(BACKENDS)("reads exact words at unaligned starts and traps beyond the byte array on %s", (backend) => {
  const mod = lower(backend, (tx) => {
    const type = tx.reserveType("bytes", {
      kind: "array",
      name: "bytes",
      element: { kind: "i8" },
      mutable: true,
    }).typeIndex;
    const functions = widths.flatMap((width) =>
      [0, 1].map((little) => {
        const name = "read" + width + "_" + little;
        const fn = tx.reserveFunction(name, name, { params: [I32], results: [{ kind: "i64" }] });
        return () => {
          tx.defineExport("export:" + name, name, fn);
          tx.fillFunction(fn, { locals: [{ name: "bytes", type: nullable(type) }], body: read(type, width, little) });
        };
      }),
    );
    tx.freezeReservations();
    for (const fill of functions) fill();
  });
  const api = instantiate(emitBinary(mod));
  for (const width of widths) {
    for (const little of [0, 1]) {
      const name = "read" + width + "_" + little;
      const f = api[name]!;
      const end = values.length - width;
      for (let at = 0; at <= end; at++) expect(f(at)).toBe(bits(width, at, !!little));
      for (const at of [end + 1, values.length, -1, 1 - width, 0x7fffffff]) expect(outcome(() => f(at))).toBe("trap");
      if (backend !== "linear") continue;
      const loads: string[] = [];
      walkInstructions(mod.functions.find((fn) => fn.name === name)!.body, (op) => {
        if (op.op.includes(".load") && "align" in op && op.align === 0) loads.push(op.op);
      });
      const word = width === 2 ? "i32.load16_u" : width === 4 ? "i32.load" : "i64.load";
      expect(loads).toEqual(little ? [word] : Array(width).fill("i32.load8_u"));
    }
  }
});

it("declines a change of source, offset, side effect or byte order", () => {
  const body = read(0, 4, 1);
  const at = body.findIndex((i) => i.op === "sequence.get_unsigned");
  const second = body.findIndex((i, n) => n > at && i.op === "sequence.get_unsigned");
  expect(byteRead(body, at, 0)?.width).toBe(4);
  function decline(index: number, substitute: NeutralInstr) {
    const changed = [...body];
    changed[index] = substitute;
    expect(byteRead(changed, at, 0)).toBeUndefined();
  }
  decline(second - 4, { op: "local.get", index: 3 });
  decline(second - 3, { op: "local.get", index: 2 });
  decline(second - 2, constant(2));
  decline(second, { op: "sequence.get_unsigned", type: 1 });
  decline(second + 2, constant(16));
  decline(second + 4, INPUT);
  decline(second + 4, { op: "call", funcIdx: 0 });
  decline(second + 4, { op: "i32.const", value: 1, [SOURCE_POS]: { file: "other.js", line: 2, column: 3 } });
  expect(byteRead(body.slice(0, -1), at, 0)).toBeUndefined();
});

it("uses word loads for the wider arms of a real numeric TypedArray read", async () => {
  const source = `function get(a,i) { return a[i|0]; }
var out = get(new Uint32Array(2),0) + get([1,2],1);`;
  const result = await compileAfterRpc(source, { ...runnerOptions(), ...laneOptions("linear"), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const wat = result.wat!;
  const name = watFunctionNames(wat).find((n) => n.endsWith("typed-array-read-number"));
  expect(name).toBeDefined();
  const body = watFunction(wat, name!);
  expect(body.match(/i32\.load8_u/g)).toHaveLength(1);
}, 300_000);
