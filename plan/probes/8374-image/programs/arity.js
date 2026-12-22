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
  f(1, 2, 3, 4, 5, 6, 7, 8, 9);
  f(1, 2, 3, 4, 5, 6, 7, 8, 9, 10);
  f(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11);
  f(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12);
  f(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13);
  f(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14);
  f(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15);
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
  __shape(function (a, b, c, d, e, f, g, h, i) {});
  __shape(function (a, b, c, d, e, f, g, h, i, j) {});
  __shape(function (a, b, c, d, e, f, g, h, i, j, k) {});
  __shape(function (a, b, c, d, e, f, g, h, i, j, k, l) {});
  __shape(function (a, b, c, d, e, f, g, h, i, j, k, l, m) {});
  __shape(function (a, b, c, d, e, f, g, h, i, j, k, l, m, n) {});
  __shape(function (a, b, c, d, e, f, g, h, i, j, k, l, m, n, o) {});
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
function __shapeArgs(a, b) {
  for (var k in a) {
    if (k === b) return arguments.length;
  }
  return arguments.length + (this === a ? 1 : 0);
}
if (Temporal === 1) {
  __shapeArgs({});
  __shapeArgs({}, "x");
  __shape(__shapeArgs);
  __shapeArgs.apply(null, [1, 2]);
  new __shapeArgs(1);
  try {
    __shape(1);
  } catch (e) {
    __shape(e);
  }
}
function __countArgs(a, b, c, d) {
  if (arguments.length > 2) {
    return d;
  }
  return arguments.length > 1 ? b : a;
}
function __argsObject() {
  return arguments;
}
if (Temporal === 1) {
  __countArgs(Temporal, "x");
  __countArgs(__shape, Temporal, 1);
  __shape(__countArgs);
  __countArgs(Temporal, 1, 2, 3, 4);
  __shape(__argsObject);
  __argsObject(Temporal, 1);
}
