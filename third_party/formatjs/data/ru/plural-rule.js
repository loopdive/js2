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
    const i = readDigits(integerStart, integerEnd);
    const v = numStr.length - fractionStart;
    if (isOrdinal) {
    }
    else {
        if (v === 0 && modDigits(integerStart, integerEnd, 10) === 1 && modDigits(integerStart, integerEnd, 100) !== 11)
            return "one";
        if (v === 0 && (modDigits(integerStart, integerEnd, 10) >= 2 && modDigits(integerStart, integerEnd, 10) <= 4) && (modDigits(integerStart, integerEnd, 100) < 12 || modDigits(integerStart, integerEnd, 100) > 14))
            return "few";
        if (v === 0 && modDigits(integerStart, integerEnd, 10) === 0 || v === 0 && (modDigits(integerStart, integerEnd, 10) >= 5 && modDigits(integerStart, integerEnd, 10) <= 9) || v === 0 && (modDigits(integerStart, integerEnd, 100) >= 11 && modDigits(integerStart, integerEnd, 100) <= 14))
            return "many";
    }
    return "other";
};
