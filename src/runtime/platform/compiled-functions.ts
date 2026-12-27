// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Puts functions that were compiled beforehand into a program: those that it calls, with what they call and their data. */
import { WasmEncoder } from "../../emit/encoder.js";
import { defineFunction, ensureGlobal, position, signatureAt } from "./host-functions.js";
import type { CompiledFunctions, CompiledNumber } from "../../shared/contracts/compiled-functions.js";
import type { HostStub } from "../../shared/contracts/host-stub.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../wasm/physical/validate-module.js";
import { ByteReader } from "../../link/byte-reader.js";

export interface PlacedFunctions {
  readonly from: CompiledFunctions;
  /** All that the called ones reach. */
  readonly names: ReadonlySet<string>;
  /** Where each segment of the data is that they reach. */
  readonly addresses: ReadonlyMap<number, number>;
}

/** `reserve` answers the address of so many bytes of the program's memory. */
export function placeFunctions(
  from: CompiledFunctions,
  called: Iterable<string>,
  reserve: (size: number, alignment: number) => number,
): PlacedFunctions {
  const names = new Set(called);
  const addresses = new Map<number, number>();
  // The set grows while the loop goes over it.
  for (const name of names)
    for (const [, target] of from.functions[name]!.links) {
      if (typeof target === "string") names.add(target);
      else if (target !== undefined && !addresses.has(target)) {
        const { size, alignment } = from.data[target]!;
        addresses.set(target, reserve(size, alignment));
      }
    }
  return { from, names, addresses };
}

/** What the memory has to hold at the start. */
export const segmentsOf = ({ from, addresses }: PlacedFunctions) =>
  [...addresses].map(([segment, offset]) => ({ offset, bytes: bytesOf(from.data[segment]!.bytes) }));

/**
 * Adds the functions to a module that gets no more imports, those called in the place of their stubs. The answer has
 * the code by the place among the module's functions, for `withCode`. The stack grows down from its size.
 */
export function joinFunctions(
  module: PhysicalModuleStorage,
  { from, names, addresses }: PlacedFunctions,
  stubs: readonly HostStub[],
  stack: { readonly pointer: string; readonly size: number },
): ReadonlyMap<number, Uint8Array> {
  const stubOf = new Map(stubs.map(({ name, host }) => [host, name]));
  const indices = new Map(
    [...names].map((name) => {
      const stub = stubOf.get(name);
      return [name, stub === undefined ? added(module, from, name) : replaced(module, from, name, stub)] as const;
    }),
  );
  const pointer = ensureGlobal(module, stack.pointer, { kind: "i32" }, { op: "i32.const", value: stack.size });
  return new Map(
    [...indices].map(([name, index]) => {
      const { code, links } = from.functions[name]!;
      const bytes = bytesOf(code);
      for (const [at, target, distance] of links)
        writeFive(
          bytes,
          at,
          target === undefined
            ? pointer
            : typeof target === "string"
              ? indices.get(target)!
              : addresses.get(target)! + distance!,
        );
      return [index - module.imports.length, bytes];
    }),
  );
}

/** The binary with other code for some of the functions. */
export function withCode(binary: Uint8Array, codes: ReadonlyMap<number, Uint8Array>): Uint8Array {
  const CODE = 10;
  const from = new ByteReader(binary);
  const to = new WasmEncoder();
  to.bytes(from.bytes(8));
  while (from.remaining > 0) {
    const id = from.byte();
    const content = from.bytes(from.u32());
    to.byte(id);
    sized(to, id === CODE ? codeSection(content, codes) : content);
  }
  return to.finish();
}

function codeSection(content: Uint8Array, codes: ReadonlyMap<number, Uint8Array>): Uint8Array {
  const from = new ByteReader(content);
  const to = new WasmEncoder();
  const count = from.u32();
  to.u32(count);
  for (let place = 0; place < count; place++) {
    const own = from.bytes(from.u32());
    sized(to, codes.get(place) ?? own);
  }
  return to.finish();
}

function sized(to: WasmEncoder, bytes: Uint8Array): void {
  to.u32(bytes.length);
  to.bytes(bytes);
}

const kindOf = ({ kind }: { readonly kind: string }): string => kind;
const typesOf = (kinds: readonly CompiledNumber[]) => kinds.map((kind) => ({ kind }));

function added(module: PhysicalModuleStorage, from: CompiledFunctions, name: string): number {
  const { params, results } = from.functions[name]!;
  const signature = { params: typesOf(params), results: typesOf(results) };
  return physicalFunctionIndex(
    module,
    defineFunction(module, name, signature, { locals: [], body: [{ op: "unreachable" }] }),
  );
}

function replaced(module: PhysicalModuleStorage, from: CompiledFunctions, name: string, stub: string): number {
  const place = position(module.functions, stub)!;
  const own = signatureAt(module, module.functions[place]!.typeIdx);
  const { params, results } = from.functions[name]!;
  const text = (parameters: readonly string[], values: readonly string[]) => `(${parameters}) -> (${values})`;
  const [declared, compiled] = [text(own.params.map(kindOf), own.results.map(kindOf)), text(params, results)];
  if (declared !== compiled) throw new Error(`${stub} is declared as ${declared}, but was compiled as ${compiled}`);
  return module.imports.length + place;
}

const bytesOf = (base64: string): Uint8Array => Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));

/** An unsigned number below 2 ** 31, which reads the same as a signed one. */
function writeFive(bytes: Uint8Array, at: number, value: number): void {
  for (let byte = 0; byte < 5; byte++) bytes[at + byte] = ((value >>> (7 * byte)) & 0x7f) | (byte < 4 ? 0x80 : 0);
}
