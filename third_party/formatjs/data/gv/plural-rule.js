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
        if (v === 0 && modDigits(integerStart, integerEnd, 10) === 1)
            return "one";
        if (v === 0 && modDigits(integerStart, integerEnd, 10) === 2)
            return "two";
        if (v === 0 && ((((modDigits(integerStart, integerEnd, 100) === 0 || modDigits(integerStart, integerEnd, 100) === 20) || modDigits(integerStart, integerEnd, 100) === 40) || modDigits(integerStart, integerEnd, 100) === 60) || modDigits(integerStart, integerEnd, 100) === 80))
            return "few";
        if (v !== 0)
            return "many";
    }
    return "other";
};
