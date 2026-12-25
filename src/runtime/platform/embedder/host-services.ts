// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9195, #9168) What whoever embeds a compiled program answers for it: the clocks, the page, and (#9257) when to
 * enter it again. A program that asks for
 * one imports it; any other program stays closed.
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
import { EMBEDDER_PAGE, PAGE_EXCHANGE } from "../../../shared/contracts/page-abi.js";
import type { Instr, LocalDef } from "../../../wasm/model/instructions.js";
import type { Import, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { ifEmpty, localGet, localSet } from "../../wasmgc/values/emit-idioms.js";
import { isDropped } from "../../../wasm/physical/started-module.js";
import {
  contractPosition,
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
  /** Its code, with `hosts` at these indices. */
  code(...funcIndices: number[]): Pick<WasmFunction, "locals" | "body">;
}

const F64 = { kind: "f64" } as const;
const NOW: LocalDef = { name: "now", type: F64 };
const [DEADLINE, NOW_LOCAL] = [1, 2];

const CLOCK: Host = { ...EMBEDDER_CLOCK, params: [], results: [F64] };
const MONOTONIC_CLOCK: Host = { ...EMBEDDER_MONOTONIC_CLOCK, params: [], results: [F64] };
const PAGE: Host = { ...EMBEDDER_PAGE, params: [F64], results: [F64] };
const WAKE: Host = { ...EMBEDDER_WAKE, params: [F64], results: [] };

const bodyOnly = (...body: Instr[]) => ({ locals: [], body });

const SERVICES: readonly Service[] = [
  // A time value is a whole number, whatever the embedder answers.
  { contract: CLOCK_NOW, hosts: [CLOCK], code: (now) => bodyOnly({ op: "call", funcIdx: now }, { op: "f64.floor" }) },
  { contract: AGENT_NOW, hosts: [MONOTONIC_CLOCK], code: (now) => bodyOnly({ op: "call", funcIdx: now }) },
  {
    contract: AGENT_WAIT,
    hosts: [MONOTONIC_CLOCK],
    // Nothing else may run before the end of the wait, so the host does not get the control back.
    code: (now) => ({
      locals: [NOW],
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "call", funcIdx: now },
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
    code: (now, wake) => ({
      locals: [NOW],
      body: [
        { op: "call", funcIdx: now },
        localSet(NOW_LOCAL),
        localGet(NOW_LOCAL),
        localGet(DEADLINE),
        { op: "f64.lt" },
        ifEmpty<Instr>([localGet(DEADLINE), localGet(NOW_LOCAL), { op: "f64.sub" }, { op: "call", funcIdx: wake }]),
        localGet(NOW_LOCAL),
      ],
    }),
  },
  {
    contract: PAGE_EXCHANGE,
    hosts: [PAGE],
    code: (exchange) => bodyOnly(localGet(0), { op: "call", funcIdx: exchange }),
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
  for (const { at, hosts: own, code } of asked)
    replaceBody(module, at, code(...own.map((host) => hosts.indexOf(host))));
  return module;
}

/** `program` that traps where it asks its embedder: what depends on the answer cannot run while compiling. */
export function trappingOnServices<M extends PhysicalModuleStorage>(program: M): M {
  const module = { ...program, functions: [...program.functions] };
  for (const { contract } of SERVICES)
    replaceBody(module, contractPosition(program, contract), { locals: [], body: [{ op: "unreachable" }] });
  return module;
}
