import { TypeErrorConstructor, bigIntFrom, numberIsFinite } from "#packages/ecma262-abstract/intrinsics.js";
import { Decimal } from "@formatjs/bigdecimal";
import { ToPrimitive } from "#packages/ecma262-abstract/ToPrimitive.js";
const apply = Reflect.apply;
const trim = String.prototype.trim;
// ECMA-402 §16.5.15: convert with the number hint and preserve exact inputs.
// https://tc39.es/ecma402/#sec-tointlmathematicalvalue
export function ToIntlMathematicalValue(input) {
	const primitive = ToPrimitive(input, "number");
	if (typeof primitive === "bigint") {
		return new Decimal(primitive);
	}
	if (typeof primitive === "symbol") {
		throw new TypeErrorConstructor("Cannot convert a Symbol value to a number");
	}
	const rounded = +primitive;
	let exact = rounded;
	// ECMA-402 §16.5.15 step 9 clamps overflow and underflow. Keep the original
	// decimal for other values to avoid a binary precision loss.
	if (typeof primitive === "string" && numberIsFinite(rounded) && rounded !== 0) {
		const text = apply(trim, primitive, []);
		const prefix = text[0] === "0" && text.length > 1 ? text[1] : "";
		const base = prefix === "x" || prefix === "X" || prefix === "o" || prefix === "O" || prefix === "b" || prefix === "B";
		exact = base ? bigIntFrom(text) : text;
	}
	return new Decimal(exact);
}
