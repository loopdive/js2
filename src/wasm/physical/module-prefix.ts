// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8710) A compiled library as the beginning of another module: its resources without their bodies, and the book a
// ledger keeps about them. A program on top of it reserves and fills the same resources as ever. What the library
// holds is compared, and its own module carries it.

import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import type { FuncHandle, Instr, LocalDef, ValType } from "../model/instructions.js";
import type { TypeDef } from "../model/module-records.js";
import { dataDigest, dataText } from "./data-snapshot.js";
import type {
  FunctionReservation,
  PhysicalModuleStorage,
  PhysicalReservation,
  PhysicalResourceKey,
} from "./module-reservations.js";

/**
 * `runtime`: a library holds it, or a program on top cannot have it. `program`: it belongs to the text that names it, or
 * is a leaf only such a text calls (a Math function). The library's is used if it has one, else the program adds its own.
 */
export type ResourceOwner = "runtime" | "program";

/** One resource of a library. `digest` is of its body or initializer, whose indices are those of the module. */
export type PrefixResource = { readonly key: PhysicalResourceKey; readonly digest?: string } & (
  | { readonly kind: "type"; readonly typeIndex: number }
  | { readonly kind: "function"; readonly name: string; readonly typeIdx: number }
  | { readonly kind: "global"; readonly name: string; readonly type: ValType; readonly mutable: boolean }
  | { readonly kind: "tag"; readonly name: string; readonly typeIdx: number }
);

export interface PhysicalModulePrefix {
  readonly types: readonly TypeDef[];
  /** Type indices that a signature lookup may answer. A signature reserved under a key is not one of them. */
  readonly internedSignatures: readonly number[];
  /** In the order of their reservation, which is the order of each population. */
  readonly resources: readonly PrefixResource[];
  readonly declaredFuncRefs: readonly FuncHandle[];
}

/** What a library cannot hold: a module on top of it would have to merge these, and nothing here does. */
const UNSUPPORTED = ["imports", "tables", "elements", "exports", "stringPool", "memories", "dataSegments"] as const;

/** The digest of what a fill stores. Names of locals do not count: some hold a number of the program. */
function contentDigest(content: Instr[] | { locals: readonly LocalDef[]; body: Instr[] }): string {
  return dataDigest(
    Array.isArray(content) ? content : { locals: content.locals.map(({ type }) => type), body: content.body },
  );
}

function prefixResource(token: PhysicalReservation): PrefixResource {
  const { key } = token;
  switch (token.kind) {
    case "type":
      return { key, kind: "type", typeIndex: token.typeIndex };
    case "function": {
      const { name, typeIdx } = token.object;
      return { key, kind: "function", name, typeIdx, digest: contentDigest(token.object) };
    }
    case "global": {
      const { name, type, mutable, init } = token.object;
      return { key, kind: "global", name, type, mutable, digest: contentDigest(init) };
    }
    case "tag":
      return { key, kind: "tag", name: token.object.name, typeIdx: token.object.typeIdx };
    default:
      throw new Error(`a library cannot hold the ${token.kind} ${key}`);
  }
}

export function prefixOf(
  module: PhysicalModuleStorage,
  tokens: Iterable<PhysicalReservation>,
  internedSignatures: Iterable<number>,
): PhysicalModulePrefix {
  const unsupported = UNSUPPORTED.find((population) => module[population].length > 0);
  if (unsupported) throw new Error(`a library cannot hold ${unsupported}`);
  if (module.startFuncIdx !== undefined) throw new Error("a library cannot hold a start function");
  if (module.canonicalRuntimeRecGroup) throw new Error("a library cannot hold a canonical runtime rec-group");
  return {
    types: structuredClone(module.types),
    internedSignatures: [...internedSignatures],
    resources: Array.from(tokens, prefixResource),
    declaredFuncRefs: [...module.declaredFuncRefs],
  };
}

/** The resources a module took over from a library. A program reserves and fills them as if they were new. */
export class HeldResources {
  readonly #byKey = new Map<PhysicalResourceKey, PhysicalReservation>();
  readonly #digests = new Map<PhysicalReservation, string | undefined>();
  readonly #settled = new Set<unknown>();

  add(token: PhysicalReservation, digest: string | undefined): void {
    this.#byKey.set(token.key, token);
    this.#digests.set(token, digest);
  }

  has(token: PhysicalReservation): boolean {
    return this.#digests.has(token);
  }

  functions(): readonly FunctionReservation[] {
    return [...this.#byKey.values()].filter((token) => token.kind === "function");
  }

  typeIndex(key: PhysicalResourceKey): number | undefined {
    const token = this.#byKey.get(key);
    return token?.kind === "type" ? token.typeIndex : undefined;
  }

  claim(
    key: PhysicalResourceKey,
    kind: PhysicalReservation["kind"],
    descriptor: object,
    owner: ResourceOwner,
  ): PhysicalReservation | undefined {
    const token = this.#byKey.get(key);
    if (!token) {
      if (owner === "runtime") this.refuseMissing(key);
      return undefined;
    }
    if (token.kind !== kind || recordText(token) !== dataText(descriptor, "name"))
      throw new Error(`image holds another ${key}`);
    return token;
  }

  refuseMissing(key: PhysicalResourceKey): never {
    throw new Error(`image lacks ${key}`);
  }

  /**
   * The content of a held resource has to be the library's, whose module is the one that carries it. (#9234) Answers
   * whether that settles the fill: the content was checked when the library was made, so to check it again, and to keep a
   * copy to audit, is left to the self-checks.
   */
  settles(token: PhysicalReservation, content: Parameters<typeof contentDigest>[0]): boolean {
    if (!this.has(token)) return false;
    if (contentDigest(content) !== this.#digests.get(token))
      throw new Error(`image holds another body of ${token.key}`);
    if (preparedValidationEnabled()) return false;
    this.#settled.add(token.object);
    return true;
  }

  /** {@link settles} for a content that no program can change, so that nobody has to make it. The self-checks do. */
  settlesUnmade(token: PhysicalReservation): boolean {
    if (!this.has(token) || preparedValidationEnabled()) return false;
    this.#settled.add(token.object);
    return true;
  }

  /** The records whose content {@link settles} or {@link settlesUnmade} settled. */
  settled(): ReadonlySet<unknown> {
    return this.#settled;
  }
}

/** What identifies a held resource besides its key and body. */
function recordText(token: PhysicalReservation): string {
  switch (token.kind) {
    case "function":
      return dataText({ typeIdx: token.object.typeIdx });
    case "global":
      return dataText({ type: token.object.type, mutable: token.object.mutable });
    default:
      return dataText(token.object, "name");
  }
}
