// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  forEachNestedBuffer,
  type IrInstr,
  type IrInstrStringConst,
  type IrBlockId,
  type AllocSiteId,
} from "../core/nodes.js";
import { INSTRUCTION_KINDS, kindNumber } from "../core/instruction-fields.js";
import type { IrAsyncStateId } from "../core/async-plan.js";
import { GrowingWords } from "../packed/growing-words.js";
import { FrozenList, type ListOf, NumberColumn } from "./frozen-list.js";
import type { PreparedIrFunction } from "../runtime/contracts/prepared.js";
import type { AllocRegistrySnapshot, AllocRegistryMetadataSnapshot } from "../analysis/contracts/allocations.js";
import { ALLOC_NAMESPACES } from "../analysis/alloc-registry.js";
import { preparedAllocationSites, type PreparedAllocationSites } from "./prepared-allocations.js";
import { irValueTypes } from "../analysis/value-types.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { PreparedIrProgram, PreparedIrProgramRuntimeProjection } from "./prepared-contracts.js";
import { PreparedIrProgramInvariantError } from "./errors.js";
import { assertVerifiedRegExpLiteralTable } from "./regexp-literal-support.js";
import { isIssuedTypedIrProgram, settledChecks } from "./settled-verdict.js";

export type NativeStringValuePresence<T> = { readonly present: false } | { readonly present: true; readonly value: T };

export type NativeStringValueView = "program" | "projection";

export type NativeStringValueBufferRoot =
  | {
      readonly kind: "block";
      readonly index: number;
      readonly id: IrBlockId;
    }
  | {
      readonly kind: "async-plan" | "async-runtime";
      readonly index: number;
      readonly id: IrAsyncStateId;
    };

/**
 * The way from a root buffer to a nested one, its last step first. (#9290) The buffers below a step share it: a list
 * per buffer grows with the depth of each, and a long `else if` chain nests as deep as it is long.
 */
export interface NativeStringValueBufferPath {
  readonly within: NativeStringValueBufferPath | undefined;
  readonly instructionIndex: number;
  /** In canonical child-buffer order. */
  readonly childBufferIndex: number;
}

export interface NativeStringValueBuffer {
  readonly ownerUnitId: IrUnitId;
  readonly view: NativeStringValueView;
  readonly root: NativeStringValueBufferRoot;
  /** Undefined for the root buffer itself. */
  readonly path: NativeStringValueBufferPath | undefined;
  readonly instructions: readonly IrInstr[];
}

export interface NativeStringValueOccurrence {
  /** The number that demands name this occurrence by. */
  readonly occurrence: number;
  /** Index into NativeStringValueDemands.buffers. */
  readonly bufferIndex: number;
  readonly instructionIndex: number;
  readonly instruction: IrInstr;
}

/**
 * Every instruction of both views in the order of the walk, a column of numbers per coordinate. (#9506) A program has
 * millions of them, so no object is kept per instruction: `occurrenceAt` builds the row and takes the instruction from
 * its buffer.
 */
export interface NativeStringValueOccurrences {
  readonly bufferIndices: ListOf<number>;
  readonly instructionIndices: ListOf<number>;
  /** (#9921) The number of the instruction's kind (`kindNumber`). */
  readonly kinds: ListOf<number>;
}

type BufferPlace = Pick<NativeStringValueBuffer, "ownerUnitId" | "view" | "root">;
interface BufferColumns {
  /** Where the buffers of a root stand. */
  readonly places: readonly BufferPlace[];
  readonly placeIndices: ListOf<number>;
  /** The occurrence of the instruction that holds a buffer, and one more. 0 for a root buffer. */
  readonly holders: ListOf<number>;
  readonly childBufferIndices: ListOf<number>;
  readonly instructions: readonly (readonly IrInstr[])[];
  readonly occurrences: NativeStringValueOccurrences;
}

/** Of twice as many paths the last asked for are kept: the buffers that lie in one another are asked about together. */
const KEPT_PATHS = 2048;

