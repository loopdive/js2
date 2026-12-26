var out =
  Array.from(new Set([1, 2]))
    .map(function (x) {
      return x * 2;
    })
    .join() +
  Array.from({ length: 2 })
    .map((_, i) => i)
    .join();
