import heapq as h

items = [5, 1, 7, 3]
h.heapify(items)
h.heappush(items, 2)
print(h.heappop(items), h.heappushpop(items, 4), h.heapreplace(items, 6), sorted(items))
print(h.nlargest(2, items), h.nsmallest(2, ["bb", "cc", "ddd", "a"], key=len))
try:
    h.heappop([])
except IndexError:
    print("empty")

def source():
    print("started")
    yield 1
    yield 8
    yield from [9, 10]

stream = h.merge([], source(), [2, 4])
print("waiting")
print(next(stream))
print(list(stream))
print(list(h.merge([9, 7, 5], [], [8, 6, 3, 2], reverse=True)))
print(list(h.merge(["ab", "cde"], ["a", "bcd", "xyzq"], key=len)))
