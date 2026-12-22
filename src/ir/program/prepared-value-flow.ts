// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { dominanceOf } from "../analysis/dominance.js";
import { preparedCallEffects } from "../analysis/prepared-call-effects.js";
import { slotSsaOf, type SlotDef } from "../analysis/slot-ssa.js";
import { irValueTypes } from "../analysis/value-types.js";
import type { IntrinsicId } from "../core/intrinsics.js";
import {
  forEachInstrDeep,
  forEachNestedBuffer,
  type IrBlockId,
  type IrBranch,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { isArrayLiteralCall } from "./dynamic-realm-calls.js";
import { carrierKindOf, KIND_ORDER, TYPEOF_NAME, type CarrierKind } from "./dynamic-value-kinds.js";
import { functionValueOperand } from "./function-value-projection.js";
import type { typeofComparisons } from "./typeof-comparisons.js";

type Kinds = readonly CarrierKind[];
type KindFilter = (kind: CarrierKind) => boolean;
/** Bounds for finite Number values or the UTF-16 length of a string. */
type Bounds = { readonly min: number; readonly max: number };
type Fact = { readonly kinds: Kinds; readonly bounds?: Bounds };
type Flow = { readonly target: number; readonly accepts?: KindFilter };

function kindGraph(admitted: Kinds) {
  const known = new Map<number, Fact>();
  const joins = new Set<number>();
  const outgoing = new Map<number, Flow[]>();
  return {
    seed: (value: number, kinds: Kinds, bounds?: Bounds) => known.set(value, { kinds, bounds }),
    join: (value: number) => joins.add(value),
    edge(source: number, target: number, accepts?: KindFilter) {
      const uses = outgoing.get(source) ?? [];
      uses.push({ target, accepts });
      outgoing.set(source, uses);
    },
    solve() {
      // Only joins and analyzed calls start at bottom. Unknown entry parameters,
      // loads and call results contribute the full domain. Backedges (including
      // recursive calls) widen until the reachable kind sets converge.
      const pending = new Set([...outgoing.keys()].filter((value) => !joins.has(value) || known.has(value)));
      for (const value of pending) {
        pending.delete(value);
        const source = known.get(value) ?? { kinds: admitted };
        for (const { target, accepts } of outgoing.get(value) ?? []) {
          const incoming = accepts ? source.kinds.filter(accepts) : source.kinds;
          if (!incoming.length) continue;
          const previous = known.get(target);
          let kinds = previous?.kinds ?? incoming;
          if (previous && incoming.some((kind) => !kinds.includes(kind))) {
            kinds = KIND_ORDER.filter((kind) => previous.kinds.includes(kind) || incoming.includes(kind));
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
          known.set(target, { kinds, bounds });
          if (outgoing.has(target)) pending.add(target);
        }
      }
      return (offset: number): KnownKinds => {
        const learned = new Map<IrValueId, Kinds>();
        return {
          kindsOf: (value) => learned.get(value) ?? known.get(offset + value)?.kinds ?? admitted,
          learn: (value, kinds) => learned.set(value, kinds),
          boundsOf: (value) => (learned.has(value) ? undefined : known.get(offset + value)?.bounds),
        };
      };
    },
  };
}

function addKindFlow(
  graph: ReturnType<typeof kindGraph>,
  fn: IrFunction,
  types: ReturnType<typeof irValueTypes>,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
  admitted: Kinds,
  comparisons: ReturnType<typeof typeofComparisons>["comparisons"] | undefined,
  offset: number,
  returned?: number,
  prepared?: {
    readonly directReturn: (
      instr: Extract<IrInstr, { kind: "call" }>,
    ) => { readonly returned?: number; readonly argument?: IrValueId } | undefined;
    readonly fresh: () => number;
    readonly aliases: Map<IrValueId, IrValueId>;
  },
): void {
  const carrier = prepared ? preparedTrackedValue : (type: IrType | null | undefined) => type?.kind === "dynamic";
  const connect = (value: IrValueId, target: number, condition?: IrValueId, taken = true) => {
    let accepts: KindFilter | undefined;
    if (condition !== undefined) {
      const comparison = comparisons?.get(condition);
      const probe = definitions.get(condition);
      if (comparison?.operand === value) {
        accepts = (kind) => (TYPEOF_NAME[kind] === comparison.literal) === (taken !== comparison.negate);
      } else if (prepared && probe && probe.kind !== "tag.test") {
        const test = preparedTagProbe(probe);
        if (test?.value === value && (probe.kind === "intrinsic" || preparedCarrier(types.get(value))))
          accepts = (kind) => (kind === test.tag) === taken;
      } else if (probe?.kind === "tag.test" && probe.value === value) {
        const tag =
          probe.tagId === JS_TAG_IDS.Null ? "null" : probe.tagId === JS_TAG_IDS.Undefined ? "undefined" : undefined;
        if (tag !== undefined) accepts = (kind) => (kind === tag) === taken;
      }
    }
    graph.edge(offset + value, target, accepts);
  };
  const flow = !fn.asyncPlan;
  const returnValue = (value: IrValueId | null | undefined) => {
    if (returned === undefined) return;
    if (value === null || value === undefined || !carrier(types.get(value))) graph.seed(returned, admitted);
    else connect(value, returned);
  };
  const slots = prepared && fn.slots?.length ? slotSsaOf(fn, { cfg: true })?.reaching : undefined;
  if (prepared && slots) {
    const pending = fn.blocks.map((block) => block.instrs);
    for (const buffer of pending) {
      const writes = new Set<IrInstr>();
      for (const op of buffer) {
        if (op.kind === "slot.write") writes.add(op);
        if (op.kind === "slot.read") {
          const reaching = slots.get(op.result!);
          // A unique dominating write in this straight-line buffer belongs
          // to this execution of the buffer, including inside a loop.
          if (
            reaching?.kind === "write" &&
            writes.has(reaching.write) &&
            preparedCarrier(op.resultType) &&
            preparedCarrier(types.get(reaching.write.value))
          ) {
            prepared.aliases.set(op.result!, reaching.write.value);
          }
        }
        forEachNestedBuffer(op, (child) => pending.push(child));
      }
    }
  }
  const slotNodes = new Map<SlotDef, number>();
  const slotMerges = new Map<number, readonly SlotDef[]>();
  const slotSource = (def: SlotDef): number => {
    if (def.kind === "write") return offset + def.write.value;
    const existing = slotNodes.get(def);
    if (existing !== undefined) return existing;
    const node = prepared!.fresh();
    slotNodes.set(def, node);
    if (def.kind === "merge") {
      graph.join(node);
      slotMerges.set(node, def.inputs);
    }
    return node;
  };
  for (const block of fn.blocks) {
    for (const root of block.instrs)
      forEachInstrDeep(root, (i) => {
        const projected = functionValueOperand(i);
        const fact = prepared ? preparedValueFact(i, definitions) : undefined;
        const kind = prepared
          ? undefined
          : i.kind === "box" && i.toType.kind === "dynamic"
            ? carrierKindOf(i.value, types, definitions, i.toType.tag)
            : projected !== undefined
              ? carrierKindOf(projected, types, definitions)
              : i.kind === "global.get" || isArrayLiteralCall(i) || i.kind === "dyn.global_object"
                ? carrierKindOf(i.result!, types, definitions)
                : i.kind === "dyn.undefined"
                  ? "undefined"
                  : undefined;
        if (fact && i.result !== null) graph.seed(offset + i.result!, fact.kinds, fact.bounds);
        else if (kind && kind !== "dynamic") graph.seed(offset + i.result!, [kind]);
        if (i.kind === "early.return") returnValue(i.value);
        if (i.kind === "raw.wasm" && returned !== undefined) graph.seed(returned, admitted);
        if (!flow || i.result === null || !carrier(i.resultType)) return;
        const result = offset + i.result;
        const alias = (value: IrValueId) => {
          if (prepared && preparedCarrier(i.resultType) && preparedCarrier(types.get(value))) {
            prepared.aliases.set(i.result!, prepared.aliases.get(value) ?? value);
          }
        };
        if (i.kind === "if") {
          graph.join(result);
          connect(i.thenValue, result, i.cond);
          connect(i.elseValue, result, i.cond, false);
        } else if (i.kind === "select") {
          graph.join(result);
          connect(i.whenTrue, result, i.condition);
          connect(i.whenFalse, result, i.condition, false);
        } else if (prepared && i.kind === "coerce.to_externref" && carrier(types.get(i.value))) {
          graph.join(result);
          connect(i.value, result);
          alias(i.value);
        } else if (i.kind === "slot.read") {
          const reaching = slots?.get(i.result);
          if (reaching) {
            graph.join(result);
            graph.edge(slotSource(reaching), result);
          }
        } else if (i.kind === "call") {
          const callee = prepared?.directReturn(i);
          if (callee?.argument !== undefined && carrier(types.get(callee.argument))) {
            graph.join(result);
            connect(callee.argument, result);
            alias(callee.argument);
          } else if (callee?.returned !== undefined) {
            graph.join(result);
            graph.edge(callee.returned, result);
          }
        }
      });
    if (block.terminator.kind === "return") returnValue(block.terminator.values[0]);
  }
  // Discover newly referenced merges on the same worklist. Tracking their
  // identity first handles cycles without recursing through CFG predecessors.
  for (const [target, inputs] of slotMerges) for (const input of inputs) graph.edge(slotSource(input), target);

  if (!flow || fn.blocks.length < 2) return;
  const blocks = new Map(fn.blocks.slice(1).map((block) => [block.id, block]));
  for (const block of blocks.values())
    block.blockArgs.forEach((value, index) => {
      if (carrier(block.blockArgTypes[index])) graph.join(offset + value);
    });
  for (const { terminator } of fn.blocks) {
    const branch = (edge: IrBranch, condition?: IrValueId, taken = true) => {
      const target = blocks.get(edge.target);
      target?.blockArgs.forEach((argument, index) => {
        if (carrier(target.blockArgTypes[index])) connect(edge.args[index]!, offset + argument, condition, taken);
      });
    };
    if (terminator.kind === "br") branch(terminator.branch);
    if (terminator.kind === "br_if") {
      branch(terminator.ifTrue, terminator.condition);
      branch(terminator.ifFalse, terminator.condition, false);
    }
  }
}

export interface KnownKinds {
  readonly kindsOf: (value: IrValueId) => Kinds;
  readonly learn: (value: IrValueId, kinds: Kinds) => void;
  readonly boundsOf: (value: IrValueId) => Bounds | undefined;
}

/** The local form for individual or compiler-created bodies outside a source batch. */
export function knownKinds(
  fn: IrFunction,
  types: ReturnType<typeof irValueTypes>,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
  admitted: Kinds,
  comparisons?: ReturnType<typeof typeofComparisons>["comparisons"],
): KnownKinds {
  const graph = kindGraph(admitted);
  addKindFlow(graph, fn, types, definitions, admitted, comparisons, 0);
  return graph.solve()(0);
}

export function valueDefinitions(fn: IrFunction): Map<IrValueId, IrInstr> {
  const definitions = new Map<IrValueId, IrInstr>();
  for (const block of fn.blocks)
    for (const root of block.instrs)
      forEachInstrDeep(root, (i) => {
        if (i.result !== null && i.result !== undefined) definitions.set(i.result, i);
      });
  return definitions;
}

export const preparedCarrier = (type: IrType | null | undefined) =>
  type?.kind === "val" && type.val.kind === "externref" && !type.typeRef;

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

interface PreparedPath {
  branch(condition: IrValueId, taken: boolean): PreparedPath;
  kindsOf(value: IrValueId): Kinds;
  truthOf(value: IrValueId): boolean | undefined;
  strictEqual(left: IrValueId, right: IrValueId): boolean | undefined;
}

type PathFact = { kinds: Kinds; truth?: boolean; literal?: Literal };
type Equality = { left: IrValueId; right: IrValueId; equal: boolean };
type PathState = { values: Map<IrValueId, PathFact>; equals: Map<string, Equality> };
const emptyPath = (): PathState => ({ values: new Map(), equals: new Map() });
const pairKey = (a: IrValueId, b: IrValueId) => (a < b ? a + "/" + b : b + "/" + a);
const maxPathFacts = 64;
type Literal = { kind: CarrierKind; value: null | undefined | boolean | number | string };

// A path fact describes an evaluated SSA snapshot. Effects can change fields
// or future reads, but cannot change that value or strict equality on it.
function preparedPath(
  fn: IrFunction,
  facts: KnownKinds,
  types: ReturnType<typeof irValueTypes>,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
  aliases: ReadonlyMap<IrValueId, IrValueId>,
): (block: IrBlockId) => PreparedPath {
  const root = (value: IrValueId) => {
    for (let depth = 0; depth < 32; depth++) {
      const next = aliases.get(value);
      if (next === undefined || next === value) break;
      value = next;
    }
    return value;
  };
  const literalOf = (value: IrValueId): Literal | undefined => {
    const op = definitions.get(root(value));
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
  };
  const eligible = (value: IrValueId) => preparedCarrier(types.get(value));
  const kinds = (local: PathState, value: IrValueId) => local.values.get(root(value))?.kinds ?? facts.kindsOf(value);
  const literalOnPath = (local: PathState, value: IrValueId) =>
    local.values.get(root(value))?.literal ?? literalOf(value);
  const truth = (local: PathState, value: IrValueId) => {
    const literal = literalOnPath(local, value);
    return local.values.get(root(value))?.truth ?? (literal && Boolean(literal.value));
  };
  const record = (local: PathState, value: IrValueId, filter: KindFilter, observed?: boolean, literal?: Literal) => {
    const key = root(value);
    const before = local.values.get(key);
    if (!before && local.values.size >= maxPathFacts) return;
    const held = (before?.kinds ?? facts.kindsOf(value)).filter(filter);
    if (held.length)
      local.values.set(key, { kinds: held, truth: observed ?? before?.truth, literal: literal ?? before?.literal });
  };
  const equality = (local: PathState, left: IrValueId, right: IrValueId, equal: boolean) => {
    const key = pairKey(left, right);
    if (local.equals.size < maxPathFacts || local.equals.has(key)) local.equals.set(key, { left, right, equal });
  };
  const refine = (local: PathState, condition: IrValueId, taken: boolean): PathState => {
    const next = { values: new Map(local.values), equals: new Map(local.equals) };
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
        const [left, right] = op.args as readonly [IrValueId, IrValueId];
        if (!eligible(left) || !eligible(right)) continue;
        equality(next, root(left), root(right), yes);
        const narrow = (value: IrValueId, literal: Literal | undefined) => {
          if (literal && (yes || literal.kind === "null" || literal.kind === "undefined"))
            record(
              next,
              value,
              (kind) => (kind === literal.kind) === yes,
              yes ? Boolean(literal.value) : undefined,
              yes ? literal : undefined,
            );
        };
        narrow(left, literalOnPath(local, right));
        narrow(right, literalOnPath(local, left));
        if (!yes && root(left) === root(right)) record(next, left, (kind) => kind === "number", false);
      } else {
        const probe = preparedTagProbe(op);
        if (probe && eligible(probe.value)) record(next, probe.value, (kind) => (kind === probe.tag) === yes);
        if (
          op.kind === "intrinsic" &&
          !op.provider &&
          op.id === "js.value.to_boolean" &&
          op.args.length === 1 &&
          eligible(op.args[0]!)
        )
          record(
            next,
            op.args[0]!,
            (kind) => (yes ? kind !== "undefined" && kind !== "null" : kind !== "function"),
            yes,
          );
      }
    }
    return next;
  };
  const scope = (local: PathState): PreparedPath => ({
    kindsOf: (value) => kinds(local, value),
    truthOf: (value) => truth(local, value),
    branch: (condition, taken) => scope(refine(local, condition, taken)),
    strictEqual(left, right) {
      if (!eligible(left) || !eligible(right)) return;
      const known = local.equals.get(pairKey(root(left), root(right)));
      if (known) return known.equal;
      const x = literalOnPath(local, left),
        y = literalOnPath(local, right);
      if (x && y) return x.value === y.value;
      const a = kinds(local, left),
        b = kinds(local, right);
      if (!a.some((k) => b.includes(k))) return false;
      if (root(left) === root(right) && (!a.includes("number") || truth(local, left) === true)) return true;
      if (a.length !== 1 || b.length !== 1) return;
      if (a[0] === "null" || a[0] === "undefined") return true;
      if (a[0] === "boolean") {
        const l = truth(local, left),
          r = truth(local, right);
        if (l !== undefined && r !== undefined) return l === r;
      }
    },
  });
  const initial = scope(emptyPath());
  if (fn.blocks.length < 2 || fn.asyncPlan || fn.funcKind === "async" || fn.funcKind === "generator")
    return () => initial;
  for (const op of definitions.values()) {
    if (op.kind === "await" || op.kind === "gen.yield" || op.kind === "gen.yieldStar") return () => initial;
  }
  let opaque = false;
  for (const block of fn.blocks)
    for (const op of block.instrs)
      forEachInstrDeep(op, (i) => {
        if (i.kind === "try" || i.kind === "raw.wasm") opaque = true;
      });
  if (opaque) return () => initial;
  const { rpo } = dominanceOf(fn);
  const positions = new Map(rpo.map((id, i) => [id, i]));
  const incoming = new Map<IrBlockId, PathState>();
  const blocked = new Set<IrBlockId>();
  const blockScopes = new Map<IrBlockId, PreparedPath>();
  // The RPO cut includes every cycle. At a cut destination use no path
  // facts, even if an earlier predecessor also proves the condition.
  const edges = (id: number, visit: (edge: IrBranch, condition?: IrValueId, taken?: boolean) => void) => {
    const term = fn.blocks[id]!.terminator;
    if (term.kind === "br") visit(term.branch);
    if (term.kind === "br_if") {
      visit(term.ifTrue, term.condition, true);
      visit(term.ifFalse, term.condition, false);
    }
  };
  for (const id of rpo)
    edges(id, (edge) => {
      if ((positions.get(edge.target) ?? -1) <= positions.get(id)!) blocked.add(edge.target);
    });
  for (const id of rpo) {
    const block = fn.blocks[id]!;
    const entry = blocked.has(block.id) ? emptyPath() : (incoming.get(block.id) ?? emptyPath());
    blockScopes.set(block.id, scope(entry));
    edges(id, (edge, condition, taken) => {
      if (blocked.has(edge.target)) return;
      const path = condition === undefined ? entry : refine(entry, condition, taken!);
      const next = { values: new Map(path.values), equals: new Map(path.equals) };
      const mapped = new Map<IrValueId, IrValueId[]>();
      for (const [i, arg] of fn.blocks[edge.target]!.blockArgs.entries()) {
        const value = edge.args[i];
        if (value === undefined || !eligible(arg) || !eligible(value)) continue;
        const before = path.values.get(root(value));
        if (before && next.values.size < maxPathFacts) next.values.set(arg, before);
        if (path.equals.size) {
          const key = root(value),
            args = mapped.get(key) ?? [];
          args.push(arg);
          mapped.set(key, args);
        }
      }
      translated: for (const { left, right, equal } of path.equals.values()) {
        if (!mapped.has(left) && !mapped.has(right)) continue;
        for (const a of [left, ...(mapped.get(left) ?? [])]) {
          for (const b of [right, ...(mapped.get(right) ?? [])]) {
            if (next.equals.size >= maxPathFacts) break translated;
            equality(next, a, b, equal);
          }
        }
      }
      const prior = incoming.get(edge.target);
      if (!prior) incoming.set(edge.target, next);
      else {
        for (const [key, a] of next.values) {
          const b = prior.values.get(key);
          if (!b) next.values.delete(key);
          else
            next.values.set(key, {
              kinds: KIND_ORDER.filter((kind) => a.kinds.includes(kind) || b.kinds.includes(kind)),
              truth: a.truth === b.truth ? a.truth : undefined,
              literal:
                a.literal && b.literal && a.literal.kind === b.literal.kind && a.literal.value === b.literal.value
                  ? a.literal
                  : undefined,
            });
        }
        for (const [key, a] of next.equals) if (a.equal !== prior.equals.get(key)?.equal) next.equals.delete(key);
        incoming.set(edge.target, next);
      }
    });
  }
  return (block) => blockScopes.get(block) ?? initial;
}

