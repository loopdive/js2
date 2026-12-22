// Reserved shapes: functions of 0 to 8 parameters, called through a value with 0 to 8 arguments. Never run.
var __shape = function (f) {
  f();
  f(1);
  f(1, 2);
  f(1, 2, 3);
  f(1, 2, 3, 4);
  f(1, 2, 3, 4, 5);
  f(1, 2, 3, 4, 5, 6);
  f(1, 2, 3, 4, 5, 6, 7);
  f(1, 2, 3, 4, 5, 6, 7, 8);
};
if (Temporal === 1) {
  __shape(function () {});
  __shape(function (a) {});
  __shape(function (a, b) {});
  __shape(function (a, b, c) {});
  __shape(function (a, b, c, d) {});
  __shape(function (a, b, c, d, e) {});
  __shape(function (a, b, c, d, e, f) {});
  __shape(function (a, b, c, d, e, f, g) {});
  __shape(function (a, b, c, d, e, f, g, h) {});
}
if (Temporal === 1) {
  __shape(Object);
  __shape(Math);
  __shape(Reflect);
  __shape(globalThis);
  Object.defineProperty(__shape, "x", {
    get: function () {
      return 1;
    },
  });
  __shape(Object.getOwnPropertyDescriptors({}));
}
