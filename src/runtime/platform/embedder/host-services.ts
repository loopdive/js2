// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9195, #9168, #9314) What whoever embeds a compiled program answers for it: the clocks, the page, the copies of
 * strings, and (#9257) when to enter it again. A program that asks for one imports it; any other program stays closed.
 */
import {
  AGENT_NOW,
  AGENT_REST,
  AGENT_WAIT,
  CLOCK_NOW,
  EMBEDDER_CLOCK,
  EMBEDDER_MONOTONIC_CLOCK,
  EMBEDDER_WAKE,
} from "../../../shared/contracts/host-time.js";
import { RUN_JOBS, VALUE_BRIDGE_PREFIX } from "../../../shared/contracts/value-bridge-abi.js";
import { EMBEDDER_PAGE, PAGE_EXCHANGE } from "../../../shared/contracts/page-abi.js";
import {
  FILL_UNITS,
  JS_STRING_COPIES,
  JS_STRING_MODULE,
  MAILBOX,
  SEND_UNITS,
} from "../../../shared/contracts/text-copy-abi.js";
import type { FuncHandle, Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, Import, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { ifEmpty, localGet, localSet } from "../../wasmgc/values/emit-idioms.js";
import {
  askedPosition,
  START_UP,
  contractPosition,
  defineFunction,
  type HostFunction,
  importHostFunctions,
  openModule,
  replaceBody,
} from "../host-functions.js";

type Provenance = { readonly capabilityId: string; readonly providerId: string };
type Module = PhysicalModuleStorage & { platformCapabilityImportProvenance?: Map<Import, Provenance> };

type Host = HostFunction & { readonly provenance?: Provenance };

interface Service {
  /** The runtime function that asks. */
  readonly contract: string;
  /** What it asks, for a runtime function with these parameters. */
  hosts(params: readonly ValType[]): readonly Host[];
  /** Its code, with `hosts` at these indices. */
  code(funcIndices: readonly number[], module: Module): Pick<WasmFunction, "locals" | "body">;
  /** What it answers while the compiler runs the start, where that does not depend on the host. */
  readonly whileCompiling?: Instr[];
}

const F64 = { kind: "f64" } as const;
const I32 = { kind: "i32" } as const;
const EXTERNREF = { kind: "externref" } as const;
const NOW: LocalDef = { name: "now", type: F64 };
const [DEADLINE, NOW_LOCAL] = [1, 2];

const CLOCK: Host = { ...EMBEDDER_CLOCK, params: [], results: [F64], provenance: EMBEDDER_CLOCK };
const MONOTONIC_CLOCK: Host = {
  ...EMBEDDER_MONOTONIC_CLOCK,
  params: [],
  results: [F64],
  provenance: EMBEDDER_MONOTONIC_CLOCK,
};
const PAGE: Host = { ...EMBEDDER_PAGE, params: [F64], results: [F64], provenance: EMBEDDER_PAGE };
const WAKE: Host = { ...EMBEDDER_WAKE, params: [F64], results: [], provenance: EMBEDDER_WAKE };

const bodyOnly = (...body: Instr[]) => ({ locals: [], body });

/** The mutable global `name`, added for the first service that asks, and exported if the embedder needs it. */
function ensureGlobal({ globals, exports }: Module, name: string, type: ValType, init: Instr, isExported = false) {
  const known = globals.findIndex((global) => global.name === name);
  if (known >= 0) return known;
  const index = globals.push({ name, type, mutable: true, init: [init] }) - 1;
  if (isExported) exports.push({ name, desc: { kind: "global", index } });
  return index;
}

/** Through this global a string goes to and from JavaScript. */
const mailboxOf = (module: Module): number =>
  ensureGlobal(module, VALUE_BRIDGE_PREFIX + MAILBOX, EXTERNREF, { op: "ref.null.extern" }, true);

/** The time of the start. */
const originOf = (module: Module): number => ensureGlobal(module, "__origin", F64, { op: "f64.const", value: 0 });

/** The agent's time, which begins with the program: so a start that ran in the compiler counts as one that took no time. */
const agentTime = (now: number, module: Module): Instr[] => [
  { op: "call", funcIdx: now },
  { op: "global.get", index: originOf(module) },
  { op: "f64.sub" },
];

const SERVICES: readonly Service[] = [
  // A time value is a whole number, whatever the embedder answers.
  {
    contract: CLOCK_NOW,
    hosts: () => [CLOCK],
    code: ([now]) => bodyOnly({ op: "call", funcIdx: now! }, { op: "f64.floor" }),
  },
  {
    contract: AGENT_NOW,
    hosts: () => [MONOTONIC_CLOCK],
    code: ([now], module) => bodyOnly(...agentTime(now!, module)),
    whileCompiling: [{ op: "f64.const", value: 0 }],
  },
  {
    contract: AGENT_WAIT,
    hosts: () => [MONOTONIC_CLOCK],
    // Nothing else may run before the end of the wait, so the host does not get the control back.
    code: ([now], module) => ({
      locals: [NOW],
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            ...agentTime(now!, module),
            localSet(NOW_LOCAL),
            localGet(NOW_LOCAL),
            localGet(DEADLINE),
            { op: "f64.lt" },
            { op: "br_if", depth: 0 },
          ],
        },
        localGet(NOW_LOCAL),
      ],
    }),
  },
  {
    contract: AGENT_REST,
    hosts: () => [MONOTONIC_CLOCK, WAKE],
    code: ([now, wake], module) => ({
      locals: [NOW],
      body: [
        ...agentTime(now!, module),
        localSet(NOW_LOCAL),
        localGet(DEADLINE),
        localGet(NOW_LOCAL),
        { op: "f64.sub" },
        { op: "f64.const", value: 0 },
        { op: "f64.max" },
        { op: "call", funcIdx: wake! },
        localGet(NOW_LOCAL),
      ],
    }),
    // The start of the instance asks.
    whileCompiling: [localGet(0)],
  },
  {
    contract: PAGE_EXCHANGE,
    hosts: () => [PAGE],
    code: ([exchange]) => bodyOnly(localGet(0), { op: "call", funcIdx: exchange! }),
  },
  {
    contract: FILL_UNITS,
    hosts: ([units]) => [
      {
        module: JS_STRING_MODULE,
        name: JS_STRING_COPIES.fill,
        params: [EXTERNREF, units!, I32],
        results: [I32],
      },
    ],
    // The mailbox keeps no string alive.
    code: ([fill], module) => {
      const mailbox = mailboxOf(module);
      return bodyOnly(
        { op: "global.get", index: mailbox },
        localGet(0),
        { op: "i32.const", value: 0 },
        { op: "call", funcIdx: fill! },
        { op: "drop" },
        { op: "ref.null.extern" },
        { op: "global.set", index: mailbox },
      );
    },
  },
  {
    contract: SEND_UNITS,
    hosts: (params) => [
      { module: JS_STRING_MODULE, name: JS_STRING_COPIES.send, params, results: [{ kind: "ref_extern" }] },
    ],
    code: ([send], module) =>
      bodyOnly(
        localGet(0),
        localGet(1),
        localGet(2),
        { op: "call", funcIdx: send! },
        { op: "global.set", index: mailboxOf(module) },
      ),
  },
];

