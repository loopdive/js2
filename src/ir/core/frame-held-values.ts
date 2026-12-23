// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8595) The derived helpers of a suspending body where the frame's fields hold another form of their values
// (`frame-forms.ts`): a helper takes and answers the field's form, and works on the value itself. The view is no
// value of the language and the way back cannot fail, so neither conversion can be observed.
import type { IrFunction, IrInstr, IrValueId } from "./nodes.js";
import { irTypeEquals, type IrType } from "./types.js";

/** `helper`, a straight-line function whose values are numbered below `helper.valueCount`, over the fields' types. */
export function overFrameFields(helper: IrFunction, fieldType: (type: IrType) => IrType): IrFunction {
  let valueCount = helper.valueCount;
  const fieldOf = (type: IrType): IrType | undefined => {
    const field = fieldType(type);
    return irTypeEquals(field, type) ? undefined : field;
  };
  const instrs: IrInstr[] = [];
  const params = helper.params.map((param) => {
    const field = fieldOf(param.type);
    if (!field) return param;
    const view = valueCount++ as IrValueId;
    instrs.push({ kind: "coerce.from_externref", value: view, result: param.value, resultType: param.type });
    return { ...param, value: view, type: field };
  });
  const [block] = helper.blocks as [IrFunction["blocks"][number]];
  instrs.push(...block.instrs);
  const [resultType] = helper.resultTypes;
  const answer = resultType && fieldOf(resultType);
  if (!answer) return { ...helper, params, valueCount, blocks: [{ ...block, instrs }] };
  const result = valueCount++ as IrValueId;
  const [value] = (block.terminator as Extract<typeof block.terminator, { kind: "return" }>).values as [IrValueId];
  instrs.push({ kind: "coerce.to_externref", value, frameView: true, result, resultType: answer });
  return {
    ...helper,
    params,
    resultTypes: [answer],
    valueCount,
    blocks: [{ ...block, instrs, terminator: { kind: "return", values: [result] } }],
  };
}
