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
    if (isOrdinal) {
        if ((!(w !== 0) && modDigits(integerStart, integerEnd, 10) === 1) && (w !== 0 || modDigits(integerStart, integerEnd, 100) !== 11))
            return "one";
        if ((!(w !== 0) && modDigits(integerStart, integerEnd, 10) === 2) && (w !== 0 || modDigits(integerStart, integerEnd, 100) !== 12))
            return "two";
        if ((!(w !== 0) && modDigits(integerStart, integerEnd, 10) === 3) && (w !== 0 || modDigits(integerStart, integerEnd, 100) !== 13))
            return "few";
    }
    else {
        if (i === 1 && v === 0)
            return "one";
    }
    return "other";
};
