// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8838) Which part of the program's source files a function of the final IR was written as.

import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { COMMONJS_BODY } from "../../shared/contracts/cjs-loader-abi.js";
import { isLiftedBodyRole, isVersionRole } from "../../shared/contracts/identity-values.js";
import type { IrClassRecord, IrUnitRecord } from "../../shared/contracts/ir-unit-inventory.js";
import { forEachInstrDeep, type IrFunction, type IrSiteId } from "../core/nodes.js";
import { lineStarts } from "../program/source-map-position.js";
import type { PreparedIrProgram } from "../program/prepared-contracts.js";

export type AnnotatedProgram = Pick<PreparedIrProgram, "ir" | "inventory" | "derivedUnits">;
/** The texts of the source files to look at, by the names that the inventory has for them. */
export type SourceTexts = ReadonlyMap<string, string>;

interface SourceFile {
  readonly name: string;
  readonly text: string;
  readonly starts: readonly number[];
  /** By line, whether a function holds all of it. A function's first line can also hold code of the module. */
  readonly inFunction: Uint8Array;
}

function countBelow(sorted: readonly number[], limit: number): number {
  let [low, high] = [0, sorted.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle]! < limit) low = middle + 1;
    else high = middle;
  }
  return low;
}

export class SourceUnits {
  private readonly units: ReadonlyMap<IrUnitId, IrUnitRecord>;
  private readonly derived: ReadonlyMap<IrUnitId, AnnotatedProgram["derivedUnits"][number]>;
  private readonly classes: ReadonlyMap<string, IrClassRecord>;
  private readonly files = new Map<IrUnitRecord["sourceId"], SourceFile>();
  private readonly lastLines = new Map<IrUnitRecord, number>();

  constructor({ inventory, derivedUnits }: AnnotatedProgram, texts: SourceTexts) {
    for (const { id, originalFileName: name } of inventory.sources) {
      const text = texts.get(name);
      if (text === undefined) continue;
      const starts = lineStarts(text);
      this.files.set(id, { name, text, starts, inFunction: new Uint8Array(starts.length + 1) });
    }
    const units = inventory.allUnits.filter(({ sourceId }) => this.files.has(sourceId));
    this.units = new Map(units.map((unit) => [unit.id, unit]));
    this.derived = new Map(derivedUnits.map((unit) => [unit.id, unit]));
    this.classes = new Map(inventory.classes.map((record) => [record.id, record]));
    for (const unit of units) {
      if (unit.kind === "module-init") continue;
      const { starts, inFunction } = this.files.get(unit.sourceId)!;
      const last = countBelow(starts, unit.declarationEnd);
      this.lastLines.set(unit, last);
      inFunction.fill(1, unit.line + 1, last + 1);
    }
  }

  /** The unit in the source files that `unitId` is, or was derived from. */
  unitOf(unitId: IrUnitId): IrUnitRecord | undefined {
    const parent = this.derived.get(unitId)?.parentId;
    return parent === undefined ? this.units.get(unitId) : this.unitOf(parent);
  }

  /** The function that a pass made `unitId` from for some kinds of arguments, else `unitId` itself. */
  originalOf(unitId: IrUnitId): IrUnitId {
    const derived = this.derived.get(unitId);
    return derived && isVersionRole(derived.role) ? this.originalOf(derived.parentId as IrUnitId) : unitId;
  }

  /**
   * The unit that the code of `fn` was written in. A lifted closure derives from the unit around it, also where it is a
   * member of a class expression, which has a unit of its own. In the module's own code, one without such a place only
   * passes a call on.
   */
  homeOf(fn: IrFunction): IrUnitRecord | undefined {
    const unit = this.unitOf(fn.unitId);
    const role = this.derived.get(this.originalOf(fn.unitId))?.role;
    if (!unit || role === undefined || !isLiftedBodyRole(role)) return unit;
    let home: IrUnitRecord | undefined;
    for (const { instrs } of fn.blocks)
      for (const root of instrs) forEachInstrDeep(root, ({ site }) => (home ??= site && this.innermost(unit, site)));
    return home ?? (unit.kind === "module-init" ? undefined : unit);
  }

