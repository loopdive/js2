import { HasOwnProperty } from "#packages/ecma262-abstract/HasOwnProperty.js";
import readCurrencyDigits from "#data/currency-digits.json";
let digits;
/**
* https://tc39.es/ecma402/#sec-currencydigits
*/
export function CurrencyDigits(c) {
	digits ??= readCurrencyDigits();
	return HasOwnProperty(digits, c) ? digits[c] : 2;
}
