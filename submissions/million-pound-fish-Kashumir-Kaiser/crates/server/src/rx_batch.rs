//! Linux batched UDP receive, optionally with UDP_GRO. Split aggregates
//! using kernel-provided ancillary metadata before protocol processing.
use std::{
    io,
    net::{Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV4, SocketAddrV6},
    os::fd::AsRawFd,
};

const BATCH: usize = 16;
const MAX_BATCH: usize = 64;
// Match the old 64 KiB recv_from buffer, including malformed/oversized input.
const SLOT: usize = 65536;
pub const SOL_UDP:libc::c_int=17;
pub const UDP_GRO:libc::c_int=104;
type Control=[usize;8];
const CONTROL_BYTES:usize=std::mem::size_of::<Control>();

// One hint per socket, not per shared ReceiveScratch. Neither a short
// result nor a small requested width is interpreted as "socket drained".
#[derive(Default)]
pub(crate) struct AdaptiveWidth{next:usize}
impl AdaptiveWidth {
    #[inline]
    pub(crate) fn request(&self,max:usize)->usize{
        if self.next==0{max.min(4)}else{self.next.clamp(1,max)}
    }
    #[inline]
    pub(crate) fn observe(&mut self,requested:usize,received:usize,max:usize){
        debug_assert!((1..=max).contains(&requested)&&received<=requested);
        let floor=max.min(4);
        self.next=if received==requested{
            requested.saturating_mul(2).min(max)
        }else if received==0{
            (requested/2).max(floor)
        }else{
            // Leave one extra slot to distinguish a full next batch
            // from a burst of the observed length; round up for growth.
            (received+1).next_power_of_two().clamp(floor,max)
        };
    }
}

pub struct RxBatch {
    bytes: Vec<u8>,
    // Optional compact first iovec per slot. The cold full-size slots
    // retain headroom for reconstructing only large datagrams.
    prefixes:Vec<u8>,
    prefix_len:usize,
    addrs: Vec<libc::sockaddr_storage>,
    iovs: Vec<libc::iovec>,
    msgs: Vec<libc::mmsghdr>,
    control:Vec<Control>,
    single_msg:bool,
    reuse_descriptors:bool,
}