const preparedTrackedValue = (type: IrType | null | undefined) =>
  preparedCarrier(type) || type?.kind === "string" || type?.kind === "closure" || type?.kind === "callable";

function preparedValueFact(i: IrInstr, definitions: ReadonlyMap<IrValueId, IrInstr>): Fact | undefined {
  if (!preparedTrackedValue(i.resultType)) return;
  if (i.kind === "string.const") {
    const length = i.value.length;
    return { kinds: ["string"], bounds: { min: length, max: length } };
  }
  if (i.kind === "closure.new" && !i.hostOneShot && !i.domCallbackAuthority) return { kinds: ["function"] };
  if (i.kind === "const" && i.value.kind === "null") return { kinds: ["null"] };
  if (i.kind !== "intrinsic" || i.provider) return;
  if (i.id === "js.boolean.box") return { kinds: ["boolean"] };
  if (i.id === "js.value.undefined") return { kinds: ["undefined"] };
  if (i.id === "js.number.box") {
    const value = definitions.get(i.args[0]!);
    const n = value?.kind === "const" && value.value.kind === "f64" ? value.value.value : undefined;
    return { kinds: ["number"], bounds: n !== undefined && Number.isFinite(n) ? { min: n, max: n } : undefined };
  }
}

/** Solve kinds and bounds on the legalized Prepared IR. Only nominal unit references
 * authenticate call targets. Slot and value joins use the same fixed point. */
