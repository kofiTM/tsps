import sys,os
sys.path.insert(0,os.path.abspath(os.path.join(os.path.dirname(__file__),'..','..')))
from js5 import Cache,Buf
C=Cache(sys.argv[1])
def struct(sid):
    fs=C.files(int(os.environ.get("IX","22")),sid>>int(os.environ.get("SH","5"))); d=fs.get(sid&((1<<int(os.environ.get("SH","5")))-1))
    if d is None: return None
    b=Buf(d); out={}
    while True:
        op=b.u8()
        if op==0: break
        if op==249:
            n=b.u8()
            for _ in range(n):
                s=b.u8(); k=(b.u8()<<16)|b.u16()
                out[k]=b.string() if s else b.i32()
        else: out['op%d'%op]='?'; break
    return out
for sid in map(int,sys.argv[2:]):
    print(sid, struct(sid))
