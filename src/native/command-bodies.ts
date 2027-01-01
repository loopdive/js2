// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Remember a command's LLVM functions between object builds. The actual
// initializer, partition boundaries, cross-file references and linkage are always
// computed anew. A cached function has not yet been assigned to a file.
import { createHash } from "node:crypto";
import { deserialize, serialize } from "node:v8";
import { SECTION } from "../emit/opcodes.js";
import { readSections } from "../emit/wasm-sections.js";
import { CodeReader } from "./code-reader.js";
import type { functionToLlvm, ModuleNames } from "./function-to-llvm.js";
import type { LlvmFunction } from "./llvm-definitions.js";
import { snapshotLibrary } from "./llvm-library.js";

export type BodyTranslation = (
  names: ModuleNames,
  lower: typeof functionToLlvm,
) => { functions: LlvmFunction[]; library: ReadonlyMap<string, string> | undefined } | undefined;

interface Body {
  readonly code: Buffer;
  readonly constants: [number, string][];
  readonly globals: [number, string][];
  readonly llvm: LlvmFunction;
}

interface Snapshot {
  readonly shape: string;
  readonly bodies: (Body | undefined)[];
  readonly library: ReadonlyMap<string, string>;
}

const MIN_CODE = 16 * 1024;
const MAX_BYTES = 8 * 1024 * 1024;

// Keep even the custom sections (names, branch hints) and the information
// that propagates between functions: throws and tail-call conventions.
// Only initial values and function bodies are compared individually.
function inputs(names: ModuleNames) {
  const { bytes, globals, types, functionTypes } = names.module;
  if (bytes.length < MIN_CODE || bytes.length > MAX_BYTES) return;
  const hash = createHash("sha256");
  let code: Uint8Array | undefined;
  for (const { id, content } of readSections(bytes, "native bodies")) {
    // A branch hint takes effect only when it precedes the code section.
    if (id === SECTION.code) {
      hash.update("code:");
      code = content;
    } else if (id === SECTION.global) hash.update("globals:");
    else hash.update(`${id}:${content.length}:`).update(content);
  }
  if (!code || code.length < MIN_CODE || code.length > MAX_BYTES / 8) return;
  const shape = hash
    .update(
      JSON.stringify([
        !!names.walks,
        globals.map((g) => [g.type, g.mutable]),
        types.map((_, i) => [names.convention(i), names.signatureMayThrow(i)]),
        functionTypes.map((_, i) => names.mayThrow(i)),
      ]),
    )
    .digest("hex");
  return { shape, code };
}

function previous(bytes: Uint8Array | undefined, shape: string): Snapshot | undefined {
  if (!bytes || bytes.length > MAX_BYTES) return;
  try {
    const saved: Snapshot = deserialize(bytes);
    return saved.shape === shape && typeof saved.library?.get === "function" && Array.isArray(saved.bodies)
      ? saved
      : undefined;
  } catch {
    return;
  }
}

// Resolve immutable global chains with the current module. Mutable globals
// get their names from their first user in function order. Reproduce these
// requests only after checking the body (including locals) and its constants.
function matches(body: Body, code: Uint8Array, names: ModuleNames, index: number) {
  return (
    body.code.equals(code) &&
    body.constants.every(([id, value]) => names.constant(id) === value) &&
    body.globals.every(([id, name]) => names.globals.usedBy(index, id) === name)
  );
}

function translate(names: ModuleNames, lower: typeof functionToLlvm, index: number, bytes: Uint8Array): Body {
  const constants = new Map<number, string>();
  const globals = new Map<number, string>();
  const llvm = lower(
    {
      ...names,
      constant(id) {
        const value = names.constant(id);
        if (value !== undefined) constants.set(id, value);
        return value;
      },
      globals: {
        of: (id) => names.globals.of(id),
        usedBy(user, id) {
          const name = names.globals.usedBy(user, id);
          globals.set(id, name);
          return name;
        },
      },
    },
    index,
    names.module.functions[index - names.module.imports.length]!,
  );
  return { code: Buffer.from(bytes), llvm, constants: [...constants], globals: [...globals] };
}

export function commandBodies(read: () => Uint8Array | undefined, write: (bytes: Uint8Array) => void): BodyTranslation {
  return (names, lower) => {
    const input = inputs(names);
    if (!input) return;
    const { shape, code } = input;
    const saved = previous(read(), shape);
    const reader = new CodeReader(code);
    const bodies: Snapshot["bodies"] = [];
    const functions: LlvmFunction[] = [];
    let hits = 0;
    reader.repeat((i) => {
      const bytes = reader.bytes(reader.u32());
      const index = i + names.module.imports.length;
      let body = saved?.bodies[i];
      const before = names.walks?.tables.length;
      if (body && matches(body, bytes, names, index)) hits++;
      else body = translate(names, lower, index, bytes);
      functions.push(body.llvm);
      // Earlier functions determine walk numbers. Rebuild owners and their tables together.
      bodies.push(before === names.walks?.tables.length ? body : undefined);
    });
    // Keep a useful baseline across small edits instead of rewriting it for every build.
    if (hits * 2 < bodies.length && functions.reduce((n, fn) => n + fn.body.length, 0) <= MAX_BYTES) {
      const bytes = serialize({ shape, bodies, library: snapshotLibrary(saved?.library) });
      if (bytes.length <= MAX_BYTES) write(bytes);
    }
    return { functions, library: saved?.library };
  };
}
