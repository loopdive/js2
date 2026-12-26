// js2: the receiver of the methods of String.prototype.
import {TypeErrorConstructor} from '#packages/ecma262-abstract/intrinsics.js'
import {ToString} from '#packages/ecma262-abstract/ToString.js'

/** ToString of a receiver that is neither undefined nor null. */
export function textOfReceiver(receiver: unknown): string {
  if (receiver === undefined || receiver === null)
    throw new TypeErrorConstructor(`the receiver is ${receiver}, which is no text`)
  return ToString(receiver)
}