  /** The smallest function around a place in `outer`, if that is not `outer` itself. */
  private innermost(outer: IrUnitRecord, { file, line, column }: IrSiteId): IrUnitRecord | undefined {
    const { name, starts } = this.files.get(outer.sourceId)!;
    if (file !== name || line === undefined) return undefined;
    const at = starts[line - 1]! + (column ?? 0);
    const size = ({ declarationStart, declarationEnd }: IrUnitRecord) => declarationEnd - declarationStart;
    let found: IrUnitRecord | undefined;
    for (const unit of this.units.values()) {
      if (unit.sourceId !== outer.sourceId || unit.kind === "module-init" || unit === outer) continue;
      if (at < unit.declarationStart || at >= unit.declarationEnd) continue;
      if (outer.kind !== "module-init" && size(unit) >= size(outer)) continue;
      if (!found || size(unit) < size(found)) found = unit;
    }
    return found;
  }

  fileOf(unit: IrUnitRecord): string {
    return this.files.get(unit.sourceId)!.name;
  }

  /** What a reader calls the unit. */
  nameOf(unit: IrUnitRecord): string {
    if (unit.kind === "module-init" || unit.displayName === COMMONJS_BODY) return "the module's own code";
    const owner = unit.lexicalOwnerId === null ? undefined : this.classes.get(unit.lexicalOwnerId);
    if (owner) return memberName(unit, owner.displayName.length, this.assignedName(owner) ?? "a class without a name");
    return this.assignedName(unit) ?? "a function without a name";
  }

  /** The name of a function or class, or of what it is assigned to. */
  private assignedName({ displayName, sourceId, declarationStart: start }: IrUnitRecord | IrClassRecord) {
    if (!displayName.startsWith("<")) return displayName;
    return ASSIGNED_TO.exec(this.files.get(sourceId)!.text.slice(Math.max(0, start - LONGEST_NAME), start))?.[1];
  }

  /** Whether `unit` is where the code at a place of the source files is written. */
  owns(unit: IrUnitRecord, { file, line }: IrSiteId): boolean {
    const { name, inFunction } = this.files.get(unit.sourceId)!;
    if (file !== name) return false;
    const last = this.lastLines.get(unit);
    // A module's own code is what no function holds.
    return last === undefined ? inFunction[line] === 0 : line >= unit.line && line <= last;
  }
}

/**
 * The functions of the program, with the bodies of their own and the versions for some kinds of arguments that passes made
 * of them. The compiler's helpers can have the same roles, but no place in the source.
 */
export function programFunctions({ ir, inventory, derivedUnits }: AnnotatedProgram): ReadonlySet<IrUnitId> {
  const written = new Set(ir.functions.filter(hasPlace).map(({ unitId }) => unitId));
  const derived = derivedUnits.filter(
    ({ id, role }) => (isLiftedBodyRole(role) || isVersionRole(role)) && written.has(id),
  );
  return new Set([...inventory.allUnits, ...derived].map(({ id }) => id));
}

const hasPlace = ({ blocks }: IrFunction): boolean =>
  blocks.some(({ instrs }) =>
    instrs.some((root) => {
      let found = false;
      forEachInstrDeep(root, ({ site }) => (found ||= site?.line !== undefined));
      return found;
    }),
  );

/** What a function without a name of its own is assigned to, at the end of the text before it. */
const ASSIGNED_TO = /([\p{ID_Continue}$.#]+)\s*[:=]\s*\(?\s*$/u;
const LONGEST_NAME = 200;

/** `C.m`, `C.#m` and `new C`: the inventory puts the class, `ownerLength` long, and the kind of a member before its name. */
function memberName({ kind, displayName }: IrUnitRecord, ownerLength: number, owner: string): string {
  if (kind === "class-constructor" || kind === "class-implicit-constructor") return `new ${owner}`;
  const name = displayName.slice(ownerLength + 1).replace(/etter$/.test(kind) ? /^[gs]et_/ : "", "");
  if (name === "<computed>") return `${owner}[…]`;
  if (name.startsWith("<")) return `the ${name.slice(1, -1).replaceAll("-", " ")} of ${owner}`;
  return `${owner}.${name.replace(/^__priv_/, "#")}`;
}

/** The text of the program's entry file. */
export function entryText({ inventory }: AnnotatedProgram, source: string): SourceTexts {
  const entry = inventory.sources.find(({ kind }) => kind === "entry")!;
  return new Map([[entry.originalFileName, source]]);
}
