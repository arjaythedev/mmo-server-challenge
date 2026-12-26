"""Independent DATA replay over IPv4 loopback. No server, external peer or benchmark required."""
import socket
from struct import Struct, pack, unpack_from

HEADER=Struct('<BIIIIBBH')
assert HEADER.size==21 and __debug__
def group(items,limit):
    out=bytearray()
    for item in items:
        assert 0<len(item)<=limit
        if len(out)+len(item)>limit:
            yield bytes(out)
            out.clear()
        out.extend(item)
    if out:
        yield bytes(out)

def frames(n,width,departed):
    yield from group((pack('<HBIB',6+width,0x84,i+1,width)+b'A'*width for i in range(n)),1300)
    if departed:
        def leave():
            for i in range(0,n,300):
                count=min(n-i,300)
                yield pack('<HBIH',7+4*count,0x83,2,count)+pack('<%dI'%count,*range(i+1,i+count+1))
        yield from group(leave(),1300)

def encode(bodies,n,tick):
    assert tick!=0
    rel=group((pack('<IH',i,len(body))+body for i,body in enumerate(bodies,1)),1379)
    aux=[]
    for data in rel:
        p=count=0
        while p<len(data):
            seq,length=unpack_from('<IH',data,p)
            count+=1
            p+=6+length
        aux.append(HEADER.pack(5,42,1,0,seq+1,0,1,count)+data)
    states=[]
    for i in range(0,n,105):
        size=min(105,n-i)
        states.append(pack('<HBIH',7+size*13,0x82,tick,size)+bytes(size*13))
    end=pack('<HBIIffBB',19,0x87,tick,7,1.,2.,0,0)
    if not states or len(states[-1])+len(end)>1379:
        states.append(b'')
    states[-1]+=end
    if len(states)>255:return aux,[]
    return aux,[HEADER.pack(5,42,1,tick,len(bodies)+1,i,len(states),0)+data for i,data in enumerate(states)]

def replay(tx,rx,packets,bodies,n):
    aux,snap=packets
    pending={}
    delivered=[]
    parts={}
    # Delay the first INFO until the later ones have arrived, duplicate
    # the last auxiliary DATA and then reverse every snapshot segment.
    for packet in [*aux[1:],aux[-1],aux[0],*reversed(snap)]:
        assert len(packet)<=1400
        assert tx.sendto(packet,rx.getsockname())==len(packet)
        wire=rx.recv(2048)
        assert wire==packet
        kind,sid,ack,tick,front,index,count,num=HEADER.unpack_from(wire)
        assert (kind,sid,ack)==(5,42,1)
        if tick==0:
            assert (index,count)==(0,1)
            p=21
            for _ in range(num):
                seq,size=unpack_from('<IH',wire,p)
                assert 0<size<=1300
                pending[seq]=wire[p+6:p+6+size]
                p+=6+size
            assert p==len(packet) and front==seq+1
            while len(delivered)+1 in pending:
                delivered.append(pending.pop(len(delivered)+1))
        else:
            assert (tick,front,count,num)==(3,len(bodies)+1,len(snap),0)
            parts[index]=wire[21:]
    assert not pending and delivered==bodies and len(parts)==len(snap)
    rows=tails=0
    for index in range(len(parts)):
        data=parts[index]
        while data:
            length,op,tick=unpack_from('<HBI',data)
            assert tick==3 and not tails
            if op==0x82:rows+=unpack_from('<H',data,7)[0]
            else:
                assert op==0x87
                tails+=1
            data=data[length+2:]
    assert (rows,tails)==(n,1)
    return len(aux)+1+len(snap)

if __name__=='__main__':
    tested=0
    with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as rx,socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as tx:
        rx.bind(('127.0.0.1',0))
        rx.settimeout(2)
        for total,width,entry,snapshot,departure in [(14000,16,260,134,307),(21999,8,272,210,346),(21999,16,408,210,482)]:
            for left in (False,True):
                bodies=list(frames(total,width,left))
                n=0 if left else total
                packets=encode(bodies,n,3)
                assert tuple(map(len,packets))==((departure,1) if left else (entry,snapshot))
                tested+=replay(tx,rx,packets,bodies,n)
        assert len(encode([],26773,3)[1])==255
        assert not encode([],26774,3)[1]
    print(tested,'loopback datagrams across six modeled bursts, delayed and duplicate INFO, reversed segments and one tail per snapshot passed')
