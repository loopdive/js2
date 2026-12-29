// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  INTL_HOST,
  INTL_IMPORTS,
  INTL_METHOD,
  createAt,
  invokeAt,
  saveLeft,
  type IntlKind,
} from "../../../shared/contracts/direct-intl.js";
import { VALUE_BRIDGE_PREFIX as B } from "../../../shared/contracts/value-bridge-abi.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import type { PhysicalModuleStorage as Module } from "../../../wasm/physical/module-reservations.js";
import { localGet as get } from "../../wasmgc/values/emit-idioms.js";
import { ensureGlobal, type HostFunction } from "../host-functions.js";
import { stringLength, take, store } from "./js-strings.js";

const ref = { kind: "externref" } as const;
const call = (funcIdx: number): Instr => ({ op: "call", funcIdx });
const zero: Instr = { op: "f64.const", value: 0 };
const variable = (module: Module, name: string) =>
  ensureGlobal(module, B + "intl_" + name, ref, { op: "ref.null.extern" });
const operations = Object.entries(INTL_IMPORTS).map(([name, sig]) => ({
  ...INTL_HOST,
  name,
  provenance: INTL_HOST,
  params: sig.params.map((kind) => ({ kind })),
  results: sig.results.map((kind) => ({ kind })),
}));
/** Each receiver lives in a private externref global. Only UTF-16 data enters
 * the ordinary heap. Operation numbers are constants at the generated sites. */
export function intlService(kinds: readonly IntlKind[]) {
  const names = new Set(kinds.flatMap((k) => ["Intl_" + k, INTL_METHOD[k]]));
  const hosts: HostFunction[] = operations.filter((h) => names.has(h.name));
  if (kinds.some((k) => k !== "Collator")) hosts.push(stringLength);
  return {
    hosts: () => hosts,
    code: (indices: readonly number[], module: Module) => {
      const at = (name: string) => call(indices[hosts.findIndex((h) => h.name === name)]!);
      const body: Instr[] = [];
      const step = (value: number, ...then: Instr[]) =>
        body.push(
          get(0),
          { op: "f64.const", value },
          { op: "f64.eq" },
          { op: "if", blockType: { kind: "empty" }, then: [...then, { op: "return" }] },
        );
      const left = kinds.includes("Collator") ? variable(module, "left") : -1;
      if (left >= 0) step(saveLeft, ...take(module), { op: "global.set", index: left }, zero);
      kinds.forEach((kind, i) => {
        const index = variable(module, String(i));
        step(createAt(i), ...take(module), at("Intl_" + kind), { op: "global.set", index }, zero);
        const receiver: Instr = { op: "global.get", index };
        const invoke = at(INTL_METHOD[kind]);
        if (kind === "Collator")
          step(
            invokeAt(i),
            receiver,
            { op: "global.get", index: left },
            { op: "ref.null.extern" },
            { op: "global.set", index: left },
            ...take(module),
            invoke,
            { op: "f64.convert_i32_s" },
          );
        else
          step(
            invokeAt(i),
            receiver,
            get(1),
            invoke,
            { op: "local.tee", index: 2 },
            store(module),
            get(2),
            at("length"),
            { op: "f64.convert_i32_u" },
          );
      });
      body.push({ op: "unreachable" });
      return { locals: [{ name: "formatted", type: ref }], body };
    },
  };
}
