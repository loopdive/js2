// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9195, #9168, #9314) What whoever embeds a compiled program answers for it: the clocks, the page, random
 * bits, the copies of strings, and (#9257) when to enter it again. A program that asks for one imports it; any other
 * program stays closed.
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
import { RUN_JOBS, VALUE_BRIDGE_PREFIX } from "../../../shared/contracts/value-bridge-abi.js";
import { CALLS_WAITING, EMBEDDER_PAGE, PAGE_EXCHANGE } from "../../../shared/contracts/page-abi.js";
import {
  FILL_UNITS,
  JS_STRING_COPIES,
  JS_STRING_MODULE,
  MAILBOX,
  SEND_UNITS,
} from "../../../shared/contracts/text-copy-abi.js";
import type { FuncHandle, Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { Import, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { localGet, localSet } from "../../wasmgc/values/emit-idioms.js";
import {
  askedPosition,
  START_UP,
  contractPosition,
  defineFunction,
  ensureGlobal,
  type HostFunction,
  importHostFunctions,
  openModule,
  position,
  replaceBody,
} from "../host-functions.js";
import { StillTime } from "../still-time.js";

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
const RANDOM: Host = { ...EMBEDDER_RANDOM, params: [], results: [F64], provenance: EMBEDDER_RANDOM };
const WAKE: Host = { ...EMBEDDER_WAKE, params: [F64], results: [], provenance: EMBEDDER_WAKE };

const bodyOnly = (...body: Instr[]) => ({ locals: [], body });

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

/**
 * Around a call that lets the page call the program, where the module counts them. The page answers errors too. Should
 * it throw one nonetheless, such as on a full stack, then the call counts as waiting and nothing moves again.
 */
function countingCalls({ globals }: Module): { readonly enter: Instr[]; readonly leave: Instr[] } {
  const index = position(globals, CALLS_WAITING);
  if (index === undefined) return { enter: [], leave: [] };
  const by = (value: number): Instr[] => [
    { op: "global.get", index },
    { op: "i32.const", value },
    { op: "i32.add" },
    { op: "global.set", index },
  ];
  return { enter: by(1), leave: by(-1) };
}

/** The answers of a clock that runs. */
const RUNNING_TIME: readonly Service[] = [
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
];

/** (#9503) The time that stands still while the program runs, of the clock that a function reads. */
const stillTime = (now: number, module: Module) => new StillTime(module, [{ op: "call", funcIdx: now }]);

/** The answers of that. */
const STILL_TIME: readonly Service[] = [
  { contract: CLOCK_NOW, hosts: () => [CLOCK], code: ([now], module) => stillTime(now!, module).clockNow() },
  { contract: AGENT_NOW, hosts: () => [CLOCK], code: ([now], module) => stillTime(now!, module).agentNow() },
  { contract: AGENT_WAIT, hosts: () => [CLOCK], code: ([now], module) => stillTime(now!, module).skip() },
  {
    contract: AGENT_REST,
    hosts: () => [CLOCK, WAKE],
    code: ([now, wake], module) => stillTime(now!, module).waitAtHost({ op: "call", funcIdx: wake! }),
  },
];

const OTHER_SERVICES: readonly Service[] = [
  {
    contract: PAGE_EXCHANGE,
    hosts: () => [PAGE],
    code: ([exchange], module) => {
      const { enter, leave } = countingCalls(module);
      return bodyOnly(...enter, localGet(0), { op: "call", funcIdx: exchange! }, ...leave);
    },
  },
  {
    contract: HOST_RANDOM,
    hosts: () => [RANDOM],
    code: ([random]) => bodyOnly({ op: "call", funcIdx: random! }),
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

/** `program` with the services it asks its embedder for; its instructions belong to the new module afterwards. */
export function withHostServices<M extends Module>(program: M, hidesTime: boolean): M {
  const services = [...(hidesTime ? STILL_TIME : RUNNING_TIME), ...OTHER_SERVICES];
  const asked = services.flatMap((service) => {
    const at = askedPosition(program, service.contract);
    return at === undefined ? [] : [{ ...service, at, hosts: service.hosts(paramsOf(program, at)) }];
  });
  if (asked.length === 0) return program;
  const module = openModule(program);
  const hosts = [...new Set(asked.flatMap((service) => service.hosts))];
  const imports = importHostFunctions(module, hosts);
  module.platformCapabilityImportProvenance = new Map(
    imports.flatMap((entry, index) => {
      const { provenance } = hosts[index]!;
      return provenance ? [[entry, provenance] as const] : [];
    }),
  );
  for (const { at, hosts: own, code } of asked) {
    const indices = own.map((host) => hosts.indexOf(host));
    replaceBody(module, at, code(indices, module));
  }
  if (hidesTime && hosts.includes(CLOCK)) {
    const time = stillTime(hosts.indexOf(CLOCK), module);
    startBehind(module, time.begin());
    time.connectExports();
  } else if (hosts.includes(MONOTONIC_CLOCK)) {
    startBehind(module, [
      { op: "call", funcIdx: hosts.indexOf(MONOTONIC_CLOCK) },
      { op: "global.set", index: originOf(module) },
    ]);
  }
  return module;
}

/** The module's start reads the clock first. The host hears last of the timers that a start in the compiler left. */
function startBehind(module: Module, readClock: Instr[]): void {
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
    bodyOnly(...readClock, ...call(start), ...(defersStart ? [] : call(runJobs))),
  );
}

/** `program` that traps where it asks its embedder: what depends on the answer cannot run while compiling. */
export function trappingOnServices<M extends PhysicalModuleStorage>(program: M): M {
  const module = { ...program, functions: [...program.functions] };
  for (const { contract, whileCompiling = [{ op: "unreachable" } as const] } of [...RUNNING_TIME, ...OTHER_SERVICES])
    replaceBody(module, contractPosition(program, contract), bodyOnly(...whileCompiling));
  return module;
}