impl RxBatch {
    pub fn new(gro:bool) -> Self {
        let n=std::env::var("TIDE_RX_WIDTH").ok().map(|v|v.parse::<usize>()
            .expect("TIDE_RX_WIDTH integer")).unwrap_or(BATCH);
        let reuse=match std::env::var("TIDE_RX_DESC_REUSE").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,v=>panic!("unknown TIDE_RX_DESC_REUSE={v}; use off or on"),
        };
        let prefix_len=match std::env::var("TIDE_RX_BUFFER_LAYOUT").as_deref().unwrap_or("full"){
            "full"=>0,"split-1536"=>1536,"split-2048"=>2048,
            v=>panic!("unknown TIDE_RX_BUFFER_LAYOUT={v}; use full, split-1536 or split-2048"),
        };
        Self::with_layout(n,gro,reuse,prefix_len)
    }

    #[cfg(test)]
    fn with_mode(n:usize,gro:bool,reuse:bool)->Self{Self::with_layout(n,gro,reuse,0)}

    fn with_layout(n:usize,gro:bool,reuse_descriptors:bool,prefix_len:usize)->Self {
        assert!((1..=MAX_BATCH).contains(&n),"TIDE_RX_WIDTH must be 1..=64");
        assert!(matches!(prefix_len,0|1536|2048));
        let parts=if prefix_len==0{1}else{2};
        let mut batch=Self {
            bytes: vec![0; n * SLOT],
            prefixes:vec![0;n*prefix_len],
            prefix_len,
            // These C descriptor types consist solely of scalars and pointers.
            addrs: (0..n).map(|_| unsafe { std::mem::zeroed() }).collect(),
            iovs: (0..n*parts).map(|_| unsafe { std::mem::zeroed() }).collect(),
            msgs: (0..n).map(|_| unsafe { std::mem::zeroed() }).collect(),
            control:if gro{vec![[0;8];n]}else{Vec::new()},
            single_msg:false,
            reuse_descriptors,
        };
        if reuse_descriptors{
            // These input-only sizes are identical for the lifetime
            // of every slot. All pointer fields are refreshed below.
            for i in 0..n{
                if parts==1{batch.iovs[i].iov_len=SLOT;}
                else{
                    batch.iovs[2*i].iov_len=prefix_len;
                    batch.iovs[2*i+1].iov_len=SLOT-prefix_len;
                }
                batch.msgs[i].msg_hdr.msg_iovlen=parts as _;
            }
        }
        batch
    }

    fn prepare_split(&mut self,n:usize){
        let prefix=self.prefix_len;
        debug_assert!(prefix!=0&&prefix<SLOT);
        // Each message still accepts SLOT bytes. Kernel writes the
        // initial bytes to the packed hot area and any remainder to
        // the corresponding cold slot, after reserved prefix headroom.
        for (i,m) in self.msgs[..n].iter_mut().enumerate(){
            let pair=&mut self.iovs[2*i..2*i+2];
            pair[0].iov_base=self.prefixes[i*prefix..(i+1)*prefix].as_mut_ptr().cast();
            pair[1].iov_base=self.bytes[i*SLOT+prefix..(i+1)*SLOT].as_mut_ptr().cast();
            if !self.reuse_descriptors{
                pair[0].iov_len=prefix;
                pair[1].iov_len=SLOT-prefix;
                // C descriptors contain only scalar and pointer fields.
                m.msg_hdr=unsafe{std::mem::zeroed()};
                m.msg_hdr.msg_iovlen=2;
            }
            m.msg_hdr.msg_name=(&mut self.addrs[i] as *mut libc::sockaddr_storage).cast();
            m.msg_hdr.msg_namelen=std::mem::size_of::<libc::sockaddr_storage>() as _;
            m.msg_hdr.msg_iov=pair.as_mut_ptr();
            if let Some(control)=self.control.get_mut(i){
                m.msg_hdr.msg_control=control.as_mut_ptr().cast();
                m.msg_hdr.msg_controllen=CONTROL_BYTES as _;
            }else{
                m.msg_hdr.msg_control=std::ptr::null_mut();
                m.msg_hdr.msg_controllen=0;
            }
            m.msg_hdr.msg_flags=0;
            m.msg_len=0;
        }
    }

    #[cfg(test)]
    fn prepare(&mut self){self.prepare_width(self.msgs.len());}
    fn prepare_width(&mut self,n:usize){
        assert!((1..=self.msgs.len()).contains(&n));
        if self.prefix_len!=0{self.prepare_split(n);return;}
        if self.reuse_descriptors{
            // Re-arm the in/out lengths and outputs even after EAGAIN
            // or EINTR. Keep the fixed iovec sizes and avoid zeroing and
            // copying a complete C descriptor for each syscall.
            // Reborrow all backing pointers each time; never depend on
            // a raw pointer remaining valid across packet inspection.
            let bytes=self.bytes.as_mut_ptr();
            let addrs=self.addrs.as_mut_ptr();
            let iovs=self.iovs.as_mut_ptr();
            let control=self.control.as_mut_ptr();
            let gro=!self.control.is_empty();
            for (i,m) in self.msgs[..n].iter_mut().enumerate(){
                // SAFETY: i < slot count; backing allocations have fixed
                // lengths and each pointer is unique to its slot.
                unsafe{
                    (*iovs.add(i)).iov_base=bytes.add(i*SLOT).cast();
                    m.msg_hdr.msg_name=addrs.add(i).cast();
                    m.msg_hdr.msg_iov=iovs.add(i);
                    m.msg_hdr.msg_control=if gro{control.add(i).cast()}else{std::ptr::null_mut()};
                }
                m.msg_hdr.msg_namelen=std::mem::size_of::<libc::sockaddr_storage>() as _;
                m.msg_hdr.msg_controllen=if gro{CONTROL_BYTES as _}else{0};
                m.msg_hdr.msg_flags=0;
                m.msg_len=0;
            }
        }else{
            for i in 0..n{
                self.iovs[i]=libc::iovec{
                    iov_base:self.bytes[i*SLOT..(i+1)*SLOT].as_mut_ptr().cast(),
                    iov_len:SLOT,
                };
                let mut hdr:libc::msghdr=unsafe{std::mem::zeroed()};
                hdr.msg_name=(&mut self.addrs[i] as *mut libc::sockaddr_storage).cast();
                hdr.msg_namelen=std::mem::size_of::<libc::sockaddr_storage>() as _;
                hdr.msg_iov=&mut self.iovs[i];
                hdr.msg_iovlen=1;
                if let Some(control)=self.control.get_mut(i){
                    hdr.msg_control=control.as_mut_ptr().cast();
                    hdr.msg_controllen=CONTROL_BYTES as _;
                }
                self.msgs[i]=libc::mmsghdr{msg_hdr:hdr,msg_len:0};
            }
        }
    }

    pub(crate) fn width(&self)->usize{self.msgs.len()}
    #[cfg(test)]
    pub fn receive(&mut self,sock:&impl AsRawFd)->io::Result<usize>{
        self.receive_width(sock,self.width())
    }

    pub(crate) fn receive_width(&mut self,sock:&impl AsRawFd,width:usize)->io::Result<usize>{
        // All backing allocations stay fixed for the duration of the syscall.
        // Each entry references a separate, non-overlapping writable buffer.
        assert!((1..=self.width()).contains(&width));
        let n=if self.single_msg{1}else{width};
        self.prepare_width(n);
        // SAFETY: descriptors and referenced storage remain live, unique and
        // writable until the synchronous syscall completes; no timeout pointer.
        if !self.single_msg {
            let n=unsafe{libc::recvmmsg(sock.as_raw_fd(),self.msgs.as_mut_ptr(),n as _,
                                      libc::MSG_DONTWAIT,std::ptr::null_mut())};
            if n>=0{return Ok(n as usize);}
            let e=io::Error::last_os_error();
            if self.control.is_empty()||e.raw_os_error()!=Some(libc::ENOSYS){return Err(e);}
            // GRO must never fall back to recv_from: it would lose the
            // segmentation metadata. Keep recvmsg with the same buffers.
            self.single_msg=true;
            self.prepare_width(1);
        }
        let m=&mut self.msgs[0];
        let n=unsafe{libc::recvmsg(sock.as_raw_fd(),&mut m.msg_hdr,libc::MSG_DONTWAIT)};
        if n<0{Err(io::Error::last_os_error())}else{m.msg_len=n as _;Ok(1)}
    }

    // Only indices returned by the most recent receive may be passed here.
    pub fn packets(&mut self,i:usize)->Option<(Datagrams<'_>,SocketAddr)> {
        let m=self.msgs.get(i)?;
        let flags=m.msg_hdr.msg_flags;
        if flags&libc::MSG_TRUNC!=0{return None;}
        let len=m.msg_len as usize;
        if len>SLOT{return None;}
        let addr=decode_addr(&self.addrs[i],m.msg_hdr.msg_namelen)?;
        let stride=if let Some(control)=self.control.get(i) {
            if flags&libc::MSG_CTRUNC!=0{return None;}
            let n=m.msg_hdr.msg_controllen as usize;
            if n>CONTROL_BYTES{return None;}
            // SAFETY: Control consists of initialized machine words.
            // The kernel wrote at most its supplied capacity.
            let data=unsafe{std::slice::from_raw_parts(control.as_ptr().cast::<u8>(),n)};
            gro_stride(data)?
        }else{None};
        let bytes=payload_bytes(&self.prefixes,&mut self.bytes,self.prefix_len,i,len);
        Datagrams::new(bytes,stride).map(|packets|(packets,addr))
    }
}

