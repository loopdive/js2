// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { intlService } from "./direct-intl.js";
import { INTL_EXCHANGE, type IntlKind } from "../../../shared/contracts/direct-intl.js";
import { outputStrings, exposeStrings, stringCopies, stringLength, pageText, pageTransfer } from "./js-strings.js";
import { directDomService } from "./direct-dom.js";
import type { DirectDom } from "../../../shared/contracts/direct-dom.js";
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
import {
  COMPONENT_ADAPTER,
  COMPONENT_INVOKE,
  RUN_JOBS,
  VALUE_BRIDGE_PREFIX,
} from "../../../shared/contracts/value-bridge-abi.js";
import { CALLS_WAITING, EMBEDDER_PAGE, PAGE_EXCHANGE } from "../../../shared/contracts/page-abi.js";
import { FILL_UNITS, SEND_UNITS } from "../../../shared/contracts/text-copy-abi.js";
import type { FuncHandle, Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { Import, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { PackedStorage } from "../../../wasm/physical/packed-code.js";
import { localGet, localSet } from "../../wasmgc/values/emit-idioms.js";
import {
  askedPosition,
  signatureAt,
  START_UP,
  contractPosition,
  defineFunction,
  ensureGlobal,
  fillSlots,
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

function otherServices(
  js?: Module,
  direct?: ReturnType<typeof directDomService>,
  intl?: readonly IntlKind[],
): readonly Service[] {
  const { fillUnits, sendUnits } = stringCopies(js);
  return [
    {
      contract: COMPONENT_INVOKE,
      hosts: () => [{ ...COMPONENT_ADAPTER, params: [F64, F64], results: [F64] }],
      code: ([invoke]) => bodyOnly(localGet(0), localGet(1), { op: "call", funcIdx: invoke! }),
    },
    {
      contract: PAGE_EXCHANGE,
      hosts: () => (js ? [PAGE, pageText] : [PAGE]),
      code: ([exchange, text], module) => {
        const { enter, leave } = countingCalls(module);
        return bodyOnly(
          ...(text === undefined ? [] : pageTransfer(module, text)),
          ...enter,
          localGet(0),
          { op: "call", funcIdx: exchange! },
          ...leave,
        );
      },
      ...direct,
    },
    {
      contract: HOST_RANDOM,
      hosts: () => [RANDOM],
      code: ([random]) => bodyOnly({ op: "call", funcIdx: random! }),
    },
    { contract: INTL_EXCHANGE, ...intlService(intl ?? []) },
    { contract: FILL_UNITS, ...fillUnits },
    { contract: SEND_UNITS, ...sendUnits },
  ];
}
const OTHER_SERVICES = otherServices();

interface AskedService extends Omit<Service, "hosts"> {
  /** Where the program's function for it is. */
  readonly at: number;
  readonly hosts: readonly Host[];
}

const askedOf = (program: Module, services: readonly Service[]): AskedService[] =>
  services.flatMap((service) => {
    const at = askedPosition(program, service.contract);
    return at === undefined
      ? []
      : [{ ...service, at, hosts: service.hosts(signatureAt(program, program.functions[at]!.typeIdx).params) }];
  });

/** Imports `hosts` into the open `module`. */
export function importHosts(module: Module, hosts: readonly Host[]): void {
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
export function withHostServices<M extends Module>(
  program: M,
  hidesTime: boolean,
  randomOnly = false,
  options: { directPage?: DirectDom; jsStringBuiltins?: boolean; intlReceivers?: readonly IntlKind[] } = {},
): M {
  const { directPage, jsStringBuiltins: jsStrings } = randomOnly ? {} : options;
  const direct = directPage && directDomService(directPage);
  const js = jsStrings ? openModule(program) : undefined;
  const others = js || direct ? otherServices(js, direct, options.intlReceivers) : OTHER_SERVICES;
  const services = randomOnly
    ? OTHER_SERVICES.filter(({ contract }) => contract === HOST_RANDOM)
    : [...(hidesTime ? STILL_TIME : RUNNING_TIME), ...others];
  const asked = askedOf(program, services);
  if (!js && asked.length === 0) return program;
  const module = js ?? openModule(program);
  const copies = jsStrings && module.exports.some(({ name }) => name === VALUE_BRIDGE_PREFIX + "text_receive");
  const hosts = [...new Set([...asked.flatMap((service) => service.hosts), ...(copies ? [stringLength] : [])])];
  const output = js && outputStrings(js, hosts);
  if (!output && asked.length === 0) return program;
  serve(module, asked, hosts);
  output?.();
  if (copies) exposeStrings(module, hosts.indexOf(stringLength));
  if (hidesTime && hosts.includes(CLOCK)) {
    const time = stillTime(hosts.indexOf(CLOCK), module);
    startBehind(module, time.begin());
    time.connectExports();
  } else if (hosts.includes(MONOTONIC_CLOCK)) startBehind(module, readClock(module, hosts.indexOf(MONOTONIC_CLOCK)));
  direct?.finish(module);
  return module;
}

/**
 * (#9595) What a compiled library may ask for. It is finished before its programs are known, so its first functions stand
 * for these: a program that needs the first of them imports those in their place, and no other index moves.
 */
const LIBRARY_HOSTS: readonly Host[] = [CLOCK, MONOTONIC_CLOCK, WAKE, RANDOM];
/** A script that drains its own jobs must never request a host wakeup. Give it just the random slot. */
const slotHosts = (randomOnly: boolean): readonly Host[] => (randomOnly ? [RANDOM] : LIBRARY_HOSTS);
export const HOST_SLOTS = LIBRARY_HOSTS.length;
/** The imports that the first `slots` of them stand for. */
export const slotImports = (slots: number, randomOnly = false): readonly Pick<Import, "module" | "name">[] =>
  slotHosts(randomOnly)
    .slice(0, slots)
    .map(({ module, name }) => ({ module, name }));
/** The slots of a program that asks for the date alone, and of one that asks for any time or waits. */
export const DATE_SLOTS = 1;
export const TIME_SLOTS = 3;

/** The services `program` asks of those hosts alone, in the functions at `called`. */
const askedOfLibraryHosts = (
  program: Module,
  available: readonly Host[],
  called: (position: number) => boolean,
): AskedService[] =>
  askedOf(program, [...RUNNING_TIME, ...OTHER_SERVICES]).filter(
    ({ at, hosts }) => called(at) && hosts.every((host) => available.includes(host)),
  );

/**
 * The finished `library`, whose functions call those at `called`, behind its {@link HOST_SLOTS}, and how many of these it
 * asks. Its instructions are used up.
 */
export function withHostSlots<M extends Module>(
  library: M,
  called: ReadonlySet<number>,
  randomOnly = false,
): { readonly module: M; readonly slots: number } {
  const module = openModule(library);
  const available = slotHosts(randomOnly);
  const asked = askedOfLibraryHosts(library, available, (position) => called.has(position));
  serve(module, asked, available);
  fillSlots(module, 0);
  const slots = Math.max(0, ...asked.flatMap(({ hosts }) => hosts.map((host) => available.indexOf(host) + 1)));
  return { module, slots };
}

/** Gives the open `module`, which imports all of these hosts, the first `count` alone. */
function keepHosts(module: Module, available: readonly Host[], count: number, startsClock: boolean): void {
  fillSlots(module, count);
  const now = available.indexOf(MONOTONIC_CLOCK);
  if (now >= 0 && count > now) startBehind(module, startsClock ? readClock(module, now) : []);
}

/**
 * `program`, which is on a library with slots, with its first `count` hosts. Its instructions are used up. `startsClock`:
 * unless another part of the same program does.
 */
export function onHostSlots<M extends Module>(program: M, count: number, startsClock: boolean, randomOnly = false): M {
  const module = openModule(program);
  const available = slotHosts(randomOnly);
  importHosts(module, available);
  keepHosts(module, available, count, startsClock);
  return module;
}

/** (#10172) The same for a program that has the functions of its library in itself. */
export function withLibraryHosts<M extends Module>(program: M, count: number, randomOnly = false): M {
  const module = openModule(program);
  const available = slotHosts(randomOnly);
  serve(
    module,
    askedOfLibraryHosts(program, available, () => true),
    available,
  );
  keepHosts(module, available, count, true);
  return module;
}

/** Reads the time that the agent's begins with. */
const readClock = (module: Module, now: number): Instr[] => [
  { op: "call", funcIdx: now },
  { op: "global.set", index: originOf(module) },
];

/** The module's start reads the clock first. The host hears last of the timers that a start in the compiler left. */
function startBehind(module: Module, first: Instr[]): void {
  const start = module.startFuncIdx;
  const defersStart = module.exports.some(({ name }) => name === START_UP);
  const runJobs = module.exports.find(({ name }) => name === RUN_JOBS)?.desc;
  // A global index can also name an unrelated function of the right signature.
  if (runJobs && runJobs.kind !== "func") throw new Error(`host services: ${RUN_JOBS} must be a function`);
  const call = (funcIdx: FuncHandle | undefined): Instr[] => (funcIdx === undefined ? [] : [{ op: "call", funcIdx }]);
  module.startFuncIdx = defineFunction(
    module,
    "__start_clock",
    { params: [], results: [] },
    bodyOnly(...first, ...call(start), ...(defersStart ? [] : call(runJobs?.index))),
  );
}

/** `program` that traps where it asks its embedder: what depends on the answer cannot run while compiling. */
export function trappingOnServices(program: PackedStorage): PackedStorage {
  const functions = [...program.functions];
  for (const { contract, whileCompiling = [{ op: "unreachable" } as const] } of [...RUNNING_TIME, ...OTHER_SERVICES]) {
    const at = contractPosition(program, contract);
    if (at !== undefined) functions[at] = { ...functions[at]!, locals: [], list: program.code.pack(whileCompiling) };
  }
  return { ...program, functions };
}
