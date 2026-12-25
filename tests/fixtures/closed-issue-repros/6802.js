var a = [1, 2, 3];
var out =
  "" +
  a.indexOf({
    valueOf() {
      return 1;
    },
  }) +
  a.at({
    valueOf() {
      a.length = 1;
      return 2;
    },
  }) +
  a.includes(3);
