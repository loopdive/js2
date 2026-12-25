// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9195, #9168, #9314) What whoever embeds a compiled program answers for it: the clock, the page and the copies of
 * strings. A program that asks for one imports it; any other program stays closed.
 */
import { CLOCK_NOW, EMBEDDER_CLOCK } from "../../../shared/contracts/host-time.js";
import { EMBEDDER_PAGE, PAGE_EXCHANGE } from "../../../shared/contracts/page-abi.js";
import {
  FILL_UNITS,
  JS_STRING_COPIES,
  JS_STRING_MODULE,
  MAILBOX,
  SEND_UNITS,
} from "../../../shared/contracts/text-copy-abi.js";
import { VALUE_BRIDGE_PREFIX } from "../../../shared/contracts/value-bridge-abi.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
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
  /** The host's function, for a runtime function with these parameters. */
  host(params: readonly ValType[]): HostFunction & { readonly provenance?: Provenance };
  /** Its body, with the host's function at `funcIdx`. */
  body(funcIdx: number, module: Module): Instr[];
}

const F64 = { kind: "f64" } as const;
const I32 = { kind: "i32" } as const;
const EXTERNREF = { kind: "externref" } as const;

/** The exported global through which a string goes to and from JavaScript, added for the first service that asks. */
function ensureMailbox({ globals, exports }: Module): number {
  const name = VALUE_BRIDGE_PREFIX + MAILBOX;
  const known = globals.findIndex((global) => global.name === name);
  if (known >= 0) return known;
  const index = globals.push({ name, type: EXTERNREF, mutable: true, init: [{ op: "ref.null.extern" }] }) - 1;
  exports.push({ name, desc: { kind: "global", index } });
  return index;
}

const SERVICES: readonly Service[] = [
  {
    contract: CLOCK_NOW,
    host: () => ({ ...EMBEDDER_CLOCK, params: [], results: [F64], provenance: EMBEDDER_CLOCK }),
    // A time value is a whole number, whatever the embedder answers.
    body: (funcIdx) => [{ op: "call", funcIdx }, { op: "f64.floor" }],
  },
  {
    contract: PAGE_EXCHANGE,
    host: () => ({ ...EMBEDDER_PAGE, params: [F64], results: [F64], provenance: EMBEDDER_PAGE }),
    body: (funcIdx) => [
      { op: "local.get", index: 0 },
      { op: "call", funcIdx },
    ],
  },
  {
    contract: FILL_UNITS,
    host: ([units]) => ({
      module: JS_STRING_MODULE,
      name: JS_STRING_COPIES.fill,
      params: [EXTERNREF, units!, I32],
      results: [I32],
    }),
    // The mailbox keeps no string alive.
    body: (funcIdx, module) => {
      const mailbox = ensureMailbox(module);
      return [
        { op: "global.get", index: mailbox },
        { op: "local.get", index: 0 },
        { op: "i32.const", value: 0 },
        { op: "call", funcIdx },
        { op: "drop" },
        { op: "ref.null.extern" },
        { op: "global.set", index: mailbox },
      ];
    },
  },
  {
    contract: SEND_UNITS,
    host: (params) => ({
      module: JS_STRING_MODULE,
      name: JS_STRING_COPIES.send,
      params,
      results: [{ kind: "ref_extern" }],
    }),
    body: (funcIdx, module) => [
      { op: "local.get", index: 0 },
      { op: "local.get", index: 1 },
      { op: "local.get", index: 2 },
      { op: "call", funcIdx },
      { op: "global.set", index: ensureMailbox(module) },
    ],
  },
];

function paramsOf({ functions, types }: Module, at: number): readonly ValType[] {
  const type = types[functions[at]!.typeIdx]!;
  if (type.kind !== "func") throw new Error("host services: a function without a function type");
  return type.params;
}

/** `program` with the services it asks its embedder for; its instructions belong to the new module afterwards. */
export function withHostServices<M extends Module>(program: M): M {
  const asked = SERVICES.flatMap((service) => {
    const at = contractPosition(program, service.contract);
    return at === undefined || isDropped(program.functions[at]!)
      ? []
      : [{ ...service, at, host: service.host(paramsOf(program, at)) }];
  });
  if (asked.length === 0) return program;
  const module = openModule(program);
  const imports = importHostFunctions(
    module,
    asked.map(({ host }) => host),
  );
  module.platformCapabilityImportProvenance = new Map(
    imports.flatMap((entry, index) => {
      const { provenance } = asked[index]!.host;
      return provenance ? [[entry, provenance] as const] : [];
    }),
  );
  asked.forEach(({ at, body }, index) => replaceBody(module, at, { locals: [], body: body(index, module) }));
  return module;
}

/** `program` that traps where it asks its embedder: what depends on the answer cannot run while compiling. */
export function trappingOnServices<M extends PhysicalModuleStorage>(program: M): M {
  const module = { ...program, functions: [...program.functions] };
  for (const { contract } of SERVICES)
    replaceBody(module, contractPosition(program, contract), { locals: [], body: [{ op: "unreachable" }] });
  return module;
}
