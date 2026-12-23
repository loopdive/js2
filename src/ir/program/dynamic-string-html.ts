// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { STRING_HTML_METHODS, type StringHtmlMethod } from "../../runtime/contracts/native-realm-catalog.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { carried } from "./dynamic-value-types.js";
import { argumentString } from "./string-operands.js";

/**
 * (#8588) §B.2.2.2.1 CreateHTML of the String.prototype HTML method `name`, after its RequireObjectCoercible: the
 * receiver's ToString, then, for a method with an attribute, ToString of the argument with each `"` escaped
 * (`js.object.string-escape-quote`), joined between the tag's literal parts.
 */
export function createHtml(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: StringHtmlMethod,
  result: IrValueId,
): IrInstr[] {
  const { tag, attribute } = STRING_HTML_METHODS[name];
  const { instr, receiver, args } = call;
  const body: IrInstr[] = [];
  const literal = (text: string): IrValueId => {
    const id = b.fresh();
    body.push(b.text(text, id));
    return id;
  };
  const join = (left: IrValueId, right: IrValueId): IrValueId => {
    const id = b.fresh();
    body.push(b.concat(left, right, id));
    return id;
  };
  const content = b.fresh();
  body.push(...b.stringOf(instr, receiver, content));
  let start = literal(`<${tag}`);
  if (attribute !== undefined) {
    const [value, escaped, text] = [b.fresh(), b.fresh(), b.fresh()];
    body.push(
      ...argumentString(b, instr, args[0], value),
      realmCall("js.object.string-escape-quote", [value], escaped),
      b.intrinsic(instr, "js.value.as_string", [escaped], text),
    );
    start = join(join(join(start, literal(` ${attribute}="`)), text), literal(`"`));
  }
  const html = join(join(join(start, literal(">")), content), literal(`</${tag}>`));
  body.push(carried(html, result));
  return body;
}
