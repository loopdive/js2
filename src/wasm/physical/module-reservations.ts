// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  createOwnedFunctionSnapshotStore,
  copyOwnedFunctionDefinition,
  publishOwnedFunctionDefinition,
  ownedFunctionShell,
} from "./owned-function-data.js";
import {
  capturePhysicalDataSnapshot,
  dataText,
  matchesPhysicalDataSnapshot,
  type PhysicalDataSnapshot,
} from "./data-snapshot.js";
import type { FuncHandle, Instr, LocalDef, ValType } from "../model/instructions.js";
import type { LoweredInstr } from "../model/neutral-instructions.js";
import type {
  TypeDef,
  FieldDef,
  StructTypeDef,
  WasmFunction,
  Import,
  ImportDesc,
  GlobalDef,
  MemoryDef,
  TagDef,
  Table,
  Element,
  WasmExport,
} from "../model/module-records.js";
import { appendDefinedFunc, commitDefinedFuncOrdinal, mintDefinedFunc, STABLE_FUNC_BASE } from "./function-handles.js";
import { assertNeutralInstructions, neutralBody } from "./neutral-program.js";
import { neutralToGc } from "./neutral-to-gc.js";
import { appendPhysicalType, indexPhysicalTypes, runtimeTypeKeys, type PhysicalTypeEntry } from "./type-layout.js";
import {
  assertDeclaredFunctionReferences,
  assertPhysicalFinalParents,
  assertPhysicalInstructions,
  assertPhysicalResources,
  assertPhysicalValue,
  assertStartSignature,
  claimExportName,
  physicalFunctionType,
  physicalType,
} from "./validate-module.js";
import { funcTypeKey, internFunctionType, sameValTypes } from "./function-types.js";
import {
  HeldResources,
  type PhysicalModulePrefix,
  type PrefixResource,
  prefixOf,
  type ResourceOwner,
} from "./module-prefix.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";

/** The physical fields of the SAME module ultimately passed to the emitter. */
export interface PhysicalModuleStorage<I = Instr> {
  types: TypeDef[];
  /** Retained encoded group; the range addresses the flat physical type table. */
  canonicalRuntimeRecGroup?: { start: number; end: number; abiVersion: number };
  imports: Import[];
  functions: WasmFunction<I>[];
  globals: GlobalDef<I>[];
  tags: TagDef[];
  tables: Table[];
  elements: Element<I>[];
  exports: WasmExport[];
  stringPool: string[];
  memories: MemoryDef[];
  /** (#9566) The module that a thread helping this one runs (`shared/contracts/loop-helpers-abi.ts`). */
  loopHelpers?: Partial<PhysicalModuleStorage>;
  dataSegments: { offset: number; bytes: Uint8Array; passive?: boolean; memory?: number }[];
  declaredFuncRefs: FuncHandle[];
  funcOrdinalToPosition: number[];
  startFuncIdx?: FuncHandle;
}

/** Keys are supplied by the backend's existing identity/role plan, never minted here. */
export type PhysicalResourceKey = string;
export interface PhysicalFunctionSignature {
  readonly params: readonly ValType[];
  readonly results: readonly ValType[];
}
export interface PhysicalFunctionDefinition {
  readonly locals: LocalDef[];
  readonly body: LoweredInstr[];
  readonly ofProgram?: true;
  readonly runsLoopPasses?: true;
}
export type PhysicalModuleState = "reserving" | "filling" | "sealed" | "failed";

interface Reservation<K extends string, T> {
  readonly kind: K;
  readonly key: PhysicalResourceKey;
  /** Exact allocator-owned object, not a locator copy. */
  readonly object: T;
}
export interface TypeReservation extends Reservation<"type", TypeDef> {
  /** Type indices do not have a separate stable-handle regime. */
  readonly typeIndex: number;
}
/** Only this explicit marker may name the type being reserved. */
export interface SelfReferentialStructDefinition {
  readonly role?: "js-object";
  readonly name: string;
  readonly fields: readonly (Pick<FieldDef, "name" | "mutable"> & {
    readonly type:
      | { readonly kind: Exclude<ValType, { kind: "ref" | "ref_null" }>["kind"] }
      | Extract<ValType, { kind: "ref" | "ref_null" }>
      | { readonly kind: "ref" | "ref_null"; readonly self: true };
  })[];
}
const selfFieldScalarKinds = new Set([
  "i32",
  "i64",
  "f32",
  "f64",
  "v128",
  "i8",
  "i16",
  "funcref",
  "externref",
  "ref_extern",
  "eqref",
  "anyref",
]);
export interface FunctionReservation extends Reservation<"function", WasmFunction> {
  /** For emitted instructions; NOT a physical index for ProgramAbiMap. */
  readonly handle: FuncHandle;
}
export interface FunctionImportReservation extends Reservation<"function-import", Import> {
  readonly handle: FuncHandle;
}
export type GlobalReservation = Reservation<"global", GlobalDef>;
export type GlobalImportReservation = Reservation<"global-import", Import>;
export type TagReservation = Reservation<"tag", TagDef>;
export type TagImportReservation = Reservation<"tag-import", Import>;
export type TableReservation = Reservation<"table", Table>;
export type MemoryReservation = Reservation<"memory", PhysicalModuleStorage["memories"][number]>;
export type DataReservation = Reservation<"data", PhysicalModuleStorage["dataSegments"][number]>;
export type StringReservation = Reservation<"string", string>;
export type CallableReservation = FunctionReservation | FunctionImportReservation;
export type ExportableReservation =
  | CallableReservation
  | GlobalReservation
  | GlobalImportReservation
  | TagReservation
  | TagImportReservation
  | TableReservation
  | MemoryReservation;
export type PhysicalReservation = ExportableReservation | TypeReservation | DataReservation | StringReservation;
export type TagLinkage =
  | { readonly kind: "defined"; readonly name: string }
  | { readonly kind: "import"; readonly module: string; readonly name: string };

export interface PhysicalModuleCensus {
  readonly types: number;
  readonly imports: number;
  readonly functions: number;
  readonly globals: number;
  readonly tags: number;
  readonly tables: number;
  readonly elements: number;
  readonly exports: number;
  readonly memories: number;
  readonly dataSegments: number;
  readonly strings: number;
  readonly declaredFuncRefs: number;
  readonly completedFunctions: number;
  readonly completedGlobals: number;
}

