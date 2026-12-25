const apply = Reflect.apply;
const charCodeAt = String.prototype.charCodeAt;
// ECMA-402 §6.3.1 steps 1–4 accept exactly three ASCII letters.
// https://tc39.es/ecma402/#sec-iswellformedcurrencycode
export function IsWellFormedCurrencyCode(currency) {
	if (currency.length !== 3) return false;
	for (let index = 0; index < currency.length; index++) {
		const code = apply(charCodeAt, currency, [index]);
		if (!(code >= 65 && code <= 90) && !(code >= 97 && code <= 122)) return false;
	}
	return true;
}
