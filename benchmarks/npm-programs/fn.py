import sys
# fn.py FILE.wat NAME : text of one function
L=open(sys.argv[1]); name=sys.argv[2]; on=False; n=0
for l in L:
    if l.startswith(' (func '):
        on = l.startswith(' (func $'+name+' ') or l.startswith(' (func $"'+name+'" ')
    elif l.startswith(' (') : on=False
    if on: print(l,end='')
