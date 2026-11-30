import sys,os,struct as S
sys.path.insert(0,os.path.abspath(os.path.join(os.path.dirname(__file__),'..','..')))
from js5 import Cache
C=Cache(sys.argv[1])
for sid in map(int,sys.argv[2:]):
    d=C.files(20,sid>>7).get(sid&127)
    if d is None: print(sid,None); continue
    res={}
    for key in (2920,2933,2940):
        pat=b'\x00'+key.to_bytes(3,'big'); i=d.find(pat)
        if i>=0: res[key]=S.unpack('>i',d[i+4:i+8])[0]
    print(sid,len(d),res)
