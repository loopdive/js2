import { ArrayCreate } from "#packages/ecma262-abstract/ArrayCreate.js";
import { setDataProperty } from "#packages/ecma262-abstract/intrinsics.js";
// Single-value parts expose only type and value.
export function CreatePartsArray(parts) {
	const result = ArrayCreate(0);
	for (let index = 0; index < parts.length; index++) {
		const part = parts[index];
		setDataProperty(result, `${index}`, {
			type: part.type,
			value: part.value
		});
	}
	return result;
}
