// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7686) The carrier join of the two lowered arms of a conditional, or (#8434) of `&&`, `||` and `??`, on the
 * Prepared dynamic lane: every arm not already on the carrier boxes into it inside its own branch buffer, so only the
 * selected arm runs its box (#1820).
 */
import type { IrFunctionBuilder } from "../builder.js";
import type { SlotStorage } from "../classes/sealed-shapes.js";
import { fromContent, intoContent } from "../classes/sealed-values.js";
import { asVal, irDynamic, irTypeEquals, irVal } from "../core/types.js";
import { onPreparedDynamicLane, type LaneResolver } from "../functions/function-object-lowering.js";
import type { IrInstr, IrType, IrValueId } from "../nodes.js";

/**
 * One lowered arm: its branch buffer, its value, and the box of a typed value onto the carrier (null: none). The box is
 * the front end's one carrier boundary for a stored value, so (#7909) a closure arm boxes as its function value.
 */
export interface ConditionalArm {
  readonly body: IrInstr[];
  readonly value: IrValueId;
  readonly box: (value: IrValueId) => IrValueId | null;
}

/**
 * Whether arms of these types join on the carrier, on the Prepared dynamic lane: where no single representation holds
 * both, and (#8434) where one is a raw `externref`, an object the realm just made (`{ v: 1 }`), since a join of two such
 * arms has no definition that says what it holds.
 */
export function joinsOnCarrier(resolver: LaneResolver, whenTrue: IrType, whenFalse: IrType): boolean {
  if (!onPreparedDynamicLane(resolver)) return false;
  const [a, b] = [asVal(whenTrue)?.kind, asVal(whenFalse)?.kind];
  if (a === "externref" || b === "externref") return true;
  return !irTypeEquals(whenTrue, whenFalse) && (a === undefined || a !== b);
}

/**
 * The hint for an arm of a conditional: a Number for the first, for the second the first one's type, so that both land
 * on the same carrier (as `lowerNullish` does). (#10076) An i32 hint would ask for the truth of the second arm only.
 */
export const armHint = (whenTrue: IrType | undefined): IrType =>
  whenTrue === undefined ? irVal({ kind: "f64" }) : asVal(whenTrue)?.kind === "i32" ? irDynamic() : whenTrue;

/** `arm`'s value on the carrier, its box appended to its own buffer; null when a typed arm has no box. */
export function armOnCarrier(builder: IrFunctionBuilder, arm: ConditionalArm): IrValueId | null {
  if (builder.typeOf(arm.value).kind === "dynamic") return arm.value;
  const boxed: { value: IrValueId | null } = { value: null };
  arm.body.push(...builder.collectBodyInstrs(() => (boxed.value = arm.box(arm.value))));
  return boxed.value;
}

/** The instructions that only the selected arm runs, and its value. */
type JoinedArm = Pick<ConditionalArm, "body" | "value">;

/**
 * The value of the arm that `cond` selects, both of the type `type`. (#9709) Where that is the dynamic value and the
 * facts say that `content` holds the two, they join in that: a number that can be undefined needs no box, and an
 * instance stays known as one.
 */
export function joinArms(
  builder: IrFunctionBuilder,
  cond: IrValueId,
  [whenTrue, whenFalse]: readonly [JoinedArm, JoinedArm],
  type: IrType,
  content?: SlotStorage,
): IrValueId {
  const isHeld = type.kind === "dynamic" && content !== undefined;
  const joined = ({ body, value }: JoinedArm): IrValueId => {
    if (!isHeld) return value;
    let held!: IrValueId;
    body.push(...builder.collectBodyInstrs(() => (held = intoContent(builder, value, content))));
    return held;
  };
  const result = builder.emitIfElse({
    cond,
    thenValue: joined(whenTrue),
    then: whenTrue.body,
    elseValue: joined(whenFalse),
    else: whenFalse.body,
    resultType: isHeld ? content.type : type,
  });
  return isHeld ? fromContent(builder, result, content) : result;
}