// Called only after the complete message and ancillary metadata have
// passed their original length checks. Normal packets borrow the dense
// hot prefix directly. Large packets reconstruct contiguous storage by
// copying only the initial prefix, never the overflow payload.
fn payload_bytes<'a>(prefixes:&'a[u8],cold:&'a mut[u8],prefix:usize,i:usize,len:usize)->&'a[u8]{
    let at=i*SLOT;
    if prefix==0{return &cold[at..at+len];}
    let start=i*prefix;
    if len<=prefix{return &prefixes[start..start+len];}
    cold[at..at+prefix].copy_from_slice(&prefixes[start..start+prefix]);
    &cold[at..at+len]
}

// Parse ancillary data in native endian; Linux exposes an int segment
// size, not the u16 used by UDP_SEGMENT send. Accept the exact u16 form
// too for compatibility. Reject malformed/truncated/duplicate metadata.
fn gro_stride(data:&[u8])->Option<Option<usize>> {
    let mut at=0usize;
    let mut stride=None;
    let header=unsafe{libc::CMSG_LEN(0)} as usize;
    let align=std::mem::size_of::<usize>();
    while at<data.len() {
        if data.len()-at<header{return None;}
        // SAFETY: the full header is in bounds; unaligned copy, no
        // reference to unaligned or kernel-owned memory.
        let h=unsafe{std::ptr::read_unaligned(data.as_ptr().add(at).cast::<libc::cmsghdr>())};
        let n=h.cmsg_len as usize;
        if n<header||n>data.len()-at{return None;}
        if h.cmsg_level==SOL_UDP&&h.cmsg_type==UDP_GRO {
            if stride.is_some(){return None;}
            let value=&data[at+header..at+n];
            let size=match value.len(){
                4=>usize::try_from(i32::from_ne_bytes(value.try_into().ok()?)).ok()?,
                2=>usize::from(u16::from_ne_bytes(value.try_into().ok()?)),
                _=>return None,
            };
            if size==0||size>u16::MAX as usize{return None;}
            stride=Some(size);
        }
        let padded=(n+align-1)&!(align-1);
        // Last header may omit its padding.
        if padded>data.len()-at{if n!=data.len()-at{return None;}break;}
        at+=padded;
    }
    Some(stride)
}

