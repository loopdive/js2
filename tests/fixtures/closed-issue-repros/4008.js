var out = "";
[{ get: 1 }, { get: function () {}, value: 1 }, 1].forEach(function (d) {
  try {
    Object.defineProperty({}, "a", d);
    out += "n";
  } catch (e) {
    out += e instanceof TypeError;
  }
});
