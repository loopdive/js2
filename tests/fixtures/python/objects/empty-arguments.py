def unique(xs):
    out = []
    for x in xs:
        if x not in out:
            out.append(x)
    return out
def merge(left, right):
    out = []
    while left and right:
        out.append(left.pop(0) if left[0] <= right[0] else right.pop(0))
    return out + left + right
def pairs(keys, values):
    found = {}
    for i in range(len(keys)):
        found[keys[i]] = values[i]
    return found
print(unique([]), merge([], []), pairs([], []))
todo = []
done = unique(todo)
todo.append(1)
print(todo, done, merge([1, 3], [2]))

rows = []
rows.append([])
print(rows)
def nested():
    table = {}
    table["x"] = []
    return str(table)
print(nested())
def wrap(xs):
    inner = []
    xs.append(inner)
    return xs
print(wrap([]))

# Lists of several types, one of which holds long integers, joined by one function of the library.
def quick(xs):
    if len(xs) < 2:
        return xs
    small = [x for x in xs[1:] if x < xs[0]]
    large = [x for x in xs[1:] if x >= xs[0]]
    return quick(small) + [xs[0]] + quick(large)
print(quick([3, 10**20, 1]), quick([(2, 1), (1, 5)]), quick(["b", "a"]))

def lookups(d):
    print(d.get(1000000000000000000), d.get(1000000000000000000, 3), d.pop(1000000000000000000, 4))
    print(d.setdefault(1000000000000000000, 2), d.setdefault(5, 1000000000000000000), d.get(6, 1000000000000000000))
    print(d)
lookups({1: 2})

def cut(xs, n):
    del xs[1 : n * 10**20]
    try:
        xs.index(n * 10**20)
    except ValueError as e:
        print(xs, e)
cut([1, 2, 3], 2)
