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
    const w = (() => { let end = numStr.length; while (end > fractionStart && numStr[end - 1] === "0") end--; return end - fractionStart; })();
    if (isOrdinal) {
    }
    else {
        if ((!(w !== 0) && n === 0))
            return "zero";
        if ((!(w !== 0) && n === 1))
            return "one";
        if ((!(w !== 0) && n === 2))
            return "two";
        if ((!(w !== 0) && (modDigits(integerStart, integerEnd, 100) >= 3 && modDigits(integerStart, integerEnd, 100) <= 10)))
            return "few";
        if ((!(w !== 0) && (modDigits(integerStart, integerEnd, 100) >= 11 && modDigits(integerStart, integerEnd, 100) <= 99)))
            return "many";
    }
    return "other";
};
