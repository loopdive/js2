def f(xs, t):
    print(xs[::-1], xs[::2], xs[1::2], xs[-2::-2], xs[:1:-1], xs[10::-3], xs[:-10:-1], xs[-10:3:2], xs[5:1:-1])
    print(t[::-1], t[::2], t[1::2], t[-2::-2], t[:1:-1], t[10::-3], t[:-10:-1], t[-10:3:2], t[5:1:-1], t[None:None:None])
    try: print(xs[::len(xs) - len(xs)])
    except ValueError as e: print(e)
f([1, 2, 3, 4, 5], "abcdé😀x")
f(["a", "b", "c", "d", "e"], "")
f([1.5, 2 ** 80, 3, 4], "q")
def g(xs: list[int], t: str) -> list[int]:
    return xs[::-1]
print(g([1, 2, 3], "a"), g([], "a"))
def big(n): return [n ** 100, n ** 65, 3 ** n, n][::-1]
print(big(3))
def ins(n):
    xs = []
    xs.insert(0, n)
    xs.insert(0, n * 2 ** 60)
    ys = [n]
    ys.insert(1, n * 2 ** 60)
    return xs, ys
print(ins(3))
