import torch
import torch.nn as nn
from torch.nn import functional as F

torch.manual_seed(3)
D = torch.accelerator.current_accelerator() if torch.accelerator.is_available() else torch.device("cpu")
def show(name, t):
    print(name, t.tolist())

a = nn.Parameter(torch.randn(2, 3).to(D))
b = nn.Parameter(torch.randn(3).to(D))
c = nn.Parameter(torch.randn(3, 4).to(D))
loss = ((a * b - a / (b * b + 1.0)) @ c).tanh().sum()
loss.backward()
show("loss", loss)
show("a", a.grad)
show("b", b.grad)
show("c", c.grad)
x = nn.Parameter(torch.randn(2, 4, 6).to(D))
y = x.view(2, 4, 2, 3).transpose(1, 2)
z = (y[:, 0, 1:] * 2.0).mean() + F.gelu(x).mean() + F.gelu(x, approximate="tanh").square().mean() + F.relu(x).sum(1).mean() + (torch.sigmoid(x) ** 3).mean() + torch.sin(x).mean() + (x * x + 1.0).log().sqrt().mean()
z.backward()
show("x", x.grad)
ln = nn.LayerNorm(6).to(D)
emb = nn.Embedding(5, 6).to(D)
lin = nn.Linear(6, 5).to(D)
idx = torch.tensor([[1, 2, 1], [0, 4, 3]], device=D)
h = ln(emb(idx))
h = F.scaled_dot_product_attention(h, h, h, is_causal=True) + h
w = F.softmax(h, dim=-1)
logits = lin(w * h)
l = F.cross_entropy(logits.view(-1, 5), torch.tensor([1, 2, 3, 4, 0, 1], device=D))
l.backward()
show("l", l)
for p in (ln.weight, ln.bias, emb.weight, lin.weight, lin.bias):
    show("p", p.grad)
print(torch.randint(0, 10, (5,)).tolist())
q = nn.Parameter(torch.randn(4, 2).to(D))
r = torch.cat((q[torch.tensor([0, 2, 0], device=D)], q * 3.0), dim=0)
s1, s2 = r.split(1, dim=1)
(s1 * s2).sum().backward()
show("q", q.grad)
