"""A queue of jobs, read from JSON. heapq is CPython's own heapq.py, compiled with the program."""
import json
from heapq import heappop, heappush


class BadJob(ValueError):
    pass


LINES = [
    '{"name": "backup", "urgency": 5}',
    '{"name": "mail", "urgency": 1}',
    '{"name": "report"}',
    '{"name": "index", "urgency": 3',
    '{"name": "alarm", "urgency": 0}',
]


def read(line: str) -> tuple[int, str]:
    job = json.loads(line)
    if "urgency" not in job:
        raise BadJob(f"{job['name']} has no urgency")
    return job["urgency"], job["name"]


queue: list[tuple[int, str]] = []
for number, line in enumerate(LINES, 1):
    try:
        heappush(queue, read(line))
    except json.JSONDecodeError as error:
        print(f"line {number}: {error}")
    except BadJob as error:
        print(f"line {number}: {error}")

while queue:
    urgency, name = heappop(queue)
    print(f"{urgency} {name}")