/** (#10839) A large program has millions of buffers too. Their rows and paths are made for who asks. */
class CensusBuffers extends FrozenList<NativeStringValueBuffer> {
  readonly #columns: BufferColumns;
  #paths = new Map<number, NativeStringValueBufferPath>();
  #olderPaths = this.#paths;
  /** Neighbouring instructions ask for the same one. */
  #last: { readonly index: number; readonly row: NativeStringValueBuffer } | undefined;

  constructor(columns: BufferColumns) {
    super(columns.instructions.length, [columns]);
    this.#columns = columns;
    Object.freeze(this);
  }

  at(index: number): NativeStringValueBuffer | undefined {
    if (this.#last?.index === index) return this.#last.row;
    const { places, placeIndices, instructions } = this.#columns;
    const place = places[placeIndices.at(index)!];
    if (!place) return undefined;
    const row = new CensusBuffer(place, instructions[index]!, () => this.#pathOf(index));
    this.#last = { index, row };
    return row;
  }

  #pathOf(index: number): NativeStringValueBufferPath | undefined {
    const { holders, childBufferIndices, occurrences } = this.#columns;
    const missing: number[] = [];
    let path: NativeStringValueBufferPath | undefined;
    for (let at = index; holders.at(at); at = occurrences.bufferIndices.at(holders.at(at)! - 1)!) {
      path = this.#paths.get(at) ?? this.#olderPaths.get(at);
      if (path) {
        this.#keepPath(at, path);
        break;
      }
      missing.push(at);
    }
    for (const at of missing.reverse()) {
      const instructionIndex = occurrences.instructionIndices.at(holders.at(at)! - 1)!;
      path = Object.freeze({ within: path, instructionIndex, childBufferIndex: childBufferIndices.at(at)! });
      this.#keepPath(at, path);
    }
    return path;
  }

  #keepPath(index: number, path: NativeStringValueBufferPath): void {
    if (this.#paths.size >= KEPT_PATHS) {
      this.#olderPaths = this.#paths;
      this.#paths = new Map();
    }
    this.#paths.set(index, path);
  }
}

class CensusBuffer implements NativeStringValueBuffer {
  readonly ownerUnitId: IrUnitId;
  readonly view: NativeStringValueView;
  readonly root: NativeStringValueBufferRoot;
  readonly #path: () => NativeStringValueBufferPath | undefined;

  constructor(
    { ownerUnitId, view, root }: BufferPlace,
    readonly instructions: readonly IrInstr[],
    path: () => NativeStringValueBufferPath | undefined,
  ) {
    this.ownerUnitId = ownerUnitId;
    this.view = view;
    this.root = root;
    this.#path = path;
    Object.freeze(this);
  }

  get path(): NativeStringValueBufferPath | undefined {
    return this.#path();
  }
}

export interface NativeStringValueAllocationEvidence {
  readonly allocation: NativeStringValuePresence<AllocSiteId | undefined>;

  /** Null only when no allocation identity was supplied. */
  readonly canonicalAllocation: AllocSiteId | null;

  readonly metadataRow: NativeStringValuePresence<AllocRegistryMetadataSnapshot>;

  /** Existing unknown metadata payload, not an erased encoding schema. */
  readonly encoding: NativeStringValuePresence<unknown>;
}

export type NativeStringValueLiteralDemand =
  | {
      readonly kind: "string.const";
      readonly occurrence: number;
      readonly instruction: IrInstrStringConst;
      readonly allocation: NativeStringValueAllocationEvidence;
    }
  | {
      readonly kind: "extern.regex";
      readonly occurrence: number;
      readonly part: "pattern" | "flags";
      readonly value: string;
    };

export interface NativeStringValueOwner {
  readonly unitId: IrUnitId;
  readonly programFunction: PreparedIrFunction;
  readonly projectedFunction: PreparedIrFunction;
}

/** The census visits [start, projection) then [projection, end) for each owner. Either view can be empty. */
type OwnerRange = Readonly<{ start: number; projection: number; end: number }>;

export interface NativeStringValueOwnerIndex {
  readonly owners: ReadonlyMap<IrUnitId, NativeStringValueOwner>;
  readonly ranges: ReadonlyMap<IrUnitId, OwnerRange>;
}

export interface NativeStringValueDemands {
  /** Borrowed exact prepared objects; these are not acceptance tokens. */
  readonly program: PreparedIrProgram;
  readonly projection: PreparedIrProgramRuntimeProjection;

