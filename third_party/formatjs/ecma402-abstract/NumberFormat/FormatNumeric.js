import { PartitionNumberPattern } from "#packages/ecma402-abstract/NumberFormat/PartitionNumberPattern.js";
export function joinNumberParts(parts) {
	let result = "";
	for (let index = 0; index < parts.length; index++) {
		result += parts[index].value;
	}
	return result;
}
// ECMA-402 §16.5.5 https://tc39.es/ecma402/#sec-formatnumber
export function FormatNumeric(internalSlots, x) {
	return joinNumberParts(PartitionNumberPattern(internalSlots, x));
}
