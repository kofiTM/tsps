import sys,os
sys.path.insert(0,os.path.abspath(os.path.join(os.path.dirname(__file__),'..','..')))
from js5 import Cache
import convert
C=Cache(sys.argv[1])
for spec in sys.argv[2:]:
    m,out=spec.split('=')
    data,info=convert.convert(C,int(m),tint=True,raw_labels=True)
    open(out,'wb').write(data); print(m,len(data),info['tris'],info['labels'][:20] if info['labels'] else None,info['min'],info['max'])