function paramsOf({ functions, types }: Module, at: number): readonly ValType[] {
  const type = types[functions[at]!.typeIdx]!;
  if (type.kind !== "func") throw new Error("host services: a function without a function type");
  return type.params;
}

interface AskedService extends Omit<Service, "hosts"> {
  /** Where the program's function for it is. */
  readonly at: number;
  readonly hosts: readonly Host[];
}

const askedOf = (program: Module): AskedService[] =>
  SERVICES.flatMap((service) => {
    const at = askedPosition(program, service.contract);
    return at === undefined ? [] : [{ ...service, at, hosts: service.hosts(paramsOf(program, at)) }];
  });

/** Imports `hosts` into the open `module`. */
function importHosts(module: Module, hosts: readonly Host[]): void {
  const imports = importHostFunctions(module, hosts);
  module.platformCapabilityImportProvenance = new Map(
    imports.flatMap((entry, index) => {
      const { provenance } = hosts[index]!;
      return provenance ? [[entry, provenance] as const] : [];
    }),
  );
}

/** Imports `hosts` into the open `module`, and lets the services `asked` of it call them. */
function serve(module: Module, asked: readonly AskedService[], hosts: readonly Host[]): void {
  importHosts(module, hosts);
  for (const { at, hosts: own, code } of asked) {
    const indices = own.map((host) => hosts.indexOf(host));
    replaceBody(module, at, code(indices, module));
  }
}

