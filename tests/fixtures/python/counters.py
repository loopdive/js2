"""`defaultdict`, `Counter` and `dict(…)`."""

import collections
from collections import Counter, defaultdict, deque
from typing import DefaultDict


def words(text: str) -> None:
    c = Counter(text)
    print(c, c.most_common(2), c.most_common(), c["a"], c["z"], len(c), "z" in c)
    c["a"] -= 1
    c["q"] += 2
    print(c, c.total(), sorted(c.elements()))
    c.update("aaa")
    c.update({"b": 5})
    c.subtract(["r", "r", "r"])
    c.subtract(Counter("d"))
    print(c, dict(c), c.most_common(0), c.most_common(-1))
    print(c + Counter("ab"), c - Counter("aab"), c | Counter("zzz"), c & Counter("bbq"))
    c += Counter("x")
    print(c)
    c -= Counter("aaaa")
    print(c)
    c |= Counter("yyyyyyy")
    print(c)
    c &= Counter("yyb")
    del c["nope"]
    del c["y"]
    print(c, c.pop("b"), c.get("b"), bool(c))
    c.update(str(len(c)) for _ in range(3))
    print(c, c == Counter("012"), c != {"0": 1}, {"0": 1, "1": 1, "2": 1} == c)
    print(Counter({"a": 0}) == Counter(""), Counter({"a": 0}) == {"b": 0})


def groups() -> None:
    d: defaultdict[str, list[int]] = defaultdict(list)
    d["a"].append(1)
    d["b"].append(2)
    d["a"].append(3)
    print(d, d["c"], len(d), "z" in d, d.get("z"), sorted(d))
    other = d.copy()
    other["new"].append(9)
    print(len(other), len(d), other["a"] is d["a"], other.setdefault("w", [5]))
    n = defaultdict(int, [("a", 1), ("b", 2)])
    n["c"] += 5
    n.update({"d": 1})
    n.update([("d", 2)])
    print(n, dict(n), n == {"a": 1, "b": 2, "c": 5, "d": 2})
    try:
        for key in n:
            n[key + "!"]
    except RuntimeError as error:
        print(error)
    deep: defaultdict[int, defaultdict[int, float]] = defaultdict(lambda: defaultdict(float))
    deep[1][2] += 1.5
    print(deep[1], deep[1][3], deep[2], len(deep))
    far: defaultdict[str, float] = defaultdict(lambda: float("inf"))
    far["a"] = 1.0
    print(min(far["a"], far["b"]), len(far), dict(defaultdict(lambda: -7, {"a": 1})))


def without_factory() -> None:
    d: defaultdict[str, int] = defaultdict(None, {"a": 1})
    empty: defaultdict[str, int] = defaultdict()
    print(d, empty)
    try:
        d["q"]
    except KeyError as error:
        print("missing", error, len(d))


def of_containers() -> None:
    q: defaultdict[str, deque[int]] = defaultdict(deque)
    q["a"].append(1)
    c: collections.defaultdict[str, collections.Counter[str]] = collections.defaultdict(collections.Counter)
    c["a"]["b"] += 1
    c["a"].update("bcd")
    t: defaultdict[tuple[int, int], str] = defaultdict(str)
    t[1, 2] += "x"
    flags: defaultdict[int, bool] = defaultdict(bool)
    tables: defaultdict[int, dict[int, int]] = defaultdict(dict)
    tables[1][2] = 3
    sets: defaultdict[str, set[int]] = defaultdict(set)
    sets["a"].add(1)
    print(q, c, t, flags[1], flags, tables, sets)


class Graph:
    def __init__(self) -> None:
        self.edges: DefaultDict[str, list[str]] = defaultdict(list)
        self.seen: Counter[str] = Counter()

    def add(self, a: str, b: str) -> None:
        self.edges[a].append(b)
        self.seen[b] += 1

    def reset(self) -> None:
        self.edges = defaultdict(list)
        self.seen = Counter()


def made_by_dict() -> None:
    d: dict[str, int] = dict()
    d["x"] = 1
    e = dict(d)
    e["y"] = 2
    print(d, e, dict(a=1, b=2), dict(zip("ab", [1, 2])), dict([(1, "a")]), dict(e.items()))
    print(dict((x, x * x) for x in range(3)))


def seen_while_running() -> None:
    d: dict[str, list[int]] = {}
    d.update((k, d.get(k, []) + [v]) for k, v in [("a", 1), ("b", 2), ("a", 3)])
    d.update({})
    d.update()
    print(d)
    c = Counter("ab")
    late = c.elements()
    c["new"] = 1
    try:
        print(list(late))
    except RuntimeError as error:
        print(error)
    try:
        print((1, deque([1])) < (1, 3))
    except TypeError as error:
        print(error)


def equal(x: Counter[str] | None) -> bool:
    return x == {"a": 1}


words("abracadabra")
groups()
without_factory()
of_containers()
graph = Graph()
graph.add("a", "b")
graph.add("a", "c")
graph.add("b", "c")
print(graph.edges, graph.seen, isinstance(graph.edges, dict))
graph.reset()
print(graph.edges, graph.seen)
made_by_dict()
seen_while_running()
print(equal(Counter("a")), equal(None), (Counter("a"), 1) == ({"a": 1}, 1), ({1}, 1) == (frozenset([1]), 1))
