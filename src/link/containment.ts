// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Checks a linked module's bytes: each part names only what it owns and the functions it was given, and every part
 * belongs to exactly one module.
 *
 * An import is a violation, so indices count definitions only. Indices are constants in Wasm, so the result holds for
 * every run. It relies on the ranges the linker reports, not on anything the linked modules say. It has to run before
 * an optimizer inlines functions across the parts.
 */

import { WasmEncoder } from "../emit/encoder.js";
import { ByteReader } from "./byte-reader.js";
import { OP } from "../emit/opcodes.js";
import { copyBody, copyConstantExpression, copyInstruction, type IndexMap, type IndexSpace } from "./instructions.js";
import { definitionCounts, IMPORT_SPACES, type IndexRange, type ModuleLayout } from "./layout.js";
import { parseObject, type ParsedObject } from "./reader.js";

export interface ContainedModule extends Pick<ModuleLayout, "name" | "owned" | "start"> {
  /** Functions of other modules that this module may name. */
  mayCall: readonly number[];
}

export interface ContainmentViolation {
  module: string;
  /** Where the reference is, like `function 17`. */
  where: string;
  /** What it names, like `memory 0`. */
  target: string;
}

/** `entry` is the module whose exports the host sees. */
export function checkContainment(
  binary: Uint8Array,
  modules: readonly ContainedModule[],
  entry: string,
): ContainmentViolation[] {
  const linked = parseObject("linked module", binary);
  const violations = modules.flatMap((module) => checkModule(linked, module));
  const report = (where: string, target: string) => violations.push({ module: "linked module", where, target });

  for (const { module, name } of linked.imports) report("import", `"${name}" of "${module}"`);
  const visible = modules.find(({ name }) => name === entry);
  for (const { name, kind, index } of linked.exports) {
    const space = IMPORT_SPACES[kind]!;
    if (space !== "function" || !visible || !contains(visible.owned.function, index)) {
      report(`export "${name}"`, `${space} ${index}`);
    }
  }

  // The linker adds one function of its own, the last, with a type of its own.
  const added = linked.start === undefined ? 0 : 1;
  if (added) checkStart(linked, modules, report);
  for (const [space, count] of definitionCounts(linked)) {
    const ownCount = space === "function" || space === "type" ? count - added : count;
    checkOwners(space, ownCount, modules, report);
  }
  return violations;
}

type Report = (where: string, target: string) => void;

/** The start function does nothing but call the start function of each module, and nothing passes between them. */
function checkStart(linked: ParsedObject, modules: readonly ContainedModule[], report: Report): void {
  const index = linked.code.length - 1;
  if (linked.start !== index) {
    report("start", `function ${linked.start}`);
    return;
  }
  const called: number[] = [];
  const source = new ByteReader(linked.code[index]!.body);
  const visit = recording((_, target) => called.push(target));
  let onlyCalls = true;
  while (source.remaining > 0) {
    const expected = source.remaining === 1 ? OP.end : OP.call;
    onlyCalls = copyInstruction(source, new WasmEncoder(), visit) === expected && onlyCalls;
  }
  const starts = modules.flatMap(({ start, owned }) => (start === undefined ? [] : [{ start, owned }]));
  const isExpected =
    onlyCalls &&
    called.length === starts.length &&
    starts.every(({ start, owned }, i) => called[i] === start && contains(owned.function, start)) &&
    called.every((target) => {
      const { params, results } = linked.types[linked.functions[target]!.typeIdx]!;
      return params.length + results.length === 0;
    });
  if (!isExpected) report("start", "more than the start functions of the modules");
}

/** The ranges of the modules have to fill the space from 0 to `count` without a gap or an overlap. */
function checkOwners(space: IndexSpace, count: number, modules: readonly ContainedModule[], report: Report): void {
  const ranges = modules.map(({ owned }) => owned[space]).filter((range) => range.count > 0);
  let next = 0;
  for (const { first, count: length } of ranges.sort((a, b) => a.first - b.first)) {
    if (first > next) report("layout", `${space} ${next} of no module`);
    if (first < next) report("layout", `${space} ${first} of two modules`);
    next = first + length;
  }
  if (next !== count)
    report("layout", `${space} ${Math.min(next, count)} of ${next < count ? "no" : "a wrong"} module`);
}

function checkModule(linked: ParsedObject, { name, owned, mayCall }: ContainedModule): ContainmentViolation[] {
  const violations: ContainmentViolation[] = [];
  const given = new Set(mayCall);
  const visitor =
    (where: string): Visit =>
    (space, index) => {
      if (contains(owned[space], index) || (space === "function" && given.has(index))) return;
      violations.push({ module: name, where, target: `${space} ${index}` });
    };
  const own = <T>(entries: readonly T[], space: IndexSpace, check: (entry: T, visit: Visit) => void) => {
    const { first, count } = owned[space];
    for (let index = first; index < first + count; index++) {
      const entry = entries[index];
      if (entry === undefined) violations.push({ module: name, where: "layout", target: `${space} ${index}` });
      else check(entry, visitor(`${space} ${index}`));
    }
  };

  own(linked.functions, "function", ({ typeIdx }, visit) => visit("type", typeIdx));
  own(linked.code, "function", ({ body }, visit) => visitBody(body, visit));
  own(linked.tags, "tag", ({ typeIdx }, visit) => visit("type", typeIdx));
  own(linked.globals, "global", ({ init }, visit) => visitExpressions(init, 1, visit));
  own(linked.elements, "element", (element, visit) => {
    if (element.offsetExpr) {
      visit("table", element.tableIdx);
      visitExpressions(element.offsetExpr, 1, visit);
    }
    for (const index of element.funcIndices) visit("function", index);
    if (element.elemExprs) visitExpressions(element.elemExprs, element.elemCount, visit);
  });
  own(linked.data, "data", ({ target }, visit) => {
    if (!target) return;
    visit("memory", target.memory);
    visitExpressions(target.offsetExpr, 1, visit);
  });
  for (const index of mayCall) checkSignature(linked, index, name, violations);
  return violations;
}

/** Only numbers may cross: a reference would give the other side something it can use or keep. */
function checkSignature(linked: ParsedObject, index: number, module: string, violations: ContainmentViolation[]): void {
  const type = linked.types[linked.functions[index]?.typeIdx ?? -1];
  if (type && [...type.params, ...type.results].every(isNumber)) return;
  violations.push({ module, where: `function ${index}`, target: "a parameter or result that is no number" });
}

/** i32, i64, f32 and f64. */
const isNumber = (type: number) => type >= 0x7c && type <= 0x7f;

const contains = ({ first, count }: IndexRange, index: number) => index >= first && index < first + count;

type Visit = (space: IndexSpace, index: number) => void;

const recording =
  (visit: Visit): IndexMap =>
  (space, index) => {
    visit(space, index);
    return index;
  };

function visitBody(body: Uint8Array, visit: Visit): void {
  copyBody(new ByteReader(body), body.length, new WasmEncoder(), recording(visit));
}

function visitExpressions(expressions: Uint8Array, count: number, visit: Visit): void {
  const source = new ByteReader(expressions);
  for (let i = 0; i < count; i++) copyConstantExpression(source, new WasmEncoder(), recording(visit));
}
