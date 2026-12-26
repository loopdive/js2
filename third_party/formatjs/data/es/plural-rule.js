export const pluralRule = function(num, isOrdinal, exponent = 0) {
    function modDigits(start, end, divisor) {
        let value = 0;
        for (let index = start; index < end; index++) {
          value = (value * 10 + +numStr[index]) % divisor;
        }
        return value;
      }
    const numStr = '' + num;
      const integerStart = numStr[0] === '-' || numStr[0] === '+' ? 1 : 0;
      let integerEnd = integerStart;
      while (integerEnd < numStr.length && numStr[integerEnd] !== '.') integerEnd++;
      const fractionStart = integerEnd < numStr.length ? integerEnd + 1 : integerEnd;
      function readDigits(start, end) {
        let value = 0;
        for (let index = start; index < end; index++) {
          value = value * 10 + +numStr[index];
        }
        return value;
      }
    const n = readDigits(integerStart, integerEnd);
    const i = n;
    const v = numStr.length - fractionStart;
    const w = (() => { let end = numStr.length; while (end > fractionStart && numStr[end - 1] === "0") end--; return end - fractionStart; })();
    const e = exponent;
    if (isOrdinal) {
        if ((!(w !== 0) && (modDigits(integerStart, integerEnd, 10) === 1 || modDigits(integerStart, integerEnd, 10) === 3)) && (w !== 0 || modDigits(integerStart, integerEnd, 100) !== 11))
            return "one";
    }
    else {
        if ((!(w !== 0) && n === 1))
            return "one";
        if (e === 0 && i !== 0 && modDigits(integerStart, integerEnd, 1000000) === 0 && v === 0 || (e < 0 || e > 5))
            return "many";
    }
    return "other";
};
