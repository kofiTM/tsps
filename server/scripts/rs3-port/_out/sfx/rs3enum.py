import sys,os
sys.path.insert(0,os.path.abspath(os.path.join(os.path.dirname(__file__),'..','..')))
from js5 import Cache,Buf
def enum(C,eid):
    d=C.files(17,eid>>8).get(eid&255)
    if d is None: return None,None
    b=Buf(d); out={}; meta={}
    while b.left()>0:
        op=b.u8()
        if op==0: break
        if op in(1,2): meta[op]=b.u8()
        elif op==3: meta[3]=b.string()
        elif op==4: meta[4]=b.i32()
        elif op in(5,6):
            n=b.u16()
            for _ in range(n):
                k=b.i32(); out[k]=b.string() if op==5 else b.i32()
        elif op in(7,8):
            b.u16(); n=b.u16()
            for _ in range(n):
                k=b.u16(); out[k]=b.string() if op==7 else b.i32()
        elif op==101: meta[101]=b.u8()
        elif op==102: meta[102]=b.u8()
        else: meta['bad']=op; break
    return meta,out
