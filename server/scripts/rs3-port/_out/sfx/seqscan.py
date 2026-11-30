import sys,os,struct as S,json
sys.path.insert(0,os.path.abspath(os.path.join(os.path.dirname(__file__),'..','..')))
from js5 import Cache
C=Cache(sys.argv[1]); hits=[]
keys={k:(b'\x00'+k.to_bytes(3,'big')) for k in (2920,2933,2940)}
for g in sorted(C.table(20)):
    for f,d in C.files(20,g).items():
        sid=(g<<7)|f
        for k,pat in keys.items():
            i=d.find(pat)
            while i>=0:
                v=S.unpack('>i',d[i+4:i+8])[0]
                if 0<v<20000: hits.append((sid,k,v))
                i=d.find(pat,i+1)
json.dump(hits,open(sys.argv[2],'w')); print(len(hits))
