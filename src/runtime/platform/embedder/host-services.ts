// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9195, #9168) What whoever embeds a compiled program answers for it: the clock and the page. A program that asks for
 * one imports it; any other program stays closed.
 */
import { CLOCK_NOW, EMBEDDER_CLOCK } from "../../../shared/contracts/host-time.js";
import { EMBEDDER_PAGE, PAGE_EXCHANGE } from "../../../shared/contracts/page-abi.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import type { Import } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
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

interface Service {
  /** The runtime function that asks. */
  readonly contract: string;
  readonly host: HostFunction & Provenance;
  /** Its body, with the host's function at `funcIdx`. */
  body(funcIdx: number): Instr[];
}

const F64 = { kind: "f64" } as const;

const SERVICES: readonly Service[] = [
  {
    contract: CLOCK_NOW,
    host: { ...EMBEDDER_CLOCK, params: [], results: [F64] },
    // A time value is a whole number, whatever the embedder answers.
    body: (funcIdx) => [{ op: "call", funcIdx }, { op: "f64.floor" }],
  },
  {
    contract: PAGE_EXCHANGE,
    host: { ...EMBEDDER_PAGE, params: [F64], results: [F64] },
    body: (funcIdx) => [
      { op: "local.get", index: 0 },
      { op: "call", funcIdx },
    ],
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
  const imports = importHostFunctions(
    module,
    asked.map(({ host }) => host),
  );
  module.platformCapabilityImportProvenance = new Map(imports.map((entry, index) => [entry, asked[index]!.host]));
  asked.forEach(({ at, body }, index) => replaceBody(module, at, { locals: [], body: body(index) }));
  return module;
}

/** `program` that traps where it asks its embedder: what depends on the answer cannot run while compiling. */
export function trappingOnServices<M extends PhysicalModuleStorage>(program: M): M {
  const module = { ...program, functions: [...program.functions] };
  for (const { contract } of SERVICES)
    replaceBody(module, contractPosition(program, contract), { locals: [], body: [{ op: "unreachable" }] });
  return module;
}