/** Shared append primitive; host allowlisting, counters and diagnostics stay in codegen. */
export function appendPhysicalImport(
  storage: Pick<PhysicalModuleStorage, "imports">,
  module: string,
  name: string,
  desc: ImportDesc,
): Import {
  const record: Import = { module, name, desc };
  storage.imports.push(record);
  return record;
}

const populationKeys = [
  "types",
  "imports",
  "functions",
  "globals",
  "tags",
  "tables",
  "elements",
  "exports",
  "stringPool",
  "memories",
  "dataSegments",
  "declaredFuncRefs",
  "funcOrdinalToPosition",
] as const;
type PopulationKey = (typeof populationKeys)[number];
type PhysicalData =
  | TypeDef
  | Import
  | WasmFunction
  | Pick<WasmFunction, "name" | "typeIdx" | "exported">
  | GlobalDef
  | Pick<GlobalDef, "name" | "type" | "mutable">
  | TagDef
  | Table
  | Element
  | WasmExport
  | PhysicalModuleStorage["memories"][number]
  | PhysicalModuleStorage["dataSegments"][number]
  | PhysicalModuleStorage["canonicalRuntimeRecGroup"]
  | string
  | Instr[]
  | LocalDef[];

/**
 * Completion ledger around the existing module allocator. Start on empty
 * physical storage; reserve the complete ordered demand set, freeze, fill,
 * publish and seal. It does not authenticate IR or create another ABI owner.
 * Sealing certifies this boundary, not all later mutations of WasmModule.
 */
export class PhysicalModuleReservations {
  readonly #module: PhysicalModuleStorage;
  readonly #keepsNeutral: boolean;
  /**
   * Whether {@link verifyLayout} audits this ledger. (#9174) Without it no snapshot is taken: only that audit
   * compares them, and they are as large as the module.
   */
  readonly #audited = preparedValidationEnabled();
  #state: PhysicalModuleState = "reserving";
  readonly #cache = new Map<string, number>();
  readonly #keys = new Set<PhysicalResourceKey>();
  readonly #tokens = new Set<PhysicalReservation>();
  readonly #objects = new Set<object>();
  readonly #positions = new Map<PhysicalReservation, number>();
  #batchImportOffsets!: Readonly<{ function: number; global: number; tag: number }>;
  readonly #records = new Map<PhysicalReservation, string>();
  // The ledger owns all appends. Its closing checks still index the live storage independently.
  readonly #typeEntries: PhysicalTypeEntry[] = [];
  readonly #forwardParents = new Set<number>();
  #checkedParents = 0;
  #typeAt?: ReturnType<typeof assertPhysicalResources>;
  readonly #typeRecords = new Map<TypeDef, { text: string; members: readonly TypeDef[] }>();
  readonly #arrays: { [K in PopulationKey]: PhysicalModuleStorage[K] };
  readonly #expected: { [K in PopulationKey]: PhysicalModuleStorage[K] };
  readonly #filledFunctions = new Map<
    FunctionReservation,
    { locals: LocalDef[]; body: Instr[]; snapshot: PhysicalDataSnapshot }
  >();
  /** The functions each body named as a value at its fill. A library's own bodies were checked when it was made. */
  readonly #functionValues: (readonly [name: string, targets: ReadonlySet<number>])[] = [];
  readonly #ownedFunctions = createOwnedFunctionSnapshotStore<FunctionReservation, PhysicalDataSnapshot>();
  readonly #filledGlobals = new Map<GlobalReservation, { init: Instr[]; text: string }>();
  readonly #publications = new Map<Element | WasmExport, string>();
  readonly #exportNames = new Set<string>();
  #start: number | undefined;
  #startPresent: boolean;
  #canonicalGroup: PhysicalModuleStorage["canonicalRuntimeRecGroup"];
  #canonicalGroupPresent: boolean;
  #canonicalGroupText: string;
  #canonicalGroupRegistered = false;
  #importsClosed = false;
  #checkingSelfDefinition = false;
  #runtimeTypeKeys: readonly string[] | undefined;
  readonly #held: HeldResources | undefined;
  readonly #startValues = new Map<GlobalReservation, LoweredInstr[]>();
  /** What the library declares, so that a program on top of it need not. */
  readonly #heldFuncRefs: ReadonlySet<FuncHandle>;

