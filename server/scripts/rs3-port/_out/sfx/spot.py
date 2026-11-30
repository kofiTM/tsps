import sys,os
sys.path.insert(0,os.path.abspath(os.path.join(os.path.dirname(__file__),'..','..')))
from js5 import Cache
C=Cache(sys.argv[1])
for sid in map(int,sys.argv[2:]):
    fs=C.files(21,sid>>8); d=fs.get(sid&255)
    print(sid, None if d is None else d.hex())
