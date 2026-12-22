bash .tmp/build2.sh p2; export B=p2 IMAGE=1
NOPROF=1 node --stack-size=8000 .tmp/f2/prof.mjs plain
node --stack-size=8000 .tmp/f2/prof.mjs plain; node --stack-size=8000 .tmp/f2/incl.mjs .tmp/f2/p.cpuprofile 60
