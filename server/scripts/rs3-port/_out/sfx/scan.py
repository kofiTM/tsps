import sys,os,json
sys.path.insert(0,os.path.abspath(os.path.join(os.path.dirname(__file__),'..','..')))
from js5 import Cache
import rs3model, numpy as np
C=Cache(sys.argv[1]); spots=json.load(open(sys.argv[2])); lo,hi=int(sys.argv[3]),int(sys.argv[4])
rows=[]
for k,(m,s,h) in spots.items():
    sid=int(k)
    if not(lo<=sid<=hi) or not m or m<0: continue
    d=C.group(47,m)
    if d is None: continue
    try: M=rs3model.decode(d)
    except Exception: continue
    p=M.pos; w=int(max(np.ptp(p[:,0]),np.ptp(p[:,2]))); ht=int(np.ptp(p[:,1]))
    c=M.colour; hue=np.median(c>>10); lum=np.median(c&127); sat=np.median((c>>7)&7)
    rows.append((sid,m,s,w,ht,int(hue),int(sat),int(lum),len(p)))
json.dump(rows,open(sys.argv[5],'w')); print(len(rows))
