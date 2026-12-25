// js2: without the search for the formatters of a host and their caches; each package imports the constructor it uses.
import { ErrorConstructor } from "#packages/ecma262-abstract/intrinsics.js";
const apply = Reflect.apply;
const stringRepeat = String.prototype.repeat;
const defineOwn = Object.defineProperty;
export function repeat(s, times) {
	return apply(stringRepeat, s, [times]);
}
export function isLiteralPart(patternPart) {
	return patternPart.type === "literal";
}
/** Defines a property with the attributes of a built-in method. */
export function defineProperty(target, name, { value }) {
	defineOwn(target, name, {
		configurable: true,
		enumerable: false,
		writable: true,
		value
	});
}
export function invariant(condition, message, Err = ErrorConstructor) {
	if (!condition) {
		throw new Err(message);
	}
}

/** Whether one of the ascending ranges `[first, last]` holds a code point. */
export function inRanges(ranges, codePoint) {
  let start = 0
  let end = ranges.length
  while (start < end) {
    const index = (start + end) >>> 1
    const range = ranges[index]
    if (codePoint < range[0]) end = index
    else if (codePoint > range[1]) start = index + 1
    else return true
  }
  return false
}

/** The text of a list of parts. */
export function joinParts(parts) {
  let result = ''
  for (let index = 0; index < parts.length; index++) result += parts[index].value
  return result
}
