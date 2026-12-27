import bisect
import heapq
import json
import textwrap


def counted():
    number = 1
    for _ in range(80):
        number *= 2
    print(number)


counted()

count = 0
for step in range(4):
    count += step
row = {"name": "x", "count": count, "half": count / 4, "all": [count, None, True, ("a", 1.0)], "in": {"deep": {}}}
print(json.dumps(row))
print(json.dumps(row, indent=count - 4, sort_keys=True))
rows = []
for word in ["one", "two"]:
    count += 1
    rows.append({"word": word, "count": count})
print(json.dumps(rows), json.dumps([count, "a"]), json.dumps({"only": count}))

loaded = json.loads('{"numbers": [1, 2], "size": 3}')
print(loaded["size"] * count, loaded["size"] < count, count in loaded["numbers"])
loaded["count"] = count
loaded["counts"] = [count, count]
print(json.dumps(loaded))

print(textwrap.wrap("the quick brown fox jumps over the lazy dog", count + 4))
heap = [2, 3]
heapq.heapify(heap)
heapq.heappush(heap, count)
heapq.heappush(heap, 2**70)
print(heapq.heappushpop(heap, 1), heapq.heapreplace(heap, count), heapq.nsmallest(count - 5, heap), heap)
print(heapq.nlargest(count - 6, [5, 9, 1]), bisect.bisect([1, 2**65, 2**66], count), bisect.bisect_left([1, 8, 9], count))
