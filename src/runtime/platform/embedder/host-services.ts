// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9195, #9168) What whoever embeds a compiled program answers for it: the clocks, the page, random
 * bits, and (#9257) when to enter it again. A program that asks for one imports it; any other program stays closed.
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
import { EMBEDDER_RANDOM, HOST_RANDOM } from "../../../shared/contracts/host-random.js";
import { RUN_JOBS } from "../../../shared/contracts/value-bridge-abi.js";
import { EMBEDDER_PAGE, PAGE_EXCHANGE } from "../../../shared/contracts/page-abi.js";
import type { FuncHandle, Instr, LocalDef } from "../../../wasm/model/instructions.js";
import type { Import, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { ifEmpty, localGet, localSet } from "../../wasmgc/values/emit-idioms.js";
import { isDropped } from "../../../wasm/physical/started-module.js";
import {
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

type Host = HostFunction & Provenance;

interface Service {
  /** The runtime function that asks. */
  readonly contract: string;
  /** What it asks. */
  readonly hosts: readonly Host[];
  /** Its code, with `hosts` at these indices and the time of the start in the global `origin`. */
  code(funcIndices: readonly number[], origin: number): Pick<WasmFunction, "locals" | "body">;
  /** What it answers while the compiler runs the start, where that does not depend on the host. */
  readonly whileCompiling?: Instr[];
}

const F64 = { kind: "f64" } as const;
const NOW: LocalDef = { name: "now", type: F64 };
const [DEADLINE, NOW_LOCAL] = [1, 2];

const CLOCK: Host = { ...EMBEDDER_CLOCK, params: [], results: [F64] };
const MONOTONIC_CLOCK: Host = { ...EMBEDDER_MONOTONIC_CLOCK, params: [], results: [F64] };
const PAGE: Host = { ...EMBEDDER_PAGE, params: [F64], results: [F64] };
const RANDOM: Host = { ...EMBEDDER_RANDOM, params: [], results: [F64] };
const WAKE: Host = { ...EMBEDDER_WAKE, params: [F64], results: [] };

const bodyOnly = (...body: Instr[]) => ({ locals: [], body });

/** The agent's time, which begins with the program: so a start that ran in the compiler counts as one that took no time. */
const agentTime = (now: number, origin: number): Instr[] => [
  { op: "call", funcIdx: now },
  { op: "global.get", index: origin },
  { op: "f64.sub" },
];

const SERVICES: readonly Service[] = [
  // A time value is a whole number, whatever the embedder answers.
  {
    contract: CLOCK_NOW,
    hosts: [CLOCK],
    code: ([now]) => bodyOnly({ op: "call", funcIdx: now! }, { op: "f64.floor" }),
  },
  {
    contract: AGENT_NOW,
    hosts: [MONOTONIC_CLOCK],
    code: ([now], origin) => bodyOnly(...agentTime(now!, origin)),
    whileCompiling: [{ op: "f64.const", value: 0 }],
  },
  {
    contract: AGENT_WAIT,
    hosts: [MONOTONIC_CLOCK],
    // Nothing else may run before the end of the wait, so the host does not get the control back.
    code: ([now], origin) => ({
      locals: [NOW],
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            ...agentTime(now!, origin),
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
    hosts: [MONOTONIC_CLOCK, WAKE],
    code: ([now, wake], origin) => ({
      locals: [NOW],
      body: [
        ...agentTime(now!, origin),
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
    hosts: [PAGE],
    code: ([exchange]) => bodyOnly(localGet(0), { op: "call", funcIdx: exchange! }),
  },
  {
    contract: HOST_RANDOM,
    hosts: [RANDOM],
    code: ([random]) => bodyOnly({ op: "call", funcIdx: random! }),
  },
];

/** `program` with the services it asks its embedder for; its instructions belong to the new module afterwards. */
export function withHostServices<M extends Module>(program: M): M {
  const asked = SERVICES.flatMap((service) => {
    const at = contractPosition(program, service.contract);
    return at === undefined || isDropped(program.functions[at]!) ? [] : [{ ...service, at }];
  });
  if (asked.length === 0) return program;
  const module = openModule(program);
  const hosts = [...new Set(asked.flatMap((service) => service.hosts))];
  const imports = importHostFunctions(module, hosts);
  module.platformCapabilityImportProvenance = new Map(imports.map((entry, index) => [entry, hosts[index]!]));
  const origin =
    module.globals.push({ name: "__origin", type: F64, mutable: true, init: [{ op: "f64.const", value: 0 }] }) - 1;
  for (const { at, hosts: own, code } of asked) {
    const indices = own.map((host) => hosts.indexOf(host));
    replaceBody(module, at, code(indices, origin));
  }
  if (hosts.includes(MONOTONIC_CLOCK)) startClock(module, hosts.indexOf(MONOTONIC_CLOCK), origin);
  return module;
}

/** The module's start reads the clock first. The host hears last of the timers that a start in the compiler left. */
function startClock(module: Module, now: number, origin: number): void {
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
      { op: "global.set", index: origin },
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