export function analyzePreparedValues(functions: readonly IrFunction[]) {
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
    return {
      fn,
      offset,
      returned,
      aliases: new Map<IrValueId, IrValueId>(),
      types: irValueTypes(fn),
      definitions: valueDefinitions(fn),
    };
  });
  const targets = new Map<IrFunction["unitId"], (typeof bodies)[number] | undefined>();
  const typesOf = new Map(bodies.map(({ fn, types }) => [fn, types]));
  const effects = preparedCallEffects(functions, (fn) => typesOf.get(fn)!);
  for (const body of bodies) targets.set(body.fn.unitId, targets.has(body.fn.unitId) ? undefined : body);
  for (const { fn, offset, returned, aliases, types, definitions } of bodies) {
    const result = (instr: Extract<IrInstr, { kind: "call" }>) => {
      if (instr.target.binding.kind !== "unit") return;
      const target = targets.get(instr.target.binding.unitId);
      if (target?.returned === undefined || target.fn.params.length !== instr.args.length) return;
      const position = effects.get(target.fn)?.returnsArgument;
      return { returned: target.returned, argument: position === undefined ? undefined : instr.args[position] };
    };
    addKindFlow(graph, fn, types, definitions, KIND_ORDER, undefined, offset, returned, {
      directReturn: result,
      aliases,
      fresh: () => next++,
    });
  }
  const lookup = graph.solve();
  return bodies.map(({ fn, offset, types, definitions, aliases }) => {
    const facts = lookup(offset);
    return { fn, types, ...facts, path: preparedPath(fn, facts, types, definitions, aliases) };
  });
}
