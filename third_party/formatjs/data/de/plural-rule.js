export const pluralRule = function(num, isOrdinal, exponent = 0) {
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
        if (i === 1 && v === 0)
            return "one";
    }
    return "other";
};
