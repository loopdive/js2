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
    const n = readDigits(integerStart, integerEnd);
    const i = n;
    const w = (() => { let end = numStr.length; while (end > fractionStart && numStr[end - 1] === "0") end--; return end - fractionStart; })();
    if (isOrdinal) {
        if ((!(w !== 0) && n === 1))
            return "one";
        if ((!(w !== 0) && (n === 2 || n === 3)))
            return "two";
        if ((!(w !== 0) && n === 4))
            return "few";
        if ((!(w !== 0) && n === 6))
            return "many";
    }
    else {
        if (i === 0 || (!(w !== 0) && n === 1))
            return "one";
    }
    return "other";
};