  readonly owners: readonly NativeStringValueOwner[];

  /** Preserve the complete snapshot, including unused namespaces/rows. */
  readonly allocations: AllocRegistrySnapshot;

  readonly buffers: ListOf<NativeStringValueBuffer>;
  readonly occurrences: NativeStringValueOccurrences;
  readonly literals: readonly NativeStringValueLiteralDemand[];
}

function fail(detail: string): never {
  throw new PreparedIrProgramInvariantError("invalid-prepared-data", "native string/value demands: " + detail);
}
const absent: NativeStringValuePresence<never> = Object.freeze({ present: false });
function present<T>(value: T): NativeStringValuePresence<T> {
  return Object.freeze({ present: true, value });
}
function dense<T>(values: readonly T[], label: string): readonly T[] {
  if (!Array.isArray(values)) fail("missing " + label);
  for (let index = 0; index < values.length; index++)
    if (!Object.hasOwn(values, index) || values[index] === undefined) fail("missing " + label + " occurrence");
  return values;
}

/** The buffers directly inside the instruction at `instructionIndex` of the buffer at `path`, each with its own path. */
export function forEachChildBuffer(
  instruction: IrInstr,
  instructionIndex: number,
  path: NativeStringValueBuffer["path"],
  visit: (child: readonly IrInstr[], path: NativeStringValueBufferPath) => void,
): void {
  let childBufferIndex = 0;
  forEachNestedBuffer(instruction, (child) =>
    visit(child, Object.freeze({ within: path, instructionIndex, childBufferIndex: childBufferIndex++ })),
  );
}

/** The buffer that holds an occurrence of the census. */
export const occurrenceBuffer = (demands: NativeStringValueDemands, occurrence: number): NativeStringValueBuffer =>
  demands.buffers.at(demands.occurrences.bufferIndices.at(occurrence)!)!;

/** Whether the demand at `occurrence` is one of the projection, which is what a backend lowers. */
export const isProjected = (demands: NativeStringValueDemands, occurrence: number): boolean =>
  occurrenceBuffer(demands, occurrence).view === "projection";

/** An occurrence of the census by its index, or undefined for any other number. */
export function occurrenceAt(
  demands: NativeStringValueDemands,
  occurrence: number,
): NativeStringValueOccurrence | undefined {
  const bufferIndex = demands.occurrences.bufferIndices.at(occurrence);
  if (bufferIndex === undefined) return undefined;
  const instructionIndex = demands.occurrences.instructionIndices.at(occurrence)!;
  const instruction = demands.buffers.at(bufferIndex)!.instructions[instructionIndex]!;
  return { occurrence, bufferIndex, instructionIndex, instruction };
}

/** Every occurrence of the census in order. */
export function* occurrenceRows(demands: NativeStringValueDemands): Generator<NativeStringValueOccurrence> {
  const count = demands.occurrences.bufferIndices.length;
  for (let occurrence = 0; occurrence < count; occurrence++) yield occurrenceAt(demands, occurrence)!;
}

/**
 * (#9921) The occurrences of some kinds in order, all or those of one owner. Most questions are about a few kinds, so
 * the others cost a look into a column of numbers and no row.
 */
export function* occurrencesOfKind<Kind extends IrInstr["kind"]>(
  demands: NativeStringValueDemands,
  kinds: readonly Kind[],
  unitId?: IrUnitId,
  // An owner walk already holds the index for this census. Avoid authenticating it for every row group.
  index?: NativeStringValueOwnerIndex,
): Generator<NativeStringValueOccurrence & { readonly instruction: Extract<IrInstr, { readonly kind: Kind }> }> {
  const numbers = demands.occurrences.kinds;
  const isWanted = new Uint8Array(INSTRUCTION_KINDS.length);
  for (const kind of kinds) isWanted[kindNumber(kind)] = 1;
  const range = unitId === undefined ? undefined : (index ?? indexNativeStringValueOwners(demands)).ranges.get(unitId);
  if (unitId !== undefined && !range) return;
  const end = range?.end ?? numbers.length;
  for (let occurrence = range?.start ?? 0; occurrence < end; occurrence++) {
    if (isWanted[numbers.at(occurrence)!])
      yield occurrenceAt(demands, occurrence) as NativeStringValueOccurrence & {
        readonly instruction: Extract<IrInstr, { readonly kind: Kind }>;
      };
  }
}

