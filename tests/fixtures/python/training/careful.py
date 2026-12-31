import torch
import torch.nn as nn
from torch.nn import functional as F

torch.manual_seed(5)
table = nn.Embedding(4, 3, padding_idx=1)
table(torch.tensor([0, 1, 1, 3])).square().sum().backward()
print(table.weight.grad.tolist())

late, early = nn.Parameter(torch.ones(2)), nn.Parameter(torch.ones(2))
optimizer = torch.optim.Adam([late, early], lr=0.1)
for step in range(3):
    optimizer.zero_grad()
    loss = (early * early).sum()
    if step == 2:
        loss = loss + (late * late * late).sum()
    loss.backward()
    optimizer.step()
print(late.tolist(), early.tolist())

rows = torch.arange(20)
i = torch.tensor(3)
print(rows[i : i + 4].tolist())

x = nn.Parameter(torch.ones(2))
try:
    x.fill_(0.0)
except RuntimeError as error:
    print("RuntimeError")
y = (x * x).sum()
y.backward()
try:
    y.backward()
except RuntimeError as error:
    print(str(error)[:48])
