import subprocess,sys,resource,time
t=time.time(); r=subprocess.call(sys.argv[1:]); u=resource.getrusage(resource.RUSAGE_CHILDREN)
print("EXIT",r,"peak MB",u.ru_maxrss//1024,"cpu s",round(u.ru_utime+u.ru_stime),"wall",round(time.time()-t))