/** {@link occurrencesOfKind} of the projection, which is what a backend lowers. */
export function* projectedOfKind<Kind extends IrInstr["kind"]>(
  demands: NativeStringValueDemands,
  ...where: [kinds: readonly Kind[], unitId?: IrUnitId, index?: NativeStringValueOwnerIndex]
) {
  for (const row of occurrencesOfKind(demands, ...where)) if (isProjected(demands, row.occurrence)) yield row;
}

/**
 * Whether two equal censuses borrow the very same prepared objects: owners, buffers and the allocation rows of the
 * literals. A copy with equal data is no evidence about the program that is compiled.
 */
export function borrowsSameObjects(census: NativeStringValueDemands, other: NativeStringValueDemands): boolean {
  if (census === other) return true;
  return (
    census.program === other.program &&
    census.projection === other.projection &&
    census.allocations === other.allocations &&
    census.owners.every(
      (row, index) =>
        row.programFunction === other.owners[index]?.programFunction &&
        row.projectedFunction === other.owners[index]?.projectedFunction,
    ) &&
    [...census.buffers].every((row, index) => row.instructions === other.buffers.at(index)?.instructions) &&
    census.literals.every((row, index) => {
      const peer = other.literals[index];
      if (row.kind !== "string.const") return true;
      return (
        peer?.kind === "string.const" &&
        row.instruction === peer.instruction &&
        samePresence(row.allocation.metadataRow, peer.allocation.metadataRow) &&
        samePresence(row.allocation.encoding, peer.allocation.encoding)
      );
    })
  );
}
const samePresence = <T>(left: NativeStringValuePresence<T>, right: NativeStringValuePresence<T>): boolean =>
  left.present ? right.present && Object.is(left.value, right.value) : !right.present;

// Each issued program owns fresh projection wrappers, so one projection identifies both inputs.
const inventories = settledChecks<PreparedIrProgramRuntimeProjection, NativeStringValueDemands>();

export function collectNativeStringValueDemands(
  program: PreparedIrProgram,
  projection: PreparedIrProgramRuntimeProjection,
): NativeStringValueDemands {
  if (!isIssuedTypedIrProgram(program)) return buildInventory(program, projection);
  if (!program.runtime.includes(projection)) fail("foreign selected projection");
  return inventories.check(projection, () => buildInventory(program, projection));
}

const ownerIndexes = settledChecks<NativeStringValueDemands, NativeStringValueOwnerIndex>();

/** (#7695) Built once per census that can no longer change; a scan per lookup made the requirement passes quadratic. */
export function indexNativeStringValueOwners(demands: NativeStringValueDemands): NativeStringValueOwnerIndex {
  return ownerIndexes.check(demands, () => buildOwnerIndex(demands));
}

function buildOwnerIndex(demands: NativeStringValueDemands): NativeStringValueOwnerIndex {
  const owners = new Map<IrUnitId, NativeStringValueOwner>();
  const ranges = new Map<IrUnitId, OwnerRange>();
  // (#10538) Check the walk order once. Nested buffers can interleave with their parent, but never cross views.
  const count = demands.occurrences.bufferIndices.length;
  let at = 0;
  function consume(unit: IrUnitId, view: NativeStringValueView): number {
    while (at < count) {
      const buffer = occurrenceBuffer(demands, at);
      if (!buffer || buffer.ownerUnitId !== unit || buffer.view !== view) break;
      at++;
    }
    return at;
  }
  for (const owner of demands.owners) {
    const unit = owner.unitId;
    if (owners.has(unit)) fail("duplicate owner");
    owners.set(unit, owner);
    const start = at;
    const projection = consume(unit, "program");
    ranges.set(unit, Object.freeze({ start, projection, end: consume(unit, "projection") }));
  }
  if (at !== count) fail("missing or out-of-order census owner or view");
  return Object.freeze({ owners, ranges });
}

