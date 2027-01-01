// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { carryLocalReferenceFacts } from "../src/backend/wasmgc/program/local-reference-facts.js";
import * as emitter from "../src/emit/binary.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { STABLE_FUNC_BASE } from "../src/wasm/physical/function-handles.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { constant, I32, INPUT, neutralModule, onColumns } from "./helpers/neutral-programs.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

afterEach(() => vi.restoreAllMocks());

const source = `
function run(limit) {
  var count=0, bits=0, reads=0, caught=0, token={};
  function truth(x) {
    count++;
    if (x<0) throw token;
    return x>limit;
  }
  function mixed(x) {
    reads++;
    if (x===2) return null;
    if (x===1) return {};
    return x>limit;
  }
  function choose(x) {
    if (truth(x)) bits++;
    if (mixed(x)) bits+=2;
  }
  choose(3);
  if (bits!==3 || reads!==1 || count!==1) throw 1;
  try { choose(-1); } catch(e) { if(e!==token) throw 2; caught++; }
  if (bits!==3 || reads!==1 || count!==2 || caught!==1) throw 3;
  choose(2);
  if (bits!==3 || reads!==2 || count!==3) throw 4;
  choose(1);
  if (bits!==5 || reads!==3 || count!==4) throw 5;
  return choose;
}
run(2);
`;

it.each(["linear", "wasmgc"] as const)(
  "projects only the Boolean return, preserving effects and throws (%s)",
  async (backend) => {
    const emission = vi.spyOn(emitter, "emitBinary");
    const result = await compileAfterRpc(source, { ...runnerOptions(), ...laneOptions(backend) });
    expect(result.errors.filter((e) => e.severity !== "warning")).toEqual([]);
    const { instance } = instantiatePreparedArtifact(result);
    (instance.exports.__module_init as () => void)();
    const mod = structuredClone(lastEmitted(emission)!);
    mod.functions.find((fn) => fn.name === "__is_truthy")!.body.unshift(...counter(mod, "truthChecks"));
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
    (exports.__module_init as () => void)();
    // Only the three mixed results need a full conversion. The thrown call has no result.
    expect((exports.truthChecks as WebAssembly.Global).value).toBe(3);
  },
  120000,
);

const any = { kind: "anyref" } as const;
const call = (funcIdx: number): NeutralInstr => ({ op: "call", funcIdx });
const payload: NeutralInstr[] = [
  { op: "object.as", type: 0, proven: true },
  { op: "record.get", type: 0, field: 0 },
];

function example() {
  const mod = neutralModule();
  mod.types.push(
    { kind: "struct", role: "boolean", name: "B", fields: [{ name: "bit", type: I32, mutable: false }] },
    { kind: "func", params: [any], results: [I32] },
    { kind: "func", params: [I32], results: [any] },
    { kind: "func", params: [I32], results: [I32] },
  );
  function add(name: string, typeIdx: number, body: NeutralInstr[]) {
    mod.functions.push({ name, typeIdx, body, locals: [], exported: false });
  }
  add("registered", 1, [INPUT, ...payload]);
  add("box", 2, [INPUT, { op: "record.new", type: 0 }]);
  add("forward", 2, [INPUT, { op: "return_call", funcIdx: 1 }]);
  add("use", 3, [INPUT, call(2), call(0)]);
  add("__is_truthy", 1, [constant(0)]);
  mod.funcOrdinalToPosition.push(1, 0);
  mod.invocationContext = {
    globals: [0, 1, 2],
    constructRecord: [],
    adapters: [],
    booleanDemand: { box: STABLE_FUNC_BASE, check: STABLE_FUNC_BASE + 1 },
  };
  return mod;
}

const project = (mod: ReturnType<typeof example>) => onColumns(carryLocalReferenceFacts, mod).functions[3]!.body;

it("projects the actual payload through a tail return and resolves the registered handle", () => {
  expect(project(example())).toEqual([INPUT, call(2), ...payload]);
  const other = example();
  other.functions[3]!.body = [INPUT, call(2), call(4)];
  expect(project(other)).toEqual([INPUT, call(2), call(4)]);
});

it("leaves a nullable result and a call without ownership untouched", () => {
  const mixed = example();
  mixed.functions[2]!.body = [
    INPUT,
    { op: "if", blockType: { kind: "val", type: any }, then: [INPUT, call(1)], else: [{ op: "object.null", type: 0 }] },
  ];
  expect(project(mixed)).toEqual([INPUT, call(2), call(0)]);
  const foreign = example();
  foreign.invocationContext = undefined;
  expect(project(foreign)).toEqual([INPUT, call(2), call(0)]);
});

it("declines structurally similar records without a unique immutable Boolean layout", () => {
  for (const mode of ["missing", "duplicate", "wrapped", "mutable", "extensible"]) {
    const mod = example();
    const record = mod.types[0]!;
    if (record.kind !== "struct") throw new Error("Missing record");
    if (mode === "duplicate") mod.types.push({ ...record });
    if (mode === "wrapped")
      mod.types.push({ kind: "sub", name: "Other", type: { ...record }, superType: null, final: true });
    if (mode === "missing") record.role = undefined;
    if (mode === "mutable") record.fields[0]!.mutable = true;
    if (mode === "extensible") record.superTypeIdx = -1;
    expect(project(mod), mode).toEqual([INPUT, call(2), call(0)]);
  }
});

it("requires a unary reference-to-i32 check and never rewrites a shared list", () => {
  const wrong = example();
  wrong.functions[0]!.typeIdx = 3;
  expect(project(wrong)).toEqual([INPUT, call(2), call(0)]);
  const shared = example();
  const arm = [INPUT, call(2), call(0)];
  const body: NeutralInstr[] = [INPUT, { op: "if", blockType: { kind: "val", type: I32 }, then: arm, else: arm }];
  shared.functions[3]!.body = body;
  expect(project(shared)).toEqual(body);
});