pub struct Datagrams<'a>{rest:Option<&'a[u8]>,stride:usize}
impl<'a> Datagrams<'a> {
    fn new(bytes:&'a[u8],stride:Option<usize>)->Option<Self> {
        let step=match stride{
            Some(n) if n>0&&n<=bytes.len()=>n,
            Some(_)=>return None,
            None=>bytes.len().max(1),
        };
        Some(Self{rest:Some(bytes),stride:step})
    }
    pub fn len(&self)->usize {
        self.rest.map_or(0,|b|b.len().div_ceil(self.stride).max(1))
    }
}
impl<'a> Iterator for Datagrams<'a> {
    type Item=&'a[u8];
    fn next(&mut self)->Option<Self::Item> {
        let bytes=self.rest.take()?;
        if bytes.len()<=self.stride{return Some(bytes);}
        let (head,tail)=bytes.split_at(self.stride);
        self.rest=Some(tail);
        Some(head)
    }
}

fn decode_addr(storage: &libc::sockaddr_storage, len: libc::socklen_t) -> Option<SocketAddr> {
    let len = len as usize;
    match storage.ss_family as libc::c_int {
        libc::AF_INET if len >= std::mem::size_of::<libc::sockaddr_in>() => {
            // SAFETY: sockaddr_storage has sufficient size/alignment; family
            // and kernel-reported length identify a fully initialized IPv4 address.
            let a = unsafe { &*(storage as *const _ as *const libc::sockaddr_in) };
            Some(SocketAddr::V4(SocketAddrV4::new(
                Ipv4Addr::from(a.sin_addr.s_addr.to_ne_bytes()),
                u16::from_be(a.sin_port),
            )))
        }
        libc::AF_INET6 if len >= std::mem::size_of::<libc::sockaddr_in6>() => {
            // SAFETY: the corresponding IPv6 family and length checks hold.
            let a = unsafe { &*(storage as *const _ as *const libc::sockaddr_in6) };
            Some(SocketAddr::V6(SocketAddrV6::new(
                Ipv6Addr::from(a.sin6_addr.s6_addr),
                u16::from_be(a.sin6_port), u32::from_be(a.sin6_flowinfo),
                a.sin6_scope_id,
            )))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{net::UdpSocket, time::{Duration, Instant}};

    #[test]
    fn gro_metadata_and_short_final_datagram_preserve_boundaries() {
        fn control(value:&[u8])->Vec<u8>{
            let header=unsafe{libc::CMSG_LEN(0)} as usize;
            let n=header+value.len();
            let align=std::mem::size_of::<usize>();
            let mut bytes=vec![0u8;(n+align-1)&!(align-1)];
            let h=libc::cmsghdr{cmsg_len:n as _,cmsg_level:SOL_UDP,cmsg_type:UDP_GRO};
            unsafe{std::ptr::write_unaligned(bytes.as_mut_ptr().cast(),h);}
            bytes[header..n].copy_from_slice(value);
            bytes
        }
        let bytes=vec![37u8;301];
        for data in [control(&100i32.to_ne_bytes()),control(&100u16.to_ne_bytes())] {
            assert_eq!(gro_stride(&data),Some(Some(100)));
            let packets=Datagrams::new(&bytes,gro_stride(&data).unwrap()).unwrap();
            assert_eq!(packets.len(),4);
            assert_eq!(packets.map(|p|p.len()).collect::<Vec<_>>(),[100,100,100,1]);
            let mut twice=data.clone();twice.extend_from_slice(&data);
            assert!(gro_stride(&twice).is_none());
        }
        assert!(gro_stride(&control(&0i32.to_ne_bytes())).is_none());
        assert!(gro_stride(&control(&(-1i32).to_ne_bytes())).is_none());
        assert!(gro_stride(&control(&[1])).is_none());
        assert!(gro_stride(&[1]).is_none());
        assert!(Datagrams::new(&bytes,Some(302)).is_none());
        assert_eq!(Datagrams::new(&[],None).unwrap().count(),1);
        assert_eq!(Datagrams::new(&bytes,None).unwrap().next().unwrap(),bytes);
    }

    #[test]
    fn reused_descriptors_rearm_kernel_outputs_for_every_slot(){
        for gro in [false,true]{
            let mut b=RxBatch::with_mode(8,gro,true);
            b.prepare();
            for m in &mut b.msgs{
                // Simulate outputs from an earlier syscall (including
                // an error that did not report how many slots changed).
                m.msg_hdr.msg_namelen=16;
                m.msg_hdr.msg_controllen=3;
                m.msg_hdr.msg_flags=libc::MSG_TRUNC;
                m.msg_len=99;
            }
            b.prepare();
            for (i,m) in b.msgs.iter().enumerate(){
                assert_eq!(m.msg_hdr.msg_namelen as usize,std::mem::size_of::<libc::sockaddr_storage>());
                assert_eq!(m.msg_hdr.msg_controllen as usize,if gro{CONTROL_BYTES}else{0});
                assert_eq!(m.msg_hdr.msg_flags,0);assert_eq!(m.msg_len,0);
                assert_eq!(m.msg_hdr.msg_iovlen,1);assert_eq!(b.iovs[i].iov_len,SLOT);
                assert_eq!(m.msg_hdr.msg_iov as *const _,&b.iovs[i] as *const _);
                assert_eq!(m.msg_hdr.msg_name as *const libc::sockaddr_storage,&b.addrs[i] as *const _);
                assert_eq!(b.iovs[i].iov_base as *const u8,b.bytes[i*SLOT..].as_ptr());
                assert_eq!(m.msg_hdr.msg_control.is_null(),!gro);
            }
        }
    }

    #[test]
    fn split_payload_preserves_boundary_bytes_and_gro_reassembly(){
        for prefix in [1536,2048]{
            let mut hot=vec![0;3*prefix];
            let mut cold=vec![0;3*SLOT];
            for i in 0..3 {
                for len in [0,1,1400,prefix-1,prefix,prefix+1,4097,65536]{
                    let expected:Vec<u8>=(0..len).map(|j|(j*31+i*13) as u8).collect();
                    let first=len.min(prefix);
                    hot[i*prefix..i*prefix+first].copy_from_slice(&expected[..first]);
                    if len>prefix{cold[i*SLOT+prefix..i*SLOT+len].copy_from_slice(&expected[prefix..]);}
                    let bytes=payload_bytes(&hot,&mut cold,prefix,i,len);
                    assert_eq!(bytes,expected);
                    if len<=prefix{assert_eq!(bytes.as_ptr(),hot[i*prefix..].as_ptr());}
                    if len>1400{
                        let packets=Datagrams::new(bytes,Some(1400)).unwrap();
                        assert_eq!(packets.collect::<Vec<_>>(),expected.chunks(1400).collect::<Vec<_>>());
                    }
                }
            }
        }
    }

    #[test]
    fn split_descriptors_rearm_both_iovecs_and_preserve_full_capacity(){
        for prefix in [1536,2048]{
            for reuse in [false,true]{
                for gro in [false,true]{
                    let mut b=RxBatch::with_layout(4,gro,reuse,prefix);
                    for _ in 0..3{
                        b.prepare();
                        for (i,m) in b.msgs.iter_mut().enumerate(){
                            let pair=&b.iovs[2*i..2*i+2];
                            assert_eq!(m.msg_hdr.msg_iov as *const _,pair.as_ptr());
                            assert_eq!(m.msg_hdr.msg_iovlen,2);
                            assert_eq!((pair[0].iov_len,pair[1].iov_len),(prefix,SLOT-prefix));
                            assert_eq!(pair[0].iov_base as *const u8,b.prefixes[i*prefix..].as_ptr());
                            assert_eq!(pair[1].iov_base as *const u8,b.bytes[i*SLOT+prefix..].as_ptr());
                            assert_eq!(m.msg_hdr.msg_namelen as usize,std::mem::size_of::<libc::sockaddr_storage>());
                            assert_eq!(m.msg_hdr.msg_controllen as usize,if gro{CONTROL_BYTES}else{0});
                            assert_eq!((m.msg_hdr.msg_flags,m.msg_len),(0,0));
                            m.msg_hdr.msg_namelen=0;m.msg_hdr.msg_controllen=0;
                            m.msg_hdr.msg_flags=libc::MSG_TRUNC;m.msg_len=9;
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn adaptive_width_bounds_and_growth_are_exact(){
        for max in 1..=MAX_BATCH{
            let mut w=AdaptiveWidth::default();
            assert_eq!(w.request(max),max.min(4));
            for _ in 0..8{
                let n=w.request(max);w.observe(n,n,max);
            }
            assert_eq!(w.request(max),max);
            for _ in 0..8{
                let n=w.request(max);w.observe(n,0,max);
            }
            assert_eq!(w.request(max),max.min(4));
            for n in 1..=max{
                for got in 0..=n{
                    w.observe(n,got,max);
                    assert!((1..=max).contains(&w.request(max)));
                }
            }
        }
    }

    #[test]
    fn partial_prepare_does_not_touch_unsubmitted_descriptors(){
        for prefix in [0,1536,2048]{
            for reuse in [false,true]{
                for gro in [false,true]{
                    let mut b=RxBatch::with_layout(8,gro,reuse,prefix);
                    b.prepare_width(8);
                    for m in &mut b.msgs{m.msg_len=91;m.msg_hdr.msg_flags=libc::MSG_TRUNC;}
                    b.prepare_width(3);
                    for (i,m) in b.msgs.iter().enumerate(){
                        if i<3{assert_eq!((m.msg_len,m.msg_hdr.msg_flags),(0,0));}
                        else{assert_eq!((m.msg_len,m.msg_hdr.msg_flags),(91,libc::MSG_TRUNC));}
                    }
                    b.prepare_width(8);
                    assert!(b.msgs.iter().all(|m|m.msg_len==0&&m.msg_hdr.msg_flags==0));
                }
            }
        }
    }

    #[test]
    fn loopback_preserves_packet_boundaries_and_addresses() {
        for prefix in [0,1536,2048]{
        for reuse in [false,true]{
        for adaptive in [false,true]{
        let rx = UdpSocket::bind("127.0.0.1:0").unwrap();
        rx.set_nonblocking(true).unwrap();
        let tx = UdpSocket::bind("127.0.0.1:0").unwrap();
        let source = tx.local_addr().unwrap();
        let payloads: Vec<_> = (0..BATCH + 1).map(|i|
            (0..match i {0=>0,1=>1400,2=>5000,3=>1535,4=>1536,5=>1537,
                          6=>2047,7=>2048,8=>2049,9=>65507,_=>i*9})
                .map(|j|(i*17+j*31) as u8).collect::<Vec<_>>()
        ).collect();
        for p in &payloads { assert_eq!(tx.send_to(p, rx.local_addr().unwrap()).unwrap(), p.len()); }
        let mut batch = RxBatch::with_layout(BATCH,false,reuse,prefix);
        let mut at = 0;
        let mut hint=AdaptiveWidth::default();
        let until = Instant::now() + Duration::from_secs(2);
        while at < payloads.len() {
            assert!(Instant::now() < until, "receive timeout");
            let width=if adaptive{hint.request(BATCH)}else{BATCH};
            match batch.receive_width(&rx,width) {
                Ok(n) => {
                    if adaptive{hint.observe(width,n,BATCH);}
                    for i in 0..n {
                        let (mut packets,addr)=batch.packets(i).unwrap();
                        assert_eq!(addr,source);
                        assert_eq!(packets.next().unwrap(),payloads[at].as_slice());
                        assert!(packets.next().is_none());
                        at+=1;
                    }
                },
                Err(e) if e.kind() == io::ErrorKind::WouldBlock || e.kind() == io::ErrorKind::Interrupted => {
                    std::thread::yield_now();
                }
                Err(e) => panic!("{e}"),
            }
        }
        assert_eq!(batch.receive(&rx).unwrap_err().kind(), io::ErrorKind::WouldBlock);
        }
        }
        }
    }
}
