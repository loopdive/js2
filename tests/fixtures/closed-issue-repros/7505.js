var log = "";
var it = {
  [Symbol.iterator]() {
    return {
      next() {
        return { value: 1, done: false };
      },
      return() {
        log += "r";
        return {};
      },
    };
  },
};
var [a] = it;
var [b, c] = (function* () {
  yield 1;
  yield 2;
})();
var [] = it;
var out = log + a + b + c;
