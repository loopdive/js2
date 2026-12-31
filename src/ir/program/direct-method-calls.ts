// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Method reads that can be answered together with their only call, before member reads are grouped. */
import { suspendsFunction } from "../core/node-questions.js";
import { closureMethodArity } from "../core/closure-invocation-callables.js";
import type { IrFunction, IrInstr, IrValueId } from "../core/nodes.js";
import { isOwnPropertyTest, type OwnPropertyTest } from "../core/own-property-tests.js";
import { ownProperty, type Call } from "./builtin-method-algorithms.js";
import { nativeStringMethod } from "./builtin-prototype-keys.js";
import type { CallAnswer } from "./carrier-kind-flow.js";
import { type CollectionFunction, collectionMethodsNamed, withCollectionCallees } from "./direct-collection-calls.js";
import { directStringCalls, type StringCall } from "./direct-string-calls.js";
import { constantKeyOf } from "./dynamic-member-access.js";
import { heldPrototype } from "./dynamic-member-reads.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { uncoerced } from "./dynamic-prototype-methods.js";
import { realmConstructorOf } from "./dynamic-realm-calls.js";
import type { LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";

export interface DirectMethodCalls {
  readonly forwardsOwnTest?: (fn: IrFunction) => boolean;
  /** Whether `value` is the callee of a direct call, whose read {@link expand} has to meet as it is. */
  readonly isCallee: (value: IrValueId) => boolean;
  /** The legalization's expansion, but for what a method answers directly. */
  readonly expand: (instr: IrInstr) => readonly IrInstr[];
  /** What the kind flow needs to know of these calls, before {@link expand} meets the first. */
  readonly answerOf: CallAnswer;
}

type Definitions = ReadonlyMap<IrValueId, IrInstr>;
type Uses = ReadonlyMap<IrValueId, number>;

/**
 * (#10562) Object.prototype.predicate.call(receiver, key). The flow checks writes on all three
 * objects. Changing the link to Function.prototype, source text outside the proof or another
 * realm also rules out folding. A borrowed method hint alone proves none of this.
 */
function ownTest(
  program: LegalizationProgram,
  definitions: Definitions,
  uses: Uses,
  receiver: IrValueId,
  method: IrValueId,
) {
  if (
    !program.keepsOwnPropertyCalls ||
    program.objects.setsPrototypeOf ||
    program.objects.deletes ||
    program.makesRealms
  )
    return;
  const read = definitions.get(method);
  if (read?.kind !== "dyn.member_get" || uses.get(method) !== 2 || (receiver !== method && uses.get(receiver) !== 1))
    return;
  const name = constantKeyOf(definitions, read.key);
  if (!name || !isOwnPropertyTest(name)) return;
  const root = definitions.get(read.recv);
  if (
    root?.kind === "dyn.member_get" &&
    constantKeyOf(definitions, root.key) === "prototype" &&
    realmConstructorOf(root.recv, definitions)?.family === "object" &&
    program.memberIsRealms?.(name) &&
    program.memberIsRealms("call")
  )
    return { name, root: read.recv };
}

/** The proven predicate must be the whole computation, on the two original arguments in order. */
function forwardsOwnTest(fn: IrFunction, definitions: Definitions, skipped: ReadonlySet<IrValueId>, answer: IrValueId) {
  const block = fn.blocks[0]!;
  if (suspendsFunction(fn) || fn.blocks.length !== 1 || fn.params.length !== 2 || block.terminator.kind !== "return")
    return false;
  const call = definitions.get(answer);
  return (
    call?.kind === "call" &&
    block.terminator.values.length === 1 &&
    block.terminator.values[0] === answer &&
    fn.params.every((param, i) => uncoerced(call.args[i + 2]!, definitions) === param.value) &&
    block.instrs.every(
      (i) =>
        i === call ||
        i.kind === "string.const" ||
        (i.kind === "box" && definitions.get(i.value)?.kind === "string.const") ||
        i.kind === "coerce.to_externref" ||
        (i.kind === "dyn.member_get" && skipped.has(i.result!)) ||
        (i.kind === "call" && realmConstructorOf(i.result!, definitions)?.family === "object"),
    )
  );
}

/** Only a closed enumeration or an entire proven forwarding body describes a scalar query. */
export function literalFieldQuery(
  fn: IrFunction,
  program: LegalizationProgram,
  counts: boolean,
  methods: DirectMethodCalls,
): Pick<IrFunction, "literalFieldQuery"> {
  // The Array iteration proof includes the unmodified Object.prototype. Descriptor reads include
  // legacy lookups of the __proto__ getter by a computed name.
  if (counts && program.arrayIterationIsRealms && !program.objects.readsDescriptors && fn.params.length === 1)
    return { literalFieldQuery: "count" };
  return methods.forwardsOwnTest?.(fn) ? { literalFieldQuery: "owns" } : {};
}

export function directMethodCalls(
  b: ObjectStaticBuilders,
  definitions: Map<IrValueId, IrInstr>,
  uses: Uses,
  expand: DirectMethodCalls["expand"],
): DirectMethodCalls {
  const strings = new Map<IrValueId, StringCall>();
  const collections = new Map<IrValueId, readonly CollectionFunction[]>();
  const predicates = new Map<IrValueId, OwnPropertyTest>();
  const skipped = new Set<IrValueId>();
  const pristine = b.program.stringMethodsArePristine === true;
  const stringReads = pristine || heldPrototype(b.program, "string") !== undefined;
  for (const instr of definitions.values()) {
    if (instr.kind !== "call" || closureMethodArity(instr.target.name) === undefined) continue;
    const callee = instr.args[1]!;
    const read = definitions.get(uncoerced(callee, definitions));
    if (read?.kind !== "dyn.member_get" || uses.get(callee) !== 1 || uses.get(read.result!) !== 1) continue;
    if (read.recv !== uncoerced(instr.args[0]!, definitions)) continue;
    const property = constantKeyOf(definitions, read.key);
    if (property === undefined) continue;
    if (property === "call" && instr.args.length === 4) {
      const predicate = ownTest(b.program, definitions, uses, instr.args[0]!, read.recv);
      if (!predicate) continue;
      predicates.set(instr.result!, predicate.name);
      // The realm's Object.prototype is a fixed data property. A shared read still needs its value.
      if (uses.get(predicate.root) === 1) skipped.add(predicate.root);
      skipped.add(read.recv);
      skipped.add(read.result!);
      continue;
    }
    const methods = collectionMethodsNamed(b.program, property);
    if (methods.length > 0) collections.set(read.result!, methods);
    else if (stringReads) {
      const name = nativeStringMethod(property);
      if (name && (pristine || name === "charCodeAt" || name === "codePointAt"))
        strings.set(instr.result!, { read, property, name });
    }
  }

  const other = withCollectionCallees(b, collections, expand, directStringCalls(b, definitions, uses, expand, strings));
  if (!predicates.size) return other;
  const call = (instr: Call, name: OwnPropertyTest) => {
    const [, , receiver, key] = instr.args;
    return ownProperty(b, { instr, receiver: receiver!, args: [key!], detached: true }, name, instr.result!);
  };
  return {
    forwardsOwnTest: (fn) =>
      predicates.size === 1 && forwardsOwnTest(fn, definitions, skipped, predicates.keys().next().value!),
    isCallee: (value) => skipped.has(value) || other.isCallee(value),
    answerOf: (instr, kinds) => (predicates.has(instr.result!) ? ["boolean"] : other.answerOf(instr, kinds)),
    expand: (instr) => {
      if (instr.kind === "dyn.member_get" && skipped.has(instr.result!))
        return [b.unreadAnswer(instr, instr.result!, CARRIER)];
      const name = instr.kind === "call" && predicates.get(instr.result!);
      return name ? call(instr as Call, name) : other.expand(instr);
    },
  };
}
