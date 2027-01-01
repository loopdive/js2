// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { directMethodResults } from "../src/backend/linear/method-results.js";
import type { NeutralInstr as Op } from "../src/wasm/model/neutral-instructions.js";
import * as emitter from "../src/emit/binary.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

afterEach(() => vi.restoreAllMocks());

const source = `
var trace=0, calls=0, token={};
function one(x){return x;}
function two(x){}
function three(x){if(this!==fs)throw 9;calls++;return arguments[1];}
function four(x){calls++;if(x===token)throw x;return x;}
function extra(){trace++;return "extra";}
var fs={a:one,b:three,c:two,d:four}, result="";
for(var k in fs)result+=fs[k]("x",extra());
if(result!=="xextraundefinedx"||trace!==4||calls!==2)throw 1;
if(fs.a(token,"more")!==token)throw 5;
fs.a=three;
if(fs.a(token,extra())!=="extra")throw 2;
var caught=false;
try {fs.d(token,extra())} catch(e){if(e!==token)throw 3;caught=true;}
if(!caught||trace!==6||calls!==4)throw 4;
`;

it.each(["linear", "wasmgc"] as const)(
  "preserves effects, identity, argument state, mutation and throws on %s",
  async (backend) => {
    const emission = vi.spyOn(emitter, "emitBinary");
    const result = await compileAfterRpc(source, {
      ...runnerOptions(),
      ...laneOptions(backend),
      deferTopLevelInit: true,
    });
    expect(result.errors.filter((e) => e.severity !== "warning")).toEqual([]);
    const { instance } = instantiatePreparedArtifact(result);
    (instance.exports.__module_init as () => void)();
    const mod = structuredClone(lastEmitted(emission)!);
    const names = ["one", "two", "three", "four"];
    for (const name of names)
      mod.functions.find((f) => f.name === name + "__value")!.body.unshift(...counter(mod, name));
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
    (exports.__module_init as () => void)();
    const counts = names.map((name) => (exports[name] as WebAssembly.Global).value);

    expect(counts).toEqual(backend === "linear" ? [0, 0, 2, 2] : [2, 1, 2, 2]);
  },
  120000,
);

it("requires the actual target and vector for both invocation conventions", () => {
  const get = (index: number): Op => ({ op: "local.get", index });
  const set = (index: number): Op => ({ op: "local.set", index });
  const arm = (save: Op, ...tail: Op[]): Op[] => [
    { op: "i32.const", value: 1 },
    get(3),
    { op: "sequence.new_fixed", type: 35, length: 1 },
    { op: "record.new", type: 36 },
    save,
    get(5),
    { op: "object.as", type: 40 },
    get(2),
    get(4),
    { op: "object.as", type: 42 },
    ...tail,
    { op: "function.call", type: 42 },
  ];
  const project = (body: Op[]) =>
    directMethodResults(body, [{ first: 8, count: 2, missing: false }], { dispatchers: [2], missing: 1, extras: 7 });
  const global: Op = { op: "global.set", index: 7 };
  for (const body of [arm(global), arm(global, set(8), get(0), get(8)), arm(set(7), set(8), get(6), get(7), get(8))]) {
    const branch = project(body).at(-1);
    expect(branch?.op === "if" && branch.else).toEqual(body);
  }
  for (const body of [
    arm(global, get(9)),
    arm(global, set(8), get(0), get(9)),
    arm(set(7), set(8), get(6), get(7), get(9)),
    arm(set(7), set(8), get(6), get(6), get(8)),
    arm({ ...global, index: 6 }),
    arm(set(4), set(8), get(6), get(4), get(8)),
  ])
    expect(project(body)).toBe(body);
});
