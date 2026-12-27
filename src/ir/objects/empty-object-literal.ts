// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The two selector arms for an empty object literal `{}`. Each requires the
 * literal to initialize an un-annotated identifier binding and classifies every
 * reference to that binding:
 *
 *   - #4471 INERT: no reference at all. The literal lowers to a zero-field
 *     `object.new`.
 *   - #7128 S1 OPEN CARRIER: every reference is a U1 define or a U2 read (see
 *     `isOpenCarrierUse`). The literal lowers to legacy's open-hash `$Object`
 *     (`__new_plain_object`, raw externref), which a define can extend and a
 *     later `o.k` can read; an IR `object.new` could serve neither.
 */

import { ts } from "../../ts-api.js";
import { OBJECT_PROTOTYPE_KEYS } from "../program/builtin-prototype-keys.js";

/** An empty object value in either spelling. */
export type EmptyObjectExpression = ts.ObjectLiteralExpression | ts.NewExpression;

/**
 * Where an admitted empty object value lives: #7128's function-local binding
 * holds the raw externref, #7280's dynamic-home script slot holds it boxed onto
 * the dynamic carrier.
 */
export type OpenCarrierHome = "binding" | "dynamic-home";

const inKeysByUnit = new WeakMap<ts.Node, boolean>();

/**
 * Every `in` under the enclosing unit of `expr` (its function, or the source
 * file for `<module-init>`), nested functions included, has a string-literal
 * key that `%Object.prototype%` does not own: an own-key probe, which the
 * native `in` answers for a fresh open `$Object` exactly as legacy does. The
 * IR's native `in` (`__extern_has`) does not reach that object's implicit
 * `%Object.prototype%` terminal, while legacy's fixed-name helper answers it
 * for exactly the receivers it knows to be one (#7142 review). Read wherever
 * the IR builds such an object: the #7280 carrier, `Object.create`'s result.
 */
export function unitInKeysAreOwnOnly(expr: ts.Node): boolean {
  let unit: ts.Node = expr.getSourceFile();
  for (let node: ts.Node | undefined = expr.parent; node; node = node.parent) {
    if (ts.isFunctionLike(node)) {
      unit = node;
      break;
    }
  }
  let answer = inKeysByUnit.get(unit);
  if (answer === undefined) {
    answer = true;
    const visit = (node: ts.Node): void => {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.InKeyword &&
        !(ts.isStringLiteral(node.left) && !OBJECT_PROTOTYPE_KEYS.has(node.left.text))
      ) {
        answer = false;
      }
      if (answer) ts.forEachChild(node, visit);
    };
    ts.forEachChild(unit, visit);
    inKeysByUnit.set(unit, answer);
  }
  return answer;
}
