// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { dominanceOf } from "../analysis/dominance.js";
import { preparedReturnedArguments } from "../analysis/prepared-call-effects.js";
import { slotSsaOf, type SlotDef } from "../analysis/slot-ssa.js";
import { irValueTypes } from "../analysis/value-types.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import type { IntrinsicId } from "../core/intrinsics.js";
import {
  asBlockId,
  type IrBlockId,
  type IrBranch,
  type IrFunction,
  type IrInstr,
  type IrTerminator,
  type IrValueId,
} from "../core/nodes.js";
import { isPlainCarrier } from "../core/node-questions.js";
import type { IrType } from "../core/types.js";
import { BufferWriter } from "../packed/buffer-writer.js";
import { Part } from "../packed/fixed-parts.js";
import { operation } from "../packed/operations.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { readingOf } from "../packed/reading.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { isArrayLiteralCall } from "./dynamic-realm-calls.js";
import {
  admittedKinds,
  carrierKindOf,
  KIND_ORDER,
  madeFunctionKinds,
  madeObjectKinds,
  typeofCanAnswer,
  type CarrierKind,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";
import { functionValueOperand } from "./function-value-projection.js";
import type { typeofComparisons } from "./typeof-comparisons.js";

type Kinds = readonly CarrierKind[];
type KindFilter = (kind: CarrierKind) => boolean;
/** Bounds for finite Number values or the UTF-16 length of a string. */
type Bounds = { readonly min: number; readonly max: number };
type Fact = { readonly kinds: Kinds; readonly bounds?: Bounds };
/** One edge out of a node, and the node's next one: most nodes have a single edge. */
type Flow = { readonly target: number; readonly accepts?: KindFilter; readonly next?: Flow };
type ValueTypes = ReturnType<typeof irValueTypes>;
type Definitions = ReadonlyMap<IrValueId, IrInstr>;
type Aliases = ReadonlyMap<IrValueId, IrValueId>;
type Comparisons = ReturnType<typeof typeofComparisons>["comparisons"];

/** The fact that a value holds `kind` and nothing else is known of it, one object per kind. */
const onlyKind = Object.fromEntries(KIND_ORDER.map((kind) => [kind, { kinds: [kind] }])) as unknown as Readonly<
  Record<CarrierKind, Fact>
>;

const unionKinds = (a: Kinds, b: Kinds): Kinds => KIND_ORDER.filter((kind) => a.includes(kind) || b.includes(kind));

function forEachBranch(
  terminator: IrTerminator,
  visit: (edge: IrBranch, condition?: IrValueId, taken?: boolean) => void,
): void {
  if (terminator.kind === "br") visit(terminator.branch);
  if (terminator.kind === "br_if") {
    visit(terminator.ifTrue, terminator.condition, true);
    visit(terminator.ifFalse, terminator.condition, false);
  }
}

function kindGraph(admitted: Kinds) {
  const known = new Map<number, Fact>();
  /** What holds of a value by its type alone, where nothing else is known of it. */
  const typed = new Map<number, Fact>();
  const joins = new Set<number>();
  const outgoing = new Map<number, Flow>();
  const unknown: Fact = { kinds: admitted };
  const factOf = (value: number): Fact => known.get(value) ?? typed.get(value) ?? unknown;
  return {
    seed: (value: number, fact: Fact) => known.set(value, fact),
    seedType: (value: number, fact: Fact) => typed.set(value, fact),
    seedUnknown: (value: number) => known.set(value, unknown),
    join: (value: number) => joins.add(value),
    edge(source: number, target: number, accepts?: KindFilter) {
      outgoing.set(source, { target, accepts, next: outgoing.get(source) });
    },
    solve() {
      // Only joins and analyzed calls start at bottom. Unknown entry parameters,
      // loads and call results contribute the full domain. Backedges (including
      // recursive calls) widen until the reachable kind sets converge.
      const pending = new Set([...outgoing.keys()].filter((value) => !joins.has(value) || known.has(value)));
      for (const value of pending) {
        pending.delete(value);
        const source = factOf(value);
        for (let flow = outgoing.get(value); flow; flow = flow.next) {
          const { target, accepts } = flow;
          const incoming = accepts ? source.kinds.filter(accepts) : source.kinds;
          if (!incoming.length) continue;
          const previous = known.get(target);
          let kinds = previous?.kinds ?? incoming;
          if (previous && incoming.some((kind) => !kinds.includes(kind))) {
            kinds = unionKinds(previous.kinds, incoming);
          }
          if (kinds.length === admitted.length && kinds.every((kind, i) => kind === admitted[i])) kinds = admitted;
          let bounds: Bounds | undefined;
          if (kinds.length === 1 && source.bounds && (!previous || previous.bounds)) {
            bounds = previous?.bounds
              ? {
                  min: Math.min(previous.bounds.min, source.bounds.min),
                  max: Math.max(previous.bounds.max, source.bounds.max),
                }
              : source.bounds;
          }
          if (
            previous &&
            kinds === previous.kinds &&
            bounds?.min === previous.bounds?.min &&
            bounds?.max === previous.bounds?.max
          )
            continue;
          known.set(target, kinds === source.kinds && bounds === source.bounds ? source : { kinds, bounds });
          if (outgoing.has(target)) pending.add(target);
        }
      }
      return (offset: number): KnownKinds => {
        const learned = new Map<IrValueId, Kinds>();
        return {
          kindsOf: (value) => learned.get(value) ?? factOf(offset + value).kinds,
          learn: (value, kinds) => learned.set(value, kinds),
          boundsOf: (value) => (learned.has(value) ? undefined : known.get(offset + value)?.bounds),
        };
      };
    },
  };
}

type KindGraph = ReturnType<typeof kindGraph>;

interface PreparedFlow {
  readonly directReturn: (
    instr: Extract<IrInstr, { kind: "call" }>,
  ) => { readonly returned?: number; readonly argument?: IrValueId } | undefined;
  readonly fresh: () => number;
  readonly aliases: Map<IrValueId, IrValueId>;
}

interface FlowBody {
  readonly fn: IrFunction;
  readonly types: ValueTypes;
  readonly definitions: Definitions;
  readonly comparisons?: Comparisons;
  /** The facts of the values made as an ordinary object and as a function. */
  readonly made?: { readonly object: Fact; readonly function: Fact };
  /** Value `v` of the body is the graph node `offset + v`. */
  readonly offset: number;
  /** The node that joins what the body returns. */
  readonly returned?: number;
  readonly prepared?: PreparedFlow;
}

/** The kinds of `value` with which the branch of `condition` can be taken. */
function branchFilter(
  { types, definitions, comparisons, prepared }: FlowBody,
  value: IrValueId,
  condition: IrValueId,
  taken: boolean,
): KindFilter | undefined {
  const comparison = comparisons?.get(condition);
  if (comparison?.operand === value)
    return (kind) => typeofCanAnswer(kind, comparison.literal, taken !== comparison.negate);
  const probe = definitions.get(condition);
  if (probe?.kind === "tag.test") {
    if (probe.value !== value) return;
    const tag =
      probe.tagId === JS_TAG_IDS.Null ? "null" : probe.tagId === JS_TAG_IDS.Undefined ? "undefined" : undefined;
    return tag && ((kind) => (kind === tag) === taken);
  }
  if (!prepared || !probe) return;
  const test = preparedTagProbe(probe);
  if (test?.value === value && (probe.kind === "intrinsic" || preparedCarrier(types.get(value))))
    return (kind) => (kind === test.tag) === taken;
}

/** The connections between values of one body. */
function bodyEdges(graph: KindGraph, body: FlowBody) {
  return {
    carrier: body.prepared ? preparedTrackedValue : (type: IrType | null | undefined) => type?.kind === "dynamic",
    connect: (value: IrValueId, target: number, condition?: IrValueId, taken = true) =>
      graph.edge(
        body.offset + value,
        target,
        condition === undefined ? undefined : branchFilter(body, value, condition, taken),
      ),
  };
}
type BodyEdges = ReturnType<typeof bodyEdges>;

function aliasSlotReads(
  fn: IrFunction,
  types: ValueTypes,
  reaching: ReadonlyMap<IrValueId, SlotDef>,
  aliases: PreparedFlow["aliases"],
): void {
  const packed = readingOf(fn);
  const pending = [...packed.blockFirst.subarray(0, packed.blockCount)];
  for (const first of pending) {
    const writes = new Set<IrInstr>();
    for (let instr = first; instr !== NONE; instr = packed.next[instr]!) {
      const op = packed.sources[instr]!;
      if (op.kind === "slot.write") writes.add(op);
      if (op.kind === "slot.read") {
        const def = reaching.get(op.result!);
        // A unique dominating write in this straight-line buffer belongs
        // to this execution of the buffer, including inside a loop.
        if (
          def?.kind === "write" &&
          writes.has(def.write) &&
          preparedCarrier(op.resultType) &&
          preparedCarrier(types.get(def.write.value))
        )
          aliases.set(op.result!, def.write.value);
      }
      packed.forEachBuffer(instr, (nested) => pending.push(nested));
    }
  }
}

/** The graph nodes of slot definitions: the written value, or a node of its own for a merge and an unknown. */
function slotNodes(graph: KindGraph, offset: number, fresh: () => number) {
  const nodes = new Map<SlotDef, number>();
  const merges = new Map<number, readonly SlotDef[]>();
  const nodeOf = (def: SlotDef): number => {
    if (def.kind === "write") return offset + def.write.value;
    const existing = nodes.get(def);
    if (existing !== undefined) return existing;
    const node = fresh();
    nodes.set(def, node);
    if (def.kind === "merge") {
      graph.join(node);
      merges.set(node, def.inputs);
    }
    return node;
  };
  // Discover newly referenced merges on the same worklist. Tracking their
  // identity first handles cycles without recursing through CFG predecessors.
  const connectMerges = () => {
    for (const [target, inputs] of merges) for (const input of inputs) graph.edge(nodeOf(input), target);
  };
  return { nodeOf, connectMerges };
}

/** What the definition alone says about a value. */
function definedFact({ types, definitions, prepared, made }: FlowBody, i: IrInstr): Fact | undefined {
  if (prepared) return preparedValueFact(i, definitions);
  const projected = functionValueOperand(i);
  const kind =
    i.kind === "box" && i.toType.kind === "dynamic"
      ? carrierKindOf(i.value, types, definitions, i.toType.tag)
      : projected !== undefined
        ? carrierKindOf(projected, types, definitions)
        : i.kind === "global.get" || isArrayLiteralCall(i) || i.kind === "dyn.global_object"
          ? carrierKindOf(i.result!, types, definitions)
          : i.kind === "dyn.undefined"
            ? "undefined"
            : undefined;
  if (kind === "object" || kind === "function") return made?.[kind];
  if (kind && kind !== "dynamic") return onlyKind[kind];
}

/** Connects the results that forward another value: a choice, a conversion, a slot read or a direct call. */
function forwardedResults(graph: KindGraph, body: FlowBody, { carrier, connect }: BodyEdges) {
  const { fn, types, offset, prepared } = body;
  const reaching = prepared && fn.slots?.length ? slotSsaOf(fn)?.reaching : undefined;
  if (prepared && reaching) aliasSlotReads(fn, types, reaching, prepared.aliases);
  const slots = prepared && reaching && slotNodes(graph, offset, prepared.fresh);
  const choose = (target: number, condition: IrValueId, whenTrue: IrValueId, whenFalse: IrValueId) => {
    graph.join(target);
    connect(whenTrue, target, condition);
    connect(whenFalse, target, condition, false);
  };
  const read = (target: number, node: number) => {
    graph.join(target);
    graph.edge(node, target);
  };
  const pass = (value: IrValueId, i: IrInstr) => {
    graph.join(offset + i.result!);
    connect(value, offset + i.result!);
    const aliases = prepared?.aliases;
    if (preparedCarrier(i.resultType) && preparedCarrier(types.get(value)))
      aliases?.set(i.result!, aliases.get(value) ?? value);
  };
  const visit = (i: IrInstr) => {
    if (i.result === null || !carrier(i.resultType)) return;
    const target = offset + i.result;
    if (i.kind === "if") choose(target, i.cond, i.thenValue, i.elseValue);
    else if (i.kind === "select") choose(target, i.condition, i.whenTrue, i.whenFalse);
    else if (prepared && i.kind === "coerce.to_externref" && carrier(types.get(i.value))) pass(i.value, i);
    else if (i.kind === "slot.read") {
      const def = reaching?.get(i.result);
      if (slots && def) read(target, slots.nodeOf(def));
    } else if (i.kind === "call") {
      const callee = prepared?.directReturn(i);
      if (callee?.argument !== undefined && carrier(types.get(callee.argument))) pass(callee.argument, i);
      else if (callee?.returned !== undefined) read(target, callee.returned);
    }
  };
  return { visit, finish: () => slots?.connectMerges() };
}

function addBlockArguments(graph: KindGraph, { fn, offset }: FlowBody, { carrier, connect }: BodyEdges): void {
  const blocks = new Map(fn.blocks.slice(1).map((block) => [block.id, block]));
  for (const block of blocks.values())
    block.blockArgs.forEach((value, index) => {
      if (carrier(block.blockArgTypes[index])) graph.join(offset + value);
    });
  for (const { terminator } of fn.blocks)
    forEachBranch(terminator, (edge, condition, taken) => {
      const target = blocks.get(edge.target);
      target?.blockArgs.forEach((argument, index) => {
        if (carrier(target.blockArgTypes[index])) connect(edge.args[index]!, offset + argument, condition, taken);
      });
    });
}

function addKindFlow(graph: KindGraph, body: FlowBody): void {
  const { fn, types, offset, returned } = body;
  const edges = bodyEdges(graph, body);
  const results = forwardedResults(graph, body, edges);
  if (body.prepared)
    for (const [value, type] of types) if (type.kind === "string") graph.seedType(offset + value, onlyKind.string);
  const returnValue = (value: IrValueId | null | undefined) => {
    if (returned === undefined) return;
    if (value === null || value === undefined || !edges.carrier(types.get(value))) graph.seedUnknown(returned);
    else edges.connect(value, returned);
  };
  const packed = readingOf(fn);
  for (const instr of packed.inOrder()) {
    const i = packed.sources[instr]!;
    const fact = definedFact(body, i);
    if (fact && i.result !== null) graph.seed(offset + i.result, fact);
    if (i.kind === "early.return") returnValue(i.value);
    if (i.kind === "raw.wasm" && returned !== undefined) graph.seedUnknown(returned);
    if (!fn.asyncPlan) results.visit(i);
  }
  for (const { terminator } of fn.blocks) if (terminator.kind === "return") returnValue(terminator.values[0]);
  results.finish();
  if (!fn.asyncPlan && fn.blocks.length > 1) addBlockArguments(graph, body, edges);
}

export interface KnownKinds {
  readonly kindsOf: (value: IrValueId) => Kinds;
  readonly learn: (value: IrValueId, kinds: Kinds) => void;
  readonly boundsOf: (value: IrValueId) => Bounds | undefined;
}

/** The local form for individual or compiler-created bodies outside a source batch. */
export function knownKinds(
  fn: IrFunction,
  types: ValueTypes,
  definitions: Definitions,
  program: LegalizationProgram,
  comparisons?: Comparisons,
): KnownKinds {
  const graph = kindGraph(admittedKinds(program));
  const made = { object: { kinds: madeObjectKinds(program) }, function: { kinds: madeFunctionKinds(program) } };
  // (#9722) `typeof` says nothing of the kind where a function may answer "undefined".
  const telling = program.objects.emulatesUndefined ? undefined : comparisons;
  addKindFlow(graph, { fn, types, definitions, comparisons: telling, made, offset: 0 });
  return graph.solve()(0);
}

export const preparedCarrier = isPlainCarrier;

export const preparedTagTests: ReadonlyMap<IntrinsicId, CarrierKind> = new Map([
  ["js.value.is_boolean", "boolean"],
  ["js.value.is_number", "number"],
  ["js.value.is_string", "string"],
  ["js.value.is_function", "function"],
  ["js.extern.is_undefined", "undefined"],
]);

export function preparedTagProbe(i: IrInstr): { value: IrValueId; tag: CarrierKind } | undefined {
  if (i.kind === "unary" && i.op === "ref.is_null") return { value: i.rand, tag: "null" };
  if (i.kind !== "intrinsic" || i.provider || i.args.length !== 1) return;
  const tag = preparedTagTests.get(i.id);
  if (tag !== undefined) return { value: i.args[0]!, tag };
}

export interface PreparedPath {
  branch(condition: IrValueId, taken: boolean): PreparedPath;
  kindsOf(value: IrValueId): Kinds;
  truthOf(value: IrValueId): boolean | undefined;
  strictEqual(left: IrValueId, right: IrValueId): boolean | undefined;
}

type PathFact = { kinds: Kinds; truth?: boolean; literal?: Literal };
type Equality = { left: IrValueId; right: IrValueId; equal: boolean };
type PathState = { values: Map<IrValueId, PathFact>; equals: Map<string, Equality> };
const emptyPath = (): PathState => ({ values: new Map(), equals: new Map() });
const copyPath = ({ values, equals }: PathState): PathState => ({ values: new Map(values), equals: new Map(equals) });
/** A function with one of these goes on in the middle of a block, or in no way that its edges show. */
const ENTERED_OTHERWISE: ReadonlySet<number> = new Set([
  operation("try"),
  operation("raw.wasm"),
  operation("await"),
  operation("gen.yield"),
  operation("gen.yieldStar"),
]);
const pairKey = (a: IrValueId, b: IrValueId) => (a < b ? a + "/" + b : b + "/" + a);
const maxPathFacts = 64;
type Literal = { kind: CarrierKind; value: null | undefined | boolean | number | string };

function literalOf(op: IrInstr | undefined, definitions: Definitions): Literal | undefined {
  if (op?.kind === "const" && op.value.kind === "null") return { kind: "null", value: null };
  if (op?.kind === "coerce.to_externref") {
    const text = definitions.get(op.value);
    if (text?.kind === "string.const") return { kind: "string", value: text.value };
  }
  if (op?.kind !== "intrinsic" || op.provider) return;
  if (op.id === "js.value.undefined") return { kind: "undefined", value: undefined };
  if (op.args.length !== 1) return;
  const constant = definitions.get(op.args[0]!);
  if (constant?.kind !== "const") return;
  if (op.id === "js.boolean.box" && constant.value.kind === "i32")
    return { kind: "boolean", value: (constant.value.value | 0) !== 0 };
  if (op.id === "js.number.box" && constant.value.kind === "f64")
    return { kind: "number", value: constant.value.value };
}

/** Answers a question about a value from its path's facts first, then from what holds on every path. */
function pathReader(facts: KnownKinds, types: ValueTypes, definitions: Definitions, aliases: Aliases) {
  const root = (value: IrValueId) => {
    for (let depth = 0; depth < 32; depth++) {
      const next = aliases.get(value);
      if (next === undefined || next === value) break;
      value = next;
    }
    return value;
  };
  const kinds = (path: PathState, value: IrValueId) => path.values.get(root(value))?.kinds ?? facts.kindsOf(value);
  const literal = (path: PathState, value: IrValueId) => {
    const key = root(value);
    return path.values.get(key)?.literal ?? literalOf(definitions.get(key), definitions);
  };
  const truth = (path: PathState, value: IrValueId) => {
    const known = literal(path, value);
    return path.values.get(root(value))?.truth ?? (known && Boolean(known.value));
  };
  return { root, eligible: (value: IrValueId) => preparedCarrier(types.get(value)), kinds, literal, truth };
}
type PathReader = ReturnType<typeof pathReader>;

function recordKinds(
  reader: PathReader,
  path: PathState,
  value: IrValueId,
  filter: KindFilter,
  observed?: boolean,
  literal?: Literal,
): void {
  const key = reader.root(value);
  const before = path.values.get(key);
  if (!before && path.values.size >= maxPathFacts) return;
  const kinds = reader.kinds(path, value).filter(filter);
  if (kinds.length)
    path.values.set(key, { kinds, truth: observed ?? before?.truth, literal: literal ?? before?.literal });
}

function recordEquality(path: PathState, left: IrValueId, right: IrValueId, equal: boolean): void {
  const key = pairKey(left, right);
  if (path.equals.size < maxPathFacts || path.equals.has(key)) path.equals.set(key, { left, right, equal });
}

/** `left === right` answered `equal`: each side learns from what `before` knows of the other. */
function learnEquality(
  reader: PathReader,
  before: PathState,
  next: PathState,
  [left, right]: readonly [IrValueId, IrValueId],
  equal: boolean,
): void {
  const { root, eligible, literal } = reader;
  if (!eligible(left) || !eligible(right)) return;
  recordEquality(next, root(left), root(right), equal);
  const learn = (value: IrValueId, other: Literal | undefined) => {
    if (!other) return;
    if (equal) recordKinds(reader, next, value, (kind) => kind === other.kind, Boolean(other.value), other);
    else if (other.kind === "null" || other.kind === "undefined")
      recordKinds(reader, next, value, (kind) => kind !== other.kind);
  };
  learn(left, literal(before, right));
  learn(right, literal(before, left));
  if (!equal && root(left) === root(right)) recordKinds(reader, next, left, (kind) => kind === "number", false);
}

/** A tag test or a truth test answered `yes`. */
function learnTest(reader: PathReader, next: PathState, op: IrInstr, yes: boolean): void {
  const probe = preparedTagProbe(op);
  if (probe && reader.eligible(probe.value))
    recordKinds(reader, next, probe.value, (kind) => (kind === probe.tag) === yes);
  if (op.kind !== "intrinsic" || op.provider || op.id !== "js.value.to_boolean" || op.args.length !== 1) return;
  const value = op.args[0]!;
  const possible: KindFilter = yes ? (kind) => kind !== "undefined" && kind !== "null" : (kind) => kind !== "function";
  if (reader.eligible(value)) recordKinds(reader, next, value, possible, yes);
}

function refinePath(
  reader: PathReader,
  definitions: Definitions,
  before: PathState,
  condition: IrValueId,
  taken: boolean,
): PathState {
  const next = copyPath(before);
  // Decompose bitwise conditions only when both sides are constrained.
  const pending = new Map([[condition, taken]]);
  for (const [id, yes] of pending) {
    const op = definitions.get(id);
    if (!op) continue;
    if (op.kind === "unary" && op.op === "i32.eqz") {
      pending.set(op.rand, !yes);
    } else if (op.kind === "binary" && op.op === (yes ? "i32.and" : "i32.or")) {
      pending.set(op.lhs, yes);
      pending.set(op.rhs, yes);
    } else if (op.kind === "intrinsic" && !op.provider && op.id === "js.value.strict_eq" && op.args.length === 2) {
      learnEquality(reader, before, next, op.args as readonly [IrValueId, IrValueId], yes);
    } else learnTest(reader, next, op, yes);
  }
  return next;
}

function strictEqualOn(reader: PathReader, path: PathState, left: IrValueId, right: IrValueId): boolean | undefined {
  const { root, eligible, kinds, literal, truth } = reader;
  if (!eligible(left) || !eligible(right)) return;
  const known = path.equals.get(pairKey(root(left), root(right)));
  if (known) return known.equal;
  const x = literal(path, left),
    y = literal(path, right);
  if (x && y) return x.value === y.value;
  const a = kinds(path, left),
    b = kinds(path, right);
  if (!a.some((k) => b.includes(k))) return false;
  if (root(left) === root(right) && (!a.includes("number") || truth(path, left) === true)) return true;
  if (a.length !== 1 || b.length !== 1) return;
  if (a[0] === "null" || a[0] === "undefined") return true;
  if (a[0] === "boolean") {
    const l = truth(path, left),
      r = truth(path, right);
    if (l !== undefined && r !== undefined) return l === r;
  }
}

/** The path of `edge` seen from its target: what holds of an argument also holds of the parameter it becomes. */
function pathIntoBlock(
  { root, eligible }: PathReader,
  path: PathState,
  edge: IrBranch,
  parameters: readonly IrValueId[],
): PathState {
  const next = copyPath(path);
  const renamed = new Map<IrValueId, IrValueId[]>();
  for (const [i, parameter] of parameters.entries()) {
    const value = edge.args[i];
    if (value === undefined || !eligible(parameter) || !eligible(value)) continue;
    const key = root(value);
    const before = path.values.get(key);
    if (before && next.values.size < maxPathFacts) next.values.set(parameter, before);
    if (path.equals.size) renamed.set(key, [...(renamed.get(key) ?? []), parameter]);
  }
  for (const { left, right, equal } of path.equals.values()) {
    if (!renamed.has(left) && !renamed.has(right)) continue;
    for (const a of [left, ...(renamed.get(left) ?? [])]) {
      for (const b of [right, ...(renamed.get(right) ?? [])]) {
        if (next.equals.size >= maxPathFacts) return next;
        recordEquality(next, a, b, equal);
      }
    }
  }
  return next;
}

/** Keep in `path` only what `other` also knows. */
function joinPath(path: PathState, other: PathState): PathState {
  for (const [key, a] of path.values) {
    const b = other.values.get(key);
    if (!b) path.values.delete(key);
    else
      path.values.set(key, {
        kinds: unionKinds(a.kinds, b.kinds),
        truth: a.truth === b.truth ? a.truth : undefined,
        literal:
          a.literal && b.literal && a.literal.kind === b.literal.kind && a.literal.value === b.literal.value
            ? a.literal
            : undefined,
      });
  }
  for (const [key, a] of path.equals) if (a.equal !== other.equals.get(key)?.equal) path.equals.delete(key);
  return path;
}

/** Whether every way into a block is an edge of the block graph. */
function entersOnlyByEdges(packed: PackedFunction): boolean {
  const { asyncPlan, funcKind } = packed.fn;
  if (asyncPlan || funcKind === "async" || funcKind === "generator") return false;
  for (const instr of packed.inOrder()) if (ENTERED_OTHERWISE.has(packed.operationOf(instr))) return false;
  return true;
}

/** The targets of edges that go back in `rpo`. This cut includes every cycle. */
function backedgeTargets(fn: IrFunction, rpo: readonly number[]): ReadonlySet<IrBlockId> {
  const positions = new Map(rpo.map((id, i) => [id, i]));
  const targets = new Set<IrBlockId>();
  for (const id of rpo)
    forEachBranch(fn.blocks[id]!.terminator, (edge) => {
      if ((positions.get(edge.target) ?? -1) <= positions.get(id)!) targets.add(edge.target);
    });
  return targets;
}

// A path fact describes an evaluated SSA snapshot. Effects can change fields
// or future reads, but cannot change that value or strict equality on it.
function preparedPath(
  packed: PackedFunction,
  facts: KnownKinds,
  types: ValueTypes,
  definitions: Definitions,
  aliases: Aliases,
): (block: IrBlockId) => PreparedPath {
  const reader = pathReader(facts, types, definitions, aliases);
  const scope = (path: PathState): PreparedPath => ({
    kindsOf: (value) => reader.kinds(path, value),
    truthOf: (value) => reader.truth(path, value),
    branch: (condition, taken) => scope(refinePath(reader, definitions, path, condition, taken)),
    strictEqual: (left, right) => strictEqualOn(reader, path, left, right),
  });
  const { fn } = packed;
  const initial = scope(emptyPath());
  if (fn.blocks.length < 2 || !entersOnlyByEdges(packed)) return () => initial;
  const { rpo } = dominanceOf(fn);
  const cut = backedgeTargets(fn, rpo);
  const incoming = new Map<IrBlockId, PathState>();
  const blockScopes = new Map<IrBlockId, PreparedPath>();
  for (const id of rpo) {
    const block = fn.blocks[id]!;
    // At a cut destination use no path facts, even if an earlier
    // predecessor also proves the condition.
    const entry = cut.has(block.id) ? emptyPath() : (incoming.get(block.id) ?? emptyPath());
    blockScopes.set(block.id, scope(entry));
    forEachBranch(block.terminator, (edge, condition, taken) => {
      if (cut.has(edge.target)) return;
      const path = condition === undefined ? entry : refinePath(reader, definitions, entry, condition, taken!);
      const next = pathIntoBlock(reader, path, edge, fn.blocks[edge.target]!.blockArgs);
      const prior = incoming.get(edge.target);
      incoming.set(edge.target, prior ? joinPath(next, prior) : next);
    });
  }
  return (block) => blockScopes.get(block) ?? initial;
}

const preparedTrackedValue = (type: IrType | null | undefined) =>
  preparedCarrier(type) || type?.kind === "string" || type?.kind === "closure" || type?.kind === "callable";

function preparedValueFact(i: IrInstr, definitions: Definitions): Fact | undefined {
  if (!preparedTrackedValue(i.resultType)) return;
  if (i.kind === "string.const") {
    const length = i.value.length;
    return { kinds: ["string"], bounds: { min: length, max: length } };
  }
  if (i.kind === "closure.new" && !i.hostOneShot && !i.domCallbackAuthority) return onlyKind.function;
  if (i.kind === "const" && i.value.kind === "null") return onlyKind.null;
  if (i.kind !== "intrinsic" || i.provider) return;
  if (i.id === "js.boolean.box") return onlyKind.boolean;
  if (i.id === "js.value.undefined") return onlyKind.undefined;
  if (i.id === "js.number.box") {
    const value = definitions.get(i.args[0]!);
    const n = value?.kind === "const" && value.value.kind === "f64" ? value.value.value : undefined;
    return n !== undefined && Number.isFinite(n) ? { kinds: ["number"], bounds: { min: n, max: n } } : onlyKind.number;
  }
}

export interface PreparedValues extends KnownKinds {
  readonly definitions: Definitions;
  readonly fn: IrFunction;
  readonly types: ValueTypes;
  /** What is known on the way to each block of `packed`, which is the function as it was. */
  readonly pathsOf: (packed: PackedFunction) => ReturnType<typeof preparedPath>;
}

/** Solve kinds and bounds on the legalized Prepared IR. Only nominal unit references
 * authenticate call targets. Slot and value joins use the same fixed point.
 * `visit` gets the values of one function at a time: the types and definitions
 * of all functions together outweigh the graph, so none outlives its use. */
export function mapPreparedValues<T>(functions: readonly IrFunction[], visit: (values: PreparedValues) => T): T[] {
  const graph = kindGraph(KIND_ORDER);
  let next = 0;
  const bodies = functions.map((fn) => {
    const offset = next;
    next += fn.valueCount + 1;
    const returned =
      fn.resultTypes.length === 1 &&
      preparedTrackedValue(fn.resultTypes[0]) &&
      !fn.asyncPlan &&
      fn.funcKind !== "async" &&
      fn.funcKind !== "generator"
        ? offset + fn.valueCount
        : undefined;
    if (returned !== undefined) graph.join(returned);
    return { fn, offset, returned, aliases: new Map<IrValueId, IrValueId>() };
  });
  const targets = new Map<IrFunction["unitId"], (typeof bodies)[number] | undefined>();
  const returnedArguments = preparedReturnedArguments(functions);
  for (const body of bodies) targets.set(body.fn.unitId, targets.has(body.fn.unitId) ? undefined : body);
  const directReturn: PreparedFlow["directReturn"] = (instr) => {
    if (instr.target.binding.kind !== "unit") return;
    const target = targets.get(instr.target.binding.unitId);
    if (target?.returned === undefined || target.fn.params.length !== instr.args.length) return;
    const position = returnedArguments.get(target.fn);
    return { returned: target.returned, argument: position === undefined ? undefined : instr.args[position] };
  };
  for (const { fn, offset, returned, aliases } of bodies) {
    const prepared = { directReturn, aliases, fresh: () => next++ };
    addKindFlow(graph, { fn, types: irValueTypes(fn), definitions: definitionsOf(fn), offset, returned, prepared });
  }
  const lookup = graph.solve();
  return bodies.map(({ fn, offset, aliases }) => {
    const facts = lookup(offset);
    const types = irValueTypes(fn);
    const definitions = definitionsOf(fn);
    return visit({
      fn,
      types,
      definitions,
      ...facts,
      pathsOf: (packed) => preparedPath(packed, facts, types, definitions, aliases),
    });
  });
}

/**
 * Puts something else in the place of `instr`: adds that to `out` and answers yes. A no keeps the instruction. `scope`
 * knows the kinds as they are on the way there. It is asked before the buffers in an instruction, and not for branches.
 */
export type ReplaceOnPath = (instr: number, scope: PreparedPath, out: BufferWriter) => boolean;

/** Changes `packed`, the function of `values`, in place, and answers whether `replace` replaced anything. */
export function rewriteByPath(values: PreparedValues, packed: PackedFunction, replace: ReplaceOnPath): boolean {
  const pathTo = values.pathsOf(packed);
  const rewriting = new PathRewriting(packed, replace);
  for (let block = 0; block < packed.blockCount; block++) {
    const first = rewriting.buffer(packed.blockFirst[block]!, pathTo(asBlockId(block)));
    packed.blockFirst[block] = first;
  }
  return rewriting.changed;
}

class PathRewriting {
  changed = false;

  constructor(
    private readonly packed: PackedFunction,
    private readonly replace: ReplaceOnPath,
  ) {}

  /** Answers the first instruction of the buffer afterwards. */
  buffer(first: number, scope: PreparedPath): number {
    const { packed } = this;
    const out = new BufferWriter(packed);
    for (let instr = first; instr !== NONE; ) {
      const following = packed.next[instr]!;
      if (packed.flagsOf(instr) & Part.isBranch) {
        const condition = packed.operandOf(instr, 0) as IrValueId;
        for (const arm of [0, 1])
          if (packed.bufferOf(instr, arm) !== NONE) this.#nested(instr, arm, scope.branch(condition, arm === 0));
        out.add(instr);
      } else if (this.replace(instr, scope, out)) this.changed = true;
      else {
        for (let place = 0; place < packed.bufferCount[instr]!; place++) this.#nested(instr, place, scope);
        out.add(instr);
      }
      instr = following;
    }
    return out.first;
  }

  #nested(instr: number, place: number, scope: PreparedPath): void {
    const first = this.buffer(this.packed.bufferOf(instr, place), scope);
    this.packed.firsts[this.packed.buffers[instr]! + place] = first;
  }
}
