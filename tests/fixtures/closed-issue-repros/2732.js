var o = {
  valueOf: function () {
    return 5;
  },
};
var s = {
  valueOf: function () {
    return {};
  },
  toString: function () {
    return "7";
  },
};
var bad = {
  valueOf: function () {
    return {};
  },
  toString: function () {
    return {};
  },
};
var thrown = "none";
try {
  +bad;
} catch (e) {
  thrown = e.name;
}
var out = [
  +o,
  -o,
  ~o,
  o >>> 1,
  +s,
  -s,
  thrown,
  true !== new Boolean(true),
  1 === new Number(1),
  "a" === new String("a"),
].join("|");