/** Whether strings are the program's own data there, not the host's. */
export const ownsNativeStrings = ({ target }: Pick<PreparedIrProgramRuntimeProjection, "target">) =>
  target === "standalone";

/** Descriptive census only. The coordinator still authenticates the complete program. */
function buildInventory(
  program: PreparedIrProgram,
  projection: PreparedIrProgramRuntimeProjection,
): NativeStringValueDemands {
  assertVerifiedRegExpLiteralTable(program.runtimeSupport?.regexpLiterals);
  if (program.schema !== "prepared-ir-program-v1") fail("program schema is not prepared-ir-program-v1");
  if (program.sealed !== true) fail("program is not sealed");
  if (program.reconciliation !== "complete") fail("program reconciliation is not complete");
  if (!program.runtime.includes(projection)) fail("foreign selected projection");
  const { policy } = projection.prepared.manifest;
  if (!ownsNativeStrings(projection) || policy.backend !== projection.backend || policy.target !== projection.target)
    fail("selected projection does not consistently own its strings");
  const original = dense(program.ir.functions, "program owners"),
    selected = dense(projection.prepared.functions, "projection owners");
  // An empty population is complete only for a program without executable units (an empty script).
  if ((!original.length && program.inventory.terminalUnits.length) || original.length !== selected.length)
    fail("missing complete owner population");
  const seen = new Set<IrUnitId>();
  const owners = original.map((fn, index) => {
    const projectedFunction = selected[index];
    if (!fn || !projectedFunction || !fn.unitId || seen.has(fn.unitId) || projectedFunction.unitId !== fn.unitId)
      fail("duplicate, missing or reordered owner identity");
    seen.add(fn.unitId);
    return Object.freeze({ unitId: fn.unitId, programFunction: fn, projectedFunction });
  });
  // Restoration is a private read authority. Output evidence always borrows the
  // ORIGINAL snapshot rows/payloads, not the registry's detached copy.
  let registry: PreparedAllocationSites;
  try {
    registry = preparedAllocationSites(program.allocations);
  } catch (error) {
    return fail("invalid allocation snapshot: " + (error instanceof Error ? error.message : String(error)));
  }
  const rows = new Map(program.allocations.metadata.map((row) => [row.id, row]));
  // Both views and every copy of a literal name the same allocation.
  const evidences = new Map<AllocSiteId, NativeStringValueAllocationEvidence>();
  function evidence(instruction: IrInstrStringConst): NativeStringValueAllocationEvidence {
    const id = instruction.alloc;
    if (id === undefined)
      return Object.freeze({
        allocation: Object.hasOwn(instruction, "alloc") ? present(undefined) : absent,
        canonicalAllocation: null,
        metadataRow: absent,
        encoding: absent,
      });
    const known = evidences.get(id);
    if (known) return known;
    if (!Number.isSafeInteger(id) || id < 0) fail("invalid live literal allocation identity");
    const site = registry.resolve(id);
    if (!site) fail("unknown, retired or broken live literal allocation " + id);
    const row = rows.get(site.id);
    const encoding = row?.entries.find(([namespace]) => namespace === ALLOC_NAMESPACES.encoding);
    const found = Object.freeze({
      allocation: present(id),
      canonicalAllocation: site.id,
      metadataRow: row ? present(row) : absent,
      encoding: encoding ? present(encoding[1]) : absent,
    });
    evidences.set(id, found);
    return found;
  }
  const places: BufferPlace[] = [],
    lists: (readonly IrInstr[])[] = [],
    literals: NativeStringValueLiteralDemand[] = [];
  const placeIndices = new GrowingWords(),
    holders = new GrowingWords(),
    childBufferIndices = new GrowingWords();
  const bufferIndices = new GrowingWords(),
    instructionIndices = new GrowingWords(),
    kinds = new GrowingWords();
  // Active-path detection rejects cycles without deduplicating shared siblings,
  // roots, states, functions or the two prepared views.
  const active = new Set<readonly IrInstr[]>();
  /** `holder`, `childBufferIndex`: as in `BufferColumns`. */
  function visit(instructions: readonly IrInstr[], holder: number, childBufferIndex: number): void {
    if (!Array.isArray(instructions)) fail("missing instruction buffer");
    if (active.has(instructions)) fail("cyclic nested instruction buffer");
    active.add(instructions);
    const bufferIndex = lists.push(instructions) - 1;
    placeIndices.push(places.length - 1);
    holders.push(holder);
    childBufferIndices.push(childBufferIndex);
    for (let instructionIndex = 0; instructionIndex < instructions.length; instructionIndex++) {
      const instruction = instructions[instructionIndex];
      if (!instruction || !Object.hasOwn(instructions, instructionIndex)) fail("missing instruction occurrence");
      const occurrence = bufferIndices.push(bufferIndex);
      instructionIndices.push(instructionIndex);
      kinds.push(kindNumber(instruction.kind));
      if (instruction.kind === "string.const")
        literals.push(
          Object.freeze({ kind: "string.const", occurrence, instruction, allocation: evidence(instruction) }),
        );
      else if (instruction.kind === "extern.regex") {
        literals.push(Object.freeze({ kind: "extern.regex", occurrence, part: "pattern", value: instruction.pattern }));
        literals.push(Object.freeze({ kind: "extern.regex", occurrence, part: "flags", value: instruction.flags }));
      }
      let child = 0;
      forEachNestedBuffer(instruction, (nested) => visit(nested, occurrence + 1, child++));
    }
    active.delete(instructions);
  }
  for (const { unitId: ownerUnitId, programFunction, projectedFunction } of owners) {
    for (const [view, fn] of [
      ["program", programFunction],
      ["projection", projectedFunction],
    ] as const) {
      const visitRoots = (
        kind: NativeStringValueBufferRoot["kind"],
        roots: readonly { readonly id: IrBlockId | IrAsyncStateId }[],
        instructionsOf: (index: number) => readonly IrInstr[],
      ) =>
        dense(roots, `${kind} roots`).forEach(({ id }, index) => {
          const root = Object.freeze({ kind, index, id }) as NativeStringValueBufferRoot;
          places.push(Object.freeze({ ownerUnitId, view, root }));
          visit(instructionsOf(index), 0, 0);
        });
      visitRoots("block", fn.blocks, (index) => fn.blocks[index]!.instrs);
      const { asyncPlan, asyncRuntime } = fn;
      if (asyncPlan) visitRoots("async-plan", asyncPlan.states, (index) => asyncPlan.states[index]!.body);
      if (asyncRuntime) visitRoots("async-runtime", asyncRuntime.states, (index) => asyncRuntime.states[index]!.body);
    }
  }
  const column = ({ words }: GrowingWords) => new NumberColumn(words);
  const occurrences = Object.freeze({
    bufferIndices: column(bufferIndices),
    instructionIndices: column(instructionIndices),
    kinds: column(kinds),
  });
  return Object.freeze({
    program,
    projection,
    owners: Object.freeze(owners),
    allocations: program.allocations,
    buffers: new CensusBuffers(
      Object.freeze({
        places: Object.freeze(places),
        placeIndices: column(placeIndices),
        holders: column(holders),
        childBufferIndices: column(childBufferIndices),
        instructions: Object.freeze(lists),
        occurrences,
      }),
    ),
    occurrences,
    literals: Object.freeze(literals),
  });
}

/**
 * (#7354 Str) Whether a native string can reach the dynamic carrier in the executable projection: every route there
 * (the box of a string into a dynamic value, a thrown string) is a `coerce.to_externref` of a string-typed value.
 */
export function nativeStringsReachCarrier(demands: NativeStringValueDemands): boolean {
  const index = indexNativeStringValueOwners(demands);
  const types = new Map<IrUnitId, ReturnType<typeof irValueTypes>>();
  for (const row of occurrencesOfKind(demands, ["coerce.to_externref"])) {
    const buffer = demands.buffers.at(row.bufferIndex)!;
    if (buffer.view !== "projection") continue;
    const owner = index.owners.get(buffer.ownerUnitId)!;
    if (!types.has(owner.unitId)) types.set(owner.unitId, irValueTypes(owner.projectedFunction));
    if (types.get(owner.unitId)!.get(row.instruction.value)?.kind === "string") return true;
  }
  return false;
}