/** `program` with the services it asks its embedder for; its instructions belong to the new module afterwards. */
export function withHostServices<M extends Module>(program: M): M {
  const asked = askedOf(program);
  if (asked.length === 0) return program;
  const module = openModule(program);
  const hosts = [...new Set(asked.flatMap((service) => service.hosts))];
  serve(module, asked, hosts);
  if (hosts.includes(MONOTONIC_CLOCK)) startClock(module, hosts.indexOf(MONOTONIC_CLOCK));
  return module;
}

/**
 * (#9595) What a compiled library asks for. It is finished before its programs are known, so its first functions stand for
 * these: a program that needs the first of them imports those in their place, and no other index moves.
 */
const LIBRARY_HOSTS: readonly Host[] = [CLOCK, MONOTONIC_CLOCK, WAKE];
export const HOST_SLOTS = LIBRARY_HOSTS.length;

/** Turns the imports of the open `module` from the one at `first` into functions of its own, which keep their indices. */
function fillSlots(module: Module, first: number): void {
  const slots = module.imports.splice(first).map(({ name, desc }): WasmFunction => {
    if (desc.kind !== "func") throw new Error("host services: a slot is a function");
    const { results } = module.types[desc.typeIdx] as FuncTypeDef;
    const body: Instr[] = results.map(() => ({ op: "f64.const", value: 0 }));
    return { name, typeIdx: desc.typeIdx, locals: [], body, exported: false };
  });
  module.functions.unshift(...slots);
  module.funcOrdinalToPosition = module.funcOrdinalToPosition.map((position) => position + slots.length);
}

export interface LibraryWithSlots<M> {
  readonly module: M;
  /**
   * By the position of a function in the library: how many of its slots a program that reaches it needs. More than
   * {@link HOST_SLOTS}: the library cannot carry that program.
   */
  readonly asks: readonly (readonly [position: number, slots: number])[];
}

/** The finished `library` behind its {@link HOST_SLOTS}; its instructions belong to the new module afterwards. */
export function withHostSlots<M extends Module>(library: M): LibraryWithSlots<M> {
  const asked = askedOf(library);
  const slotOf = (host: Host): number => (LIBRARY_HOSTS.includes(host) ? LIBRARY_HOSTS.indexOf(host) : HOST_SLOTS);
  // Every program rests at its end, which the host has to hear of only where it has read the time to wait for one.
  const asks = asked.flatMap(({ contract, at, hosts }) =>
    contract === AGENT_REST
      ? []
      : [[at, 1 + Math.max(...hosts.map(slotOf), contract === AGENT_NOW ? slotOf(WAKE) : 0)] as const],
  );
  const module = openModule(library);
  const served = asked.filter(({ hosts }) => hosts.every((host) => LIBRARY_HOSTS.includes(host)));
  serve(module, served, LIBRARY_HOSTS);
  fillSlots(module, 0);
  return { module, asks };
}

/** `program`, which is on a library with slots, with its first `count` hosts; its instructions belong to the new module. */
export function onHostSlots<M extends Module>(program: M, count: number): M {
  const module = openModule(program);
  importHosts(module, LIBRARY_HOSTS);
  fillSlots(module, count);
  const now = LIBRARY_HOSTS.indexOf(MONOTONIC_CLOCK);
  if (count > now) startClock(module, now);
  return module;
}

/** The module's start reads the clock first. The host hears last of the timers that a start in the compiler left. */
function startClock(module: Module, now: number): void {
  const [start, defersStart, runJobs] = [
    module.startFuncIdx,
    module.exports.some(({ name }) => name === START_UP),
    module.exports.find(({ name }) => name === RUN_JOBS)?.desc.index,
  ];
  const call = (funcIdx: FuncHandle | undefined): Instr[] => (funcIdx === undefined ? [] : [{ op: "call", funcIdx }]);
  module.startFuncIdx = defineFunction(
    module,
    "__start_clock",
    { params: [], results: [] },
    bodyOnly(
      { op: "call", funcIdx: now },
      { op: "global.set", index: originOf(module) },
      ...call(start),
      ...(defersStart ? [] : call(runJobs)),
    ),
  );
}

/** `program` that traps where it asks its embedder: what depends on the answer cannot run while compiling. */
export function trappingOnServices<M extends PhysicalModuleStorage>(program: M): M {
  const module = { ...program, functions: [...program.functions] };
  for (const { contract, whileCompiling = [{ op: "unreachable" } as const] } of SERVICES)
    replaceBody(module, contractPosition(program, contract), bodyOnly(...whileCompiling));
  return module;
}
