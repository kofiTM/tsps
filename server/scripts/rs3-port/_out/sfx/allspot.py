import sys,os,json
sys.path.insert(0,os.path.abspath(os.path.join(os.path.dirname(__file__),'..','..')))
from js5 import Cache,Buf
C=Cache(sys.argv[1]); out={}
for g in sorted(C.table(21)):
    for f,d in C.files(21,g).items():
        sid=(g<<8)|f; b=Buf(d); m=s=-1
        try:
            op=b.u8()
            if op==1: m=b.smart32() if hasattr(b,'smart32') else None; op=b.u8()
            if op==2: s=b.u16()
        except Exception: pass
        out[sid]=[m,s,d.hex()]
json.dump(out,open(sys.argv[2],'w'))
print(len(out))