  /**
   * `objects` says how the ledger stores object operations: resolved to GC instructions, or as they were written, for
   * a backend that lowers the sealed program itself. Such a ledger refuses GC and memory instructions.
   * `prefix`: the resources of a compiled library, which this module starts with and does not build again.
   */
  constructor(module: PhysicalModuleStorage, objects: "gc" | "neutral" = "gc", prefix?: PhysicalModulePrefix) {
    this.#module = module;
    this.#keepsNeutral = objects === "neutral";
    this.#startPresent = Object.hasOwn(module, "startFuncIdx");
    this.#canonicalGroup = module.canonicalRuntimeRecGroup;
    this.#canonicalGroupPresent = Object.hasOwn(module, "canonicalRuntimeRecGroup");
    this.#canonicalGroupText = this.#snapshot(module.canonicalRuntimeRecGroup);
    this.#arrays = {
      types: module.types,
      imports: module.imports,
      functions: module.functions,
      globals: module.globals,
      tags: module.tags,
      tables: module.tables,
      elements: module.elements,
      exports: module.exports,
      stringPool: module.stringPool,
      memories: module.memories,
      dataSegments: module.dataSegments,
      declaredFuncRefs: module.declaredFuncRefs,
      funcOrdinalToPosition: module.funcOrdinalToPosition,
    };
    this.#expected = {
      types: [],
      imports: [],
      functions: [],
      globals: [],
      tags: [],
      tables: [],
      elements: [],
      exports: [],
      stringPool: [],
      memories: [],
      dataSegments: [],
      declaredFuncRefs: [],
      funcOrdinalToPosition: [],
    };
    if (
      populationKeys.some((key) => module[key].length !== 0) ||
      module.startFuncIdx !== undefined ||
      module.canonicalRuntimeRecGroup !== undefined
    ) {
      this.#fail("transaction requires empty physical storage; existing resources cannot be silently adopted");
    }
    if (prefix) this.#held = this.#adopt(prefix);
    this.#heldFuncRefs = new Set(module.declaredFuncRefs);
  }

  /** The library's records become the first entries of every population, so its positions, handles and indices stay. */
  #adopt(prefix: PhysicalModulePrefix): HeldResources {
    // A claim writes the program's names into the records, and another program starts from the same prefix.
    for (const definition of prefix.types) this.#appendType(structuredClone(definition), false);
    for (const index of prefix.internedSignatures) {
      const { params, results } = this.#check(() => physicalFunctionType(this.#module, index));
      this.#cache.set(funcTypeKey(params, results), index);
    }
    const flat = this.#typeEntries.map(({ definition }) => definition);
    const held = new HeldResources();
    for (const resource of prefix.resources) held.add(this.#adoptResource(resource, flat), resource.digest);
    for (const handle of prefix.declaredFuncRefs) {
      this.#module.declaredFuncRefs.push(handle);
      this.#expected.declaredFuncRefs.push(handle);
    }
    return held;
  }

  #adoptResource(resource: PrefixResource, flat: readonly TypeDef[]): PhysicalReservation {
    const { key } = resource;
    switch (resource.kind) {
      case "type":
        return this.#register(
          { kind: "type", key, object: flat[resource.typeIndex]!, typeIndex: resource.typeIndex },
          resource.typeIndex,
        );
      case "function":
        return this.#appendFunction(key, resource.name, resource.typeIdx);
      case "global":
        return this.#appendGlobal(key, resource.name, resource.type, resource.mutable);
      case "tag":
        return this.#appendTag(key, resource.name, resource.typeIdx);
    }
  }

  /**
   * The library's resource for `key`, once it is known to be the one asked for. Without a library, or for a resource
   * of the program that the library does not have, undefined: the caller appends its own.
   */
  #claim<K extends "type" | "function" | "global" | "tag">(
    kind: K,
    key: PhysicalResourceKey,
    descriptor: object,
    owner: ResourceOwner,
  ): Extract<PhysicalReservation, { kind: K }> | undefined {
    this.#key(key);
    const token = this.#check(() => this.#held?.claim(key, kind, descriptor, owner));
    if (!token) return undefined;
    // Equal but for names. The program's checks compare the ones it gave.
    Object.assign(token.object, descriptor);
    this.#records.set(token, this.#recordText(token));
    if (token.kind === "type") this.#recordType(token.object);
    return token as Extract<PhysicalReservation, { kind: K }>;
  }

  get state(): PhysicalModuleState {
    return this.#state;
  }

  #fail(detail: string): never {
    this.#state = "failed";
    throw new Error(`physical module reservations: ${detail}`);
  }

  /** Run one of the stage-4 module checks; a violation fails the ledger with the check's own text. */
  #check<T>(check: () => T): T {
    try {
      return check();
    } catch (error) {
      return this.#fail(error instanceof Error ? error.message : String(error));
    }
  }

  #snapshot(data: PhysicalData): string {
    if (!this.#audited) return "";
    try {
      return dataText(data);
    } catch (error) {
      return this.#fail(error instanceof Error ? error.message : String(error));
    }
  }

  #captureFunction(data: PhysicalData): PhysicalDataSnapshot {
    if (!this.#audited) return undefined;
    try {
      return capturePhysicalDataSnapshot(data);
    } catch (error) {
      return this.#fail(error instanceof Error ? error.message : String(error));
    }
  }

  #matchesFunction(data: PhysicalData, expected: PhysicalDataSnapshot): boolean {
    try {
      return matchesPhysicalDataSnapshot(data, expected);
    } catch (error) {
      return this.#fail(error instanceof Error ? error.message : String(error));
    }
  }

  #require(phase: "reserving" | "filling"): void {
    if (this.#checkingSelfDefinition) this.#fail("reentrant self-type definition");
    if (this.#state !== phase) this.#fail(`operation requires ${phase}, observed ${this.#state}`);
  }

  #key(key: PhysicalResourceKey): void {
    if (!key || this.#keys.has(key)) this.#fail(`empty or duplicate resource key ${key}`);
    this.#keys.add(key);
  }

  /** A key for what a library cannot hold; a program on top of one has to do without. */
  #unheldKey(key: PhysicalResourceKey): void {
    this.#key(key);
    this.#check(() => this.#held?.refuseMissing(key));
  }

  #register<T extends PhysicalReservation>(token: T, position: number): T {
    if (typeof token.object === "object") {
      if (this.#objects.has(token.object)) this.#fail("same allocator object reserved twice");
      this.#objects.add(token.object);
    }
    Object.freeze(token);
    this.#tokens.add(token);
    this.#positions.set(token, position);
    this.#records.set(token, this.#recordText(token));
    return token;
  }

  #recordText(token: PhysicalReservation): string {
    if (token.kind === "function") {
      const { name, typeIdx, exported } = token.object;
      return this.#snapshot({ name, typeIdx, exported });
    }
    if (token.kind === "global") {
      const { name, type, mutable } = token.object;
      return this.#snapshot({ name, type, mutable });
    }
    return this.#snapshot(token.object);
  }

  #owned(token: PhysicalReservation): void {
    if (!this.#tokens.has(token)) this.#fail("foreign or forged reservation token");
  }

  /**
   * The layout audit: every registered population slot and descriptor is still the one this ledger wrote. It guards
   * against another compiler module rewriting storage, not user input (#7380), and costs O(module), so it runs once
   * at each phase boundary (freeze, seal) and once more in the physical-module validator stage, rather than per
   * query: run per query it was O(queries × module), about 18 s of a realm compile. An alteration that persists to
   * the next of these points is reported there (#7354 Perf4).
   */
  verifyLayout(): void {
    if (!this.#audited) return;
    for (const key of populationKeys) {
      const actual = this.#module[key];
      const expected = this.#expected[key];
      if (actual !== this.#arrays[key] || actual.length !== expected.length) {
        this.#fail(`unregistered, substituted or reordered ${key} population`);
      }
      // Array.some skips holes and can even consult an inherited index. Every
      // expected slot must remain an own property of the actual population.
      for (let index = 0; index < expected.length; index++) {
        if (!Object.hasOwn(actual, index) || !Object.is(actual[index], expected[index])) {
          this.#fail(`missing, substituted or reordered ${key} population slot ${index}`);
        }
      }
    }
    if (
      !Object.is(this.#module.startFuncIdx, this.#start) ||
      Object.hasOwn(this.#module, "startFuncIdx") !== this.#startPresent
    )
      this.#fail("unregistered or altered start publication");
    if (
      this.#module.canonicalRuntimeRecGroup !== this.#canonicalGroup ||
      Object.hasOwn(this.#module, "canonicalRuntimeRecGroup") !== this.#canonicalGroupPresent ||
      this.#snapshot(this.#module.canonicalRuntimeRecGroup) !== this.#canonicalGroupText
    ) {
      this.#fail("unregistered, substituted or altered canonical runtime rec-group");
    }
    for (const token of this.#records.keys()) this.#verifyDescriptor(token);
    for (const [type, { text, members }] of this.#typeRecords) {
      if (this.#snapshot(type) !== text) this.#fail("altered reserved type definition/signature");
      const current = this.#typeMembers(type);
      if (current.length !== members.length || current.some((member, index) => member !== members[index]))
        this.#fail("substituted reserved type member/payload");
    }
    for (const token of this.#filledFunctions.keys()) this.#verifyFill(token);
    for (const token of this.#filledGlobals.keys()) this.#verifyFill(token);
    for (const [record, text] of this.#publications) {
      if (this.#snapshot(record) !== text) this.#fail("altered publication descriptor");
    }
  }

  #verifyDescriptor(token: PhysicalReservation): void {
    if (this.#recordText(token) !== this.#records.get(token))
      this.#fail(`altered ${token.kind} descriptor ${token.key}`);
  }

  #verifyFill(token: FunctionReservation | GlobalReservation): void {
    if (token.kind === "function") {
      const fill = this.#filledFunctions.get(token);
      if (!fill) return;
      if (
        token.object.locals !== fill.locals ||
        token.object.body !== fill.body ||
        !this.#matchesFunction(
          this.#ownedFunctions.get(token) !== undefined ? ownedFunctionShell(token.object) : token.object,
          this.#ownedFunctions.get(token) ?? fill.snapshot,
        )
      )
        this.#fail(`altered completed function ${token.key}`);
    } else {
      const fill = this.#filledGlobals.get(token);
      if (!fill) return;
      if (token.object.init !== fill.init || this.#snapshot(fill.init) !== fill.text)
        this.#fail(`altered completed global ${token.key}`);
    }
  }

  #importCount(kind: ImportDesc["kind"]): number {
    return this.#module.imports.filter((record) => record.desc.kind === kind).length;
  }

  #import(module: string, name: string, desc: ImportDesc): Import {
    if (this.#importsClosed) this.#fail("imports must precede defined functions/globals/tables/memories");
    if (desc.kind === "tag" && this.#module.tags.length > 0) this.#fail("tag imports must precede defined tags");
    const record = appendPhysicalImport(this.#module, module, name, desc);
    this.#expected.imports.push(record);
    return record;
  }

  /** Preserve original interning points and hit naming. After freeze this is cache-only. */
  internFunctionType(params: readonly ValType[], results: readonly ValType[], name?: string): number {
    if (this.#checkingSelfDefinition) this.#fail("reentrant self-type definition");
    if (this.#state !== "reserving" && this.#state !== "filling") this.#fail(`type lookup in ${this.#state}`);
    const key = funcTypeKey([...params], [...results]);
    const cached = this.#cache.get(key);
    if (cached !== undefined) {
      const type = this.#check(() => physicalType(this.#module, cached));
      if (type?.kind !== "func" || !sameValTypes(type.params, params) || !sameValTypes(type.results, results)) {
        this.#fail("cached function signature contradicts exact reference/brand requirements");
      }
      return cached;
    }
    if (this.#state !== "reserving") this.#fail(`function signature was not reserved: ${key}`);
    const index = this.#typeEntries.length;
    // The shared allocator appends to the actual outer record array. Convert
    // only its index coordinate; no cloned type objects or second allocator.
    const recordIndex = internFunctionType(
      this.#module.types,
      this.#cache,
      [...params],
      [...results],
      name ?? `type${index}`,
    );
    const type = this.#module.types[recordIndex]!;
    this.#cache.set(key, index);
    appendPhysicalType(this.#typeEntries, type, recordIndex);
    this.#expected.types.push(type);
    this.#recordType(type);
    return index;
  }

  #recordType(definition: TypeDef): void {
    this.#typeRecords.set(definition, { text: this.#snapshot(definition), members: this.#typeMembers(definition) });
  }

  #appendType(definition: TypeDef, checkParents: boolean): void {
    if (this.#typeRecords.has(definition)) this.#fail("same type object reserved twice");
    this.#check(() => {
      appendPhysicalType(this.#typeEntries, definition, this.#module.types.length);
      if (checkParents) {
        assertPhysicalFinalParents(this.#typeEntries, this.#checkedParents, this.#forwardParents);
        this.#checkedParents = this.#typeEntries.length;
      }
    });
    this.#module.types.push(definition);
    this.#expected.types.push(definition);
    this.#recordType(definition);
  }

  reserveType(key: PhysicalResourceKey, definition: TypeDef, owner: ResourceOwner = "runtime"): TypeReservation {
    this.#require("reserving");
    const held = this.#claim("type", key, definition, owner);
    if (held) return held; // Equal to the library's type, whose parent was checked when the library was made.
    const typeIndex = this.#typeEntries.length;
    this.#appendType(definition, true);
    return this.#register({ kind: "type", key, object: definition, typeIndex }, typeIndex);
  }

  /** Check the whole planned append population without consuming any resource key. */
  assertReservationKeysAvailable(keys: readonly PhysicalResourceKey[]): void {
    this.#require("reserving");
    const seen = new Set<string>();
    for (const key of keys) {
      if (typeof key !== "string" || !key || seen.has(key) || this.#keys.has(key))
        this.#fail("empty or duplicate planned resource key");
      seen.add(key);
    }
  }

  /** Plain final struct only; the ledger, not its caller, chooses the self coordinate. */
  reserveSelfReferentialStructType(
    key: PhysicalResourceKey,
    definition: SelfReferentialStructDefinition,
  ): TypeReservation {
    return this.#reserveSelfReferentialStructType(key, definition, false);
  }

  /** Explicit extensible root; callers still cannot supply a parent or self coordinate. */
  reserveExtensibleSelfReferentialStructType(
    key: PhysicalResourceKey,
    definition: SelfReferentialStructDefinition,
  ): TypeReservation {
    return this.#reserveSelfReferentialStructType(key, definition, true);
  }

  #reserveSelfReferentialStructType(
    key: PhysicalResourceKey,
    definition: SelfReferentialStructDefinition,
    extensible: boolean,
  ): TypeReservation {
    this.#require("reserving");
    if (typeof key !== "string" || !key || this.#keys.has(key)) this.#fail("empty or duplicate self-type key");
    const next = this.#held?.typeIndex(key) ?? this.#typeEntries.length;
    let resolved: StructTypeDef;
    this.#checkingSelfDefinition = true;
    try {
      const input = this.#selfDataRecord(definition, ["name", "fields", "role"]);
      if (Object.hasOwn(input, "role") && input.role !== "js-object") this.#fail("invalid self struct role");
      if (typeof input.name !== "string" || !Array.isArray(input.fields)) this.#fail("invalid self struct");
      const fields = input.fields;
      const fieldCount = Object.getOwnPropertyDescriptor(fields, "length")?.value;
      if (
        typeof fieldCount !== "number" ||
        !Number.isSafeInteger(fieldCount) ||
        fieldCount < 0 ||
        Reflect.ownKeys(fields).length !== fieldCount + 1
      )
        this.#fail("non-dense self fields");
      let selfFields = 0;
      const resolvedFields: FieldDef[] = [];
      for (let index = 0; index < fieldCount; index++) {
        const field = Object.getOwnPropertyDescriptor(fields, index);
        if (!field || !("value" in field)) this.#fail("non-data self field");
        const row = this.#selfDataRecord(field.value, ["name", "type", "mutable"]);
        if (typeof row.name !== "string" || typeof row.mutable !== "boolean") this.#fail("invalid self field");
        const type = this.#selfDataRecord(row.type, ["kind", "self", "typeIdx"]);
        let value: ValType;
        if (Object.hasOwn(type, "self")) {
          if (type.self !== true || (type.kind !== "ref" && type.kind !== "ref_null") || "typeIdx" in type)
            this.#fail("invalid self reference marker");
          selfFields++;
          value = { kind: type.kind, typeIdx: next };
        } else if (type.kind === "ref" || type.kind === "ref_null") {
          if (!Number.isSafeInteger(type.typeIdx) || (type.typeIdx as number) < 0 || (type.typeIdx as number) >= next)
            this.#fail("self field has missing/forward existing reference");
          value = { kind: type.kind, typeIdx: type.typeIdx as number };
          this.#check(() => assertPhysicalValue(this.#module, value));
        } else {
          if (typeof type.kind !== "string" || "typeIdx" in type || !selfFieldScalarKinds.has(type.kind))
            this.#fail("invalid self field scalar");
          value = { kind: type.kind } as ValType;
        }
        resolvedFields.push({ name: row.name, type: value, mutable: row.mutable });
      }
      if (selfFields === 0) this.#fail("missing self reference field");
      resolved = {
        kind: "struct",
        name: input.name,
        ...(input.role === "js-object" && { role: input.role }),
        fields: resolvedFields,
        ...(extensible ? { superTypeIdx: -1, final: false } : {}),
      };
    } finally {
      this.#checkingSelfDefinition = false;
    }
    return this.reserveType(key, resolved);
  }

  #selfDataRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) this.#fail("non-data self descriptor");
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) this.#fail("non-plain self descriptor");
    const result: Record<string, unknown> = {};
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (typeof key !== "string" || !keys.includes(key) || !descriptor || !("value" in descriptor))
        this.#fail("non-data or unknown self descriptor field");
      result[key] = descriptor.value;
    }
    return result;
  }

  /** Authenticate a prerequisite before allocating dependents; exposes no final index. */
  assertTypeReservation(token: TypeReservation): void {
    this.#require("reserving");
    this.#owned(token);
    if (token.kind !== "type") this.#fail("expected type reservation token");
    if (this.#audited) this.#verifyDescriptor(token);
  }

  /** Reserve the emitter-affecting descriptor before freeze, including future members. */
  reserveCanonicalRuntimeRecGroup(
    key: PhysicalResourceKey,
    definition: NonNullable<PhysicalModuleStorage["canonicalRuntimeRecGroup"]>,
  ): void {
    this.#require("reserving");
    this.#unheldKey(key);
    if (this.#canonicalGroupRegistered) this.#fail("canonical runtime rec-group already reserved");
    this.#canonicalGroupRegistered = true;
    this.#module.canonicalRuntimeRecGroup = definition;
    this.#canonicalGroup = definition;
    this.#canonicalGroupPresent = true;
    this.#canonicalGroupText = this.#snapshot(definition);
  }

  reserveFunctionImport(
    key: PhysicalResourceKey,
    moduleName: string,
    field: string,
    signature: PhysicalFunctionSignature,
  ): FunctionImportReservation {
    this.#require("reserving");
    this.#unheldKey(key);
    const typeIdx = this.internFunctionType(signature.params, signature.results);
    const handle = this.#importCount("func");
    const object = this.#import(moduleName, field, { kind: "func", typeIdx });
    return this.#register({ kind: "function-import", key, object, handle }, handle);
  }

  reserveGlobalImport(
    key: PhysicalResourceKey,
    moduleName: string,
    field: string,
    type: ValType,
    mutable: boolean,
  ): GlobalImportReservation {
    this.#require("reserving");
    this.#unheldKey(key);
    const index = this.#importCount("global");
    const object = this.#import(moduleName, field, { kind: "global", type, mutable });
    return this.#register({ kind: "global-import", key, object }, index);
  }

  reserveFunction(
    key: PhysicalResourceKey,
    name: string,
    signature: PhysicalFunctionSignature,
    owner: ResourceOwner = "runtime",
  ): FunctionReservation {
    this.#require("reserving");
    const typeIdx = this.internFunctionType(signature.params, signature.results);
    return this.#claim("function", key, { name, typeIdx }, owner) ?? this.#appendFunction(key, name, typeIdx);
  }

  #appendFunction(key: PhysicalResourceKey, name: string, typeIdx: number): FunctionReservation {
    this.#importsClosed = true;
    const object: WasmFunction = { name, typeIdx, locals: [], body: [], exported: false };
    const handle = mintDefinedFunc(this.#module);
    commitDefinedFuncOrdinal(this.#module, handle);
    const position = this.#module.functions.length;
    appendDefinedFunc(this.#module, object);
    this.#expected.functions.push(object);
    this.#expected.funcOrdinalToPosition.push(position);
    return this.#register({ kind: "function", key, object, handle }, position);
  }

  reserveGlobal(
    key: PhysicalResourceKey,
    name: string,
    type: ValType,
    mutable: boolean,
    owner: ResourceOwner = "runtime",
  ): GlobalReservation {
    this.#require("reserving");
    return this.#claim("global", key, { name, type, mutable }, owner) ?? this.#appendGlobal(key, name, type, mutable);
  }

  #appendGlobal(key: PhysicalResourceKey, name: string, type: ValType, mutable: boolean): GlobalReservation {
    this.#importsClosed = true;
    const object: GlobalDef = { name, type, mutable, init: [] };
    const position = this.#module.globals.length;
    this.#module.globals.push(object);
    this.#expected.globals.push(object);
    return this.#register({ kind: "global", key, object }, position);
  }

  reserveTag(
    key: PhysicalResourceKey,
    signature: PhysicalFunctionSignature,
    linkage: TagLinkage,
  ): TagReservation | TagImportReservation {
    this.#require("reserving");
    if (signature.results.length !== 0) this.#fail("exception tag signature must have no results");
    const typeIdx = this.internFunctionType(signature.params, signature.results);
    if (linkage.kind === "import") {
      this.#unheldKey(key);
      const index = this.#importCount("tag");
      const object = this.#import(linkage.module, linkage.name, { kind: "tag", typeIdx });
      return this.#register({ kind: "tag-import", key, object }, index);
    }
    const { name } = linkage;
    return this.#claim("tag", key, { name, typeIdx }, "runtime") ?? this.#appendTag(key, name, typeIdx);
  }

  #appendTag(key: PhysicalResourceKey, name: string, typeIdx: number): TagReservation {
    const object: TagDef = { name, typeIdx };
    const position = this.#module.tags.length;
    this.#module.tags.push(object);
    this.#expected.tags.push(object);
    return this.#register({ kind: "tag", key, object }, position);
  }

  reserveTable(key: PhysicalResourceKey, definition: Table): TableReservation {
    this.#require("reserving");
    this.#unheldKey(key);
    this.#importsClosed = true;
    const position = this.#module.tables.length;
    this.#module.tables.push(definition);
    this.#expected.tables.push(definition);
    return this.#register({ kind: "table", key, object: definition }, position);
  }

  reserveMemory(key: PhysicalResourceKey, definition: PhysicalModuleStorage["memories"][number]): MemoryReservation {
    this.#require("reserving");
    this.#unheldKey(key);
    this.#importsClosed = true;
    const position = this.#module.memories.length;
    this.#module.memories.push(definition);
    this.#expected.memories.push(definition);
    return this.#register({ kind: "memory", key, object: definition }, position);
  }

  reserveDataSegment(
    key: PhysicalResourceKey,
    definition: PhysicalModuleStorage["dataSegments"][number],
  ): DataReservation {
    this.#require("reserving");
    this.#unheldKey(key);
    const position = this.#module.dataSegments.length;
    this.#module.dataSegments.push(definition);
    this.#expected.dataSegments.push(definition);
    return this.#register({ kind: "data", key, object: definition }, position);
  }

  reserveString(key: PhysicalResourceKey, value: string): StringReservation {
    this.#require("reserving");
    this.#unheldKey(key);
    const position = this.#module.stringPool.length;
    this.#module.stringPool.push(value);
    this.#expected.stringPool.push(value);
    return this.#register({ kind: "string", key, object: value }, position);
  }

  freezeReservations(): void {
    // Indices are handed out from here on: the populations they count must be the registered ones.
    this.#closePhase("reserving");
    const offsets = { function: 0, global: 0, tag: 0 };
    for (const token of this.#tokens) {
      if (token.kind === "function-import") offsets.function++;
      else if (token.kind === "global-import") offsets.global++;
      else if (token.kind === "tag-import") offsets.tag++;
    }
    this.#batchImportOffsets = offsets;
    this.#state = "filling";
  }

  /** The checks that end a phase: the layout audit, then the stage-4 resource check. */
  #closePhase(phase: "reserving" | "filling"): void {
    this.#require(phase);
    this.verifyLayout();
    this.#typeAt = this.#check(() => assertPhysicalResources(this.#module));
    // The audit reads live descriptors: a failure an accessor caused and swallowed must not be overwritten.
    if (this.#state !== phase) this.#fail(`phase ${phase} failed during its closing checks`);
  }

  #requirePhysicalIndexToken(token: PhysicalReservation): void {
    if (this.#state !== "filling" && this.#state !== "sealed") this.#fail(`physical index requested in ${this.#state}`);
    this.#owned(token);
  }

  /** Authenticate a single index token without computing its physical position. */
  assertPhysicalIndexToken(token: PhysicalReservation): void {
    this.#requirePhysicalIndexToken(token);
  }

  /** Final raw index at this frozen layout; never hand .handle to ProgramAbiMap. */
  physicalIndex(token: PhysicalReservation): number {
    this.#requirePhysicalIndexToken(token);
    const position = this.#positions.get(token)!;
    switch (token.kind) {
      case "function":
        return this.#importCount("func") + this.#module.funcOrdinalToPosition[token.handle - STABLE_FUNC_BASE]!;
      case "global":
        return this.#importCount("global") + position;
      case "tag":
        return this.#importCount("tag") + position;
      case "table":
        return this.#importCount("table") + position;
      case "memory":
        return this.#importCount("memory") + position;
      default:
        return position;
    }
  }

  /**
   * The token's `runtimeTypeKeys` key at this frozen layout. Types are reserved only before it freezes, and later
   * types cannot join an earlier group, so the keys are computed once.
   */
  runtimeTypeKey(token: TypeReservation): string {
    const index = this.physicalIndex(token);
    const group = this.#module.canonicalRuntimeRecGroup;
    this.#runtimeTypeKeys ??= runtimeTypeKeys(
      indexPhysicalTypes(this.#module.types),
      group ? [[group.start, group.end]] : [],
    );
    return this.#runtimeTypeKeys[index]!;
  }

  /** Indices for a dense own-data list; never invoke its getters or iterator. */
  physicalIndices(tokens: readonly PhysicalReservation[]): readonly number[] {
    if (this.#state !== "filling" && this.#state !== "sealed") this.#fail(`physical index requested in ${this.#state}`);
    if (!Array.isArray(tokens)) this.#fail("physical indices require a dense own-data array");
    const length = Object.getOwnPropertyDescriptor(tokens, "length");
    if (!length || !("value" in length) || !Number.isSafeInteger(length.value) || length.value < 0)
      this.#fail("physical indices require an own-data length");
    const captured: PhysicalReservation[] = [];
    for (let index = 0; index < length.value; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(tokens, index);
      if (!descriptor || !("value" in descriptor)) this.#fail("physical indices require dense own-data entries");
      captured.push(descriptor.value);
    }
    // A Proxy descriptor trap can run during capture. Recheck the phase after it,
    // then use private frozen layout offsets and positions without reading public arrays.
    if (this.#state !== "filling" && this.#state !== "sealed") this.#fail(`physical index requested in ${this.#state}`);
    const indices: number[] = [];
    for (const token of captured) {
      this.#owned(token);
      const offset =
        token.kind === "function" || token.kind === "global" || token.kind === "tag"
          ? this.#batchImportOffsets[token.kind]
          : 0;
      // The allocator admits no table/memory imports. Their positions, like
      // imported resources and flat type coordinates, are already final.
      indices.push(this.#positions.get(token)! + offset);
    }
    return Object.freeze(indices);
  }

  #isCompleted(token: FunctionReservation | GlobalReservation): boolean {
    return this.#isFilled(token) || this.#held?.has(token) === true;
  }

  #isFilled(token: FunctionReservation | GlobalReservation): boolean {
    const filled = token.kind === "function" ? this.#filledFunctions.has(token) : this.#filledGlobals.has(token);
    return filled || this.#held?.settled().has(token.object) === true;
  }

  #filledCount(kind: "function" | "global"): number {
    let count = 0;
    for (const token of this.#tokens) if (token.kind === kind && this.#isFilled(token)) count++;
    return count;
  }

  /** Every function of the library this module started with, whether or not the program reserved it as well. */
  libraryFunctions(): readonly FunctionReservation[] {
    return this.#held?.functions() ?? [];
  }

  /** The finished module as the beginning of others. */
  prefix(): PhysicalModulePrefix {
    if (this.#state !== "sealed") this.#fail(`prefix requested in ${this.#state}`);
    if (this.#held) this.#fail("a library cannot be on top of a library");
    return this.#check(() => prefixOf(this.#module, this.#tokens, this.#cache.values()));
  }

  /** Authenticate producer completion without sealing unrelated reservations. */
  assertCompletedReservation(token: FunctionReservation | GlobalReservation): void {
    if (this.#state !== "filling" && this.#state !== "sealed") this.#fail(`completion requested in ${this.#state}`);
    this.#owned(token);
    if (token.kind !== "function" && token.kind !== "global")
      this.#fail("completion requires a defined function or global");
    if (!this.#isCompleted(token)) this.#fail(`missing ${token.kind} fill ${token.key}`);
    if (this.#audited) {
      this.#verifyDescriptor(token);
      this.#verifyFill(token);
    }
  }

  /** Shared fill preconditions; owned fills recheck them after copy callbacks. */
  #requireFunctionFill(token: FunctionReservation): void {
    this.#require("filling");
    this.#owned(token);
    if (token.kind !== "function") this.#fail("function fill requires a defined-function token");
    if (this.#isFilled(token)) this.#fail(`duplicate function fill ${token.key}`);
  }

  #validateFunctionDefinition(name: string, definition: { locals: LocalDef[]; body: Instr[] }): void {
    this.#check(() => {
      for (const local of definition.locals) assertPhysicalValue(this.#module, local.type);
      const targets = new Set<number>();
      this.#assertBody(name, definition.body, targets);
      if (targets.size) this.#functionValues.push([name, targets]);
    });
  }

  #assertBody(name: string, body: Instr[], functionValues?: Set<number>): void {
    assertPhysicalInstructions(this.#module, body, functionValues, this.#typeAt);
    if (this.#keepsNeutral) assertNeutralInstructions(name, neutralBody(body));
  }

  /** `written` as this module keeps it. A GC body without neutral operations stays the caller's own array. */
  storedBody(written: LoweredInstr[]): Instr[] {
    return this.#keepsNeutral ? (written as Instr[]) : neutralToGc(written);
  }

  /** Whether the library's content settles the fill. The definition stays readable for whoever asks what was filled. */
  #settledByLibrary(token: FunctionReservation, { locals, body }: PhysicalFunctionDefinition): boolean {
    if (!this.#held?.has(token)) return false;
    const definition = { locals, body: this.storedBody(body) };
    if (!this.#held.settles(token, definition)) return false;
    Object.assign(token.object, definition);
    return true;
  }

  /**
   * Whether the library this module started with carries `token`, whose definition follows from the compiler and from
   * other resources of the library alone. It is filled then, and has no body here.
   */
  fillsFromLibrary(token: FunctionReservation): boolean {
    this.#requireFunctionFill(token);
    return this.#held?.settlesUnmade(token) ?? false;
  }

  fillFunction(token: FunctionReservation, definition: PhysicalFunctionDefinition): void {
    this.#requireFunctionFill(token);
    if (this.#check(() => this.#settledByLibrary(token, definition))) return;
    const { locals, body } = this.#check(() => ({ locals: definition.locals, body: this.storedBody(definition.body) }));
    this.#validateFunctionDefinition(token.object.name, { locals, body });
    token.object.locals = locals;
    token.object.body = body;
    if (definition.ofProgram) token.object.ofProgram = true;
    if (definition.runsLoopPasses) token.object.runsLoopPasses = true;
    this.#filledFunctions.set(token, { locals, body, snapshot: this.#captureFunction(token.object) });
  }

  /**
   * Copies dense arrays and plain own-data records, detaching caller aliases.
   * Published locals/body are locked; copied records and private-prototype arrays
   * are frozen. Callers keep ownership and mutability of their original inputs.
   * Byte views are copied but remain mutable, so those definitions retain full
   * recursive live audits. Immutable payloads retain shell and module audits.
   * Copy callbacks cannot carry authority across phases: recheck before and
   * after publication. Legacy fillFunction retains live caller-data semantics.
   */
  fillOwnedFunction(token: FunctionReservation, definition: PhysicalFunctionDefinition): void {
    this.#requireFunctionFill(token);
    if (this.#check(() => this.#settledByLibrary(token, definition))) return;
    try {
      const data = copyOwnedFunctionDefinition(definition, (body) => this.storedBody(body));
      // Capture may invoke proxy traps: do not carry reservation authority across it.
      this.#requireFunctionFill(token);
      this.#validateFunctionDefinition(token.object.name, data);
      this.#requireFunctionFill(token);
      publishOwnedFunctionDefinition(token.object, data.locals, data.body);
      const shell = data.immutable ? this.#captureFunction(ownedFunctionShell(token.object)) : undefined;
      // A deeply immutable payload is already locked and audited by identity.
      const snapshot = shell ?? this.#captureFunction(token.object);
      if (this.#state !== "filling") this.#fail("owned publication changed ledger phase");
      if (this.#filledFunctions.has(token)) this.#fail("reentrant owned publication");
      this.#filledFunctions.set(token, { locals: data.locals, body: data.body, snapshot });
      if (shell !== undefined) this.#ownedFunctions.set(token, shell);
    } catch (error) {
      if (this.#state === "failed") throw error; // Already prefixed by #fail.
      this.#fail(error instanceof Error ? error.message : String(error));
    }
  }

  fillGlobal(token: GlobalReservation, written: LoweredInstr[]): void {
    this.#require("filling");
    this.#owned(token);
    if (token.kind !== "global") this.#fail("global fill requires a defined-global token");
    if (this.#isFilled(token)) this.#fail(`duplicate global fill ${token.key}`);
    if (written.length === 0) this.#fail(`global initializer is empty ${token.key}`);
    const initializer = this.#check(() => this.storedBody(written));
    const settled = this.#check(() => this.#held?.settles(token, initializer));
    if (!settled) this.#check(() => this.#assertBody(token.object.name, initializer));
    token.object.init = initializer;
    if (settled) return;
    this.#filledGlobals.set(token, { init: initializer, text: this.#snapshot(initializer) });
  }

  /**
   * (#8718) Fill a mutable global whose first value belongs to the program. In a library's global the value is one the
   * program's start stores ({@link startValues}), before anything of the library runs.
   */
  fillProgramGlobal(token: GlobalReservation, written: LoweredInstr[]): void {
    if (!this.#held?.has(token)) {
      this.fillGlobal(token, written);
      return;
    }
    this.#require("filling");
    if (!token.object.mutable) this.#fail(`a program cannot store the constant ${token.key}`);
    if (this.#startValues.has(token)) this.#fail(`duplicate global fill ${token.key}`);
    this.#startValues.set(token, written);
  }

  startValues(): readonly { readonly token: GlobalReservation; readonly value: readonly LoweredInstr[] }[] {
    return Array.from(this.#startValues, ([token, value]) => ({ token, value }));
  }

  defineElement(
    key: PhysicalResourceKey,
    table: TableReservation,
    offset: Instr[],
    functions: readonly CallableReservation[],
  ): Element {
    this.#require("filling");
    this.#key(key);
    this.#owned(table);
    if (table.kind !== "table" || table.object.elementType !== "funcref")
      this.#fail("function element requires a funcref table");
    if (offset.length === 0) this.#fail("element offset is empty");
    this.#check(() => assertPhysicalInstructions(this.#module, offset, undefined, this.#typeAt));
    for (const fn of functions) this.#callable(fn);
    const element: Element = {
      tableIdx: this.physicalIndex(table),
      offset,
      funcIndices: functions.map((fn) => this.physicalIndex(fn)),
    };
    this.#module.elements.push(element);
    this.#expected.elements.push(element);
    this.#publications.set(element, this.#snapshot(element));
    return element;
  }

  defineExport(key: PhysicalResourceKey, externalName: string, target: ExportableReservation): WasmExport {
    this.#require("filling");
    this.#key(key);
    this.#owned(target);
    this.#check(() => claimExportName(this.#exportNames, externalName));
    let kind: WasmExport["desc"]["kind"];
    switch (target.kind) {
      case "function":
      case "function-import":
        kind = "func";
        break;
      case "global":
      case "global-import":
        kind = "global";
        break;
      case "tag":
      case "tag-import":
        kind = "tag";
        break;
      case "table":
        kind = "table";
        break;
      case "memory":
        kind = "memory";
        break;
      default:
        return this.#fail("resource kind cannot be exported");
    }
    const exported: WasmExport = { name: externalName, desc: { kind, index: this.physicalIndex(target) } };
    this.#module.exports.push(exported);
    this.#expected.exports.push(exported);
    this.#publications.set(exported, this.#snapshot(exported));
    return exported;
  }

  #callable(token: CallableReservation): void {
    this.#owned(token);
    if (token.kind !== "function" && token.kind !== "function-import")
      this.#fail("target is not a callable reservation");
  }

  defineStart(target: CallableReservation): number {
    this.#require("filling");
    this.#callable(target);
    if (this.#start !== undefined) this.#fail("start function already published");
    const typeIdx =
      target.kind === "function"
        ? target.object.typeIdx
        : target.object.desc.kind === "func"
          ? target.object.desc.typeIdx
          : this.#fail("start import is not a function");
    this.#check(() => assertStartSignature(this.#module, typeIdx));
    const index = this.physicalIndex(target);
    this.#module.startFuncIdx = index;
    this.#start = index;
    this.#startPresent = true;
    return index;
  }

  declareFunctionReference(target: CallableReservation): void {
    this.#require("filling");
    this.#callable(target);
    if (this.#heldFuncRefs.has(target.handle)) return;
    if (this.#module.declaredFuncRefs.includes(target.handle)) this.#fail("duplicate declarative function reference");
    this.#module.declaredFuncRefs.push(target.handle);
    this.#expected.declaredFuncRefs.push(target.handle);
  }

  /** Only completed, unchanged actual resources contribute to this census. */
  seal(): PhysicalModuleCensus {
    this.#closePhase("filling");
    for (const token of this.#tokens) {
      if ((token.kind === "function" || token.kind === "global") && !this.#isCompleted(token))
        this.#fail(`missing ${token.kind} fill ${token.key}`);
    }
    this.#check(() => assertDeclaredFunctionReferences(this.#module, this.#functionValues));
    this.#state = "sealed";
    const m = this.#module;
    return Object.freeze({
      types: this.#typeEntries.length,
      imports: m.imports.length,
      functions: m.functions.length,
      globals: m.globals.length,
      tags: m.tags.length,
      tables: m.tables.length,
      elements: m.elements.length,
      exports: m.exports.length,
      memories: m.memories.length,
      dataSegments: m.dataSegments.length,
      strings: m.stringPool.length,
      declaredFuncRefs: m.declaredFuncRefs.length,
      completedFunctions: this.#filledCount("function"),
      completedGlobals: this.#filledCount("global"),
    });
  }

  /** Retain exact nested type objects alongside the existing content snapshot. */
  #typeMembers(type: TypeDef): TypeDef[] {
    if (type.kind === "rec") return type.types.flatMap((member) => [member, ...this.#typeMembers(member)]);
    return type.kind === "sub" ? [type.type] : [];
  }
}
