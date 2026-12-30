use super::protocol::*;
use super::*;
use std::time::Duration;

const TIME_TO_ARRIVE: Duration = Duration::from_millis(10);

struct Client {
    socket: UdpSocket,
    session: u32,
}

fn open_net() -> Arc<Net> {
    Net::open(0, 1).unwrap()
}
fn step(net: &Net) -> Vec<(u32, Event)> {
    std::thread::sleep(TIME_TO_ARRIVE);
    net.tick.fetch_add(1, Relaxed);
    let mut events = vec![];
    net.take_events(|_, slot, event| events.push((slot, event)));
    events
}
fn new_client_socket(net: &Net) -> UdpSocket {
    let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
    socket.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
    socket
        .connect(("127.0.0.1", net.sockets[0].local_addr().unwrap().port()))
        .unwrap();
    socket
}
fn receive(socket: &UdpSocket) -> Option<Vec<u8>> {
    let mut d = [0; 64];
    socket.recv(&mut d).ok().map(|n| d[..n].to_vec())
}
fn challenge(net: &Net, socket: &UdpSocket, nonce: u64) -> u64 {
    let mut hello = [0; 32];
    hello[0] = KIND_HELLO;
    hello[1..9].copy_from_slice(&nonce.to_le_bytes());
    socket.send(&hello).unwrap();
    step(net);
    u64_at(&receive(socket).unwrap(), 9)
}
fn connect(socket: &UdpSocket, nonce: u64, cookie: u64) {
    socket
        .send(&[&[KIND_CONNECT][..], &nonce.to_le_bytes(), &cookie.to_le_bytes()].concat())
        .unwrap();
}
fn join(net: &Net) -> Client {
    let socket = new_client_socket(net);
    connect(&socket, 7, challenge(net, &socket, 7));
    assert!(matches!(step(net)[..], [(_, Event::Join { .. })]));
    let session = u32_at(&receive(&socket).unwrap(), 9);
    Client { socket, session }
}
fn data_datagram(session: u32, ack: u32, messages: &[(u32, &[u8])]) -> Vec<u8> {
    let mut d = vec![KIND_DATA];
    [session, ack, 0, 1]
        .iter()
        .for_each(|v| d.extend_from_slice(&v.to_le_bytes()));
    d.extend_from_slice(&[0, 1]);
    d.extend_from_slice(&(messages.len() as u16).to_le_bytes());
    for (seq, body) in messages {
        d.extend_from_slice(&seq.to_le_bytes());
        d.extend_from_slice(&(body.len() as u16).to_le_bytes());
        d.extend_from_slice(body);
    }
    d
}
fn use_frame(seq: u8) -> [u8; 7] {
    [5, 0, 0x03, seq, 0, 0, 0]
}
fn use_seqs(events: &[(u32, Event)]) -> Vec<u32> {
    events
        .iter()
        .filter_map(|(_, e)| {
            if let Event::Input(Input::Use { seq }) = e {
                Some(*seq)
            } else {
                None
            }
        })
        .collect()
}
fn leave_count(events: &[(u32, Event)]) -> usize {
    events.iter().filter(|(_, e)| matches!(e, Event::Leave)).count()
}

#[test]
fn a_cookie_only_works_for_the_address_and_nonce_it_was_made_for() {
    let net = open_net();
    let (honest, thief) = (new_client_socket(&net), new_client_socket(&net));
    let cookie = challenge(&net, &honest, 5);
    connect(&thief, 5, cookie);
    connect(&honest, 6, cookie);
    connect(&honest, 5, cookie ^ 1);
    assert!(step(&net).is_empty());
    net.tick.store(2399 - 1, Relaxed);
    connect(&honest, 5, cookie);
    assert_eq!(step(&net).len(), 1);
    let late = new_client_socket(&net);
    net.tick.store(0, Relaxed);
    let cookie = challenge(&net, &late, 5);
    net.tick.store(2400, Relaxed);
    connect(&late, 5, cookie);
    assert!(step(&net).is_empty());
}

#[test]
fn a_repeated_connect_gets_the_same_session_and_a_new_nonce_replaces_the_player() {
    let net = open_net();
    let socket = new_client_socket(&net);
    let cookie = challenge(&net, &socket, 1);
    connect(&socket, 1, cookie);
    connect(&socket, 1, cookie);
    assert_eq!(step(&net).len(), 1);
    assert_eq!(receive(&socket), receive(&socket));
    connect(&socket, 2, challenge(&net, &socket, 2));
    let events = step(&net);
    assert!(matches!(events[..], [(old, Event::Leave), (new, Event::Join { .. })] if old != new));
}

#[test]
fn acks_only_move_forward_and_need_the_right_address() {
    let net = open_net();
    let (a, b) = (join(&net), join(&net));
    let connection = &net.connections[slot_of(a.session) as usize];
    a.socket.send(&data_datagram(a.session, 9, &[])).unwrap();
    a.socket.send(&data_datagram(a.session, 4, &[])).unwrap();
    b.socket
        .send(&data_datagram(a.session, 50, &[(1, &use_frame(1))]))
        .unwrap();
    b.socket
        .send(&[&[KIND_BYE][..], &a.session.to_le_bytes()].concat())
        .unwrap();
    a.socket.send(&data_datagram(a.session ^ 1 << 20, 60, &[])).unwrap();
    assert!(step(&net).is_empty());
    assert_eq!(connection.next_seq_to_client.load(Relaxed), 9);
    assert_eq!(connection.last_heard.load(Relaxed), net.tick.load(Relaxed));
}

#[test]
fn messages_arrive_once_and_in_order() {
    let net = open_net();
    let c = join(&net);
    let [one, two, three, four] = [1, 2, 3, 4].map(use_frame);
    for messages in [
        &[(3, &three[..])][..],
        &[(2, &two)],
        &[(2, &two), (300, &two)],
        &[(1, &one), (4, &four)],
        &[(1, &one)],
    ] {
        c.socket.send(&data_datagram(c.session, 1, messages)).unwrap();
    }
    assert_eq!(use_seqs(&step(&net)), [1, 2, 3, 4]);
    assert_eq!(
        net.connections[slot_of(c.session) as usize]
            .next_seq_from_client
            .load(Relaxed),
        5
    );
    let port = net.ports[0].lock().unwrap();
    assert!(port.messages_ahead[&c.session].is_empty() && port.events.is_empty());
}

#[test]
fn malformed_messages_drop_the_player_once() {
    let cut = |session| {
        let mut d = data_datagram(session, 1, &[(1, &use_frame(1))]);
        d.pop();
        d
    };
    let promised = |session| {
        let mut d = data_datagram(session, 1, &[]);
        d[19] = 255;
        d
    };
    let bad: [&dyn Fn(u32) -> Vec<u8>; 6] = [
        &cut,
        &promised,
        &|s| data_datagram(s, 1, &[(1, &[0, 0])]),
        &|s| data_datagram(s, 1, &[(1, &[1, 0, 0x55])]),
        &|s| data_datagram(s, 1, &[(2, &[1]), (1, &use_frame(1))]),
        &|s| data_datagram(s, 1, &[(1, &[7; 1390])]),
    ];
    for hostile in bad {
        let net = open_net();
        let c = join(&net);
        c.socket.send(&hostile(c.session)).unwrap();
        c.socket.send(&hostile(c.session)).unwrap();
        c.socket
            .send(&data_datagram(c.session, 1, &[(1, &use_frame(9))]))
            .unwrap();
        let events = step(&net);
        assert_eq!((leave_count(&events), use_seqs(&events).contains(&9)), (1, false));
    }
}

#[test]
fn junk_and_datagrams_for_empty_slots_are_ignored() {
    let net = open_net();
    let c = join(&net);
    let mut rng = 1u64;
    for size in 0..200 {
        let mut d: Vec<u8> = (0..size)
            .map(|_| {
                rng = rng.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                (rng >> 56) as u8
            })
            .collect();
        d.iter_mut().take(1).for_each(|kind| *kind %= 8);
        c.socket.send(&d).unwrap();
    }
    [0, 5, u32::MAX].iter().for_each(|&s| {
        c.socket.send(&data_datagram(s, 9, &[(1, &use_frame(1))])).unwrap();
    });
    assert!(step(&net).is_empty());
    assert!(net.is_connected(c.session, *net.ports[0].lock().unwrap().clients.keys().next().unwrap()));
}

#[test]
fn too_many_packets_in_one_tick_drop_the_player_but_the_limit_itself_is_fine() {
    let net = open_net();
    let c = join(&net);
    let send = |n| {
        (0..n).for_each(|_| {
            c.socket.send(&data_datagram(c.session, 1, &[])).unwrap();
        })
    };
    for _ in 0..3 {
        send(256);
        assert!(step(&net).is_empty());
    }
    send(300);
    assert_eq!(leave_count(&step(&net)), 1);
}

#[test]
fn a_closed_session_ends_at_once_and_its_leftovers_are_cleaned_up() {
    let net = open_net();
    let c = join(&net);
    let (slot, addr) = (slot_of(c.session), c.socket.local_addr().unwrap());
    c.socket
        .send(&data_datagram(c.session, 1, &[(3, &use_frame(3))]))
        .unwrap();
    step(&net);
    net.close(0, slot, addr);
    assert_eq!(
        receive(&c.socket).unwrap(),
        [&[KIND_BYE][..], &c.session.to_le_bytes()].concat()
    );
    c.socket
        .send(&data_datagram(c.session, 1, &[(1, &use_frame(1))]))
        .unwrap();
    assert!(step(&net).is_empty());
    net.tick.store(1024 - 1, Relaxed);
    step(&net);
    let port = net.ports[0].lock().unwrap();
    assert!(port.clients.is_empty() && port.messages_ahead.is_empty());
}

#[test]
fn a_reused_slot_ignores_its_former_owner() {
    let net = open_net();
    let old = join(&net);
    let slot = slot_of(old.session);
    old.socket
        .send(&[&[KIND_BYE][..], &old.session.to_le_bytes()].concat())
        .unwrap();
    assert_eq!(leave_count(&step(&net)), 1);
    net.close(0, slot, old.socket.local_addr().unwrap());
    net.release_slot(slot);
    let new = join(&net);
    assert!(slot_of(new.session) == slot && new.session != old.session);
    old.socket
        .send(&data_datagram(old.session, 99, &[(1, &use_frame(1))]))
        .unwrap();
    old.socket
        .send(&data_datagram(new.session, 99, &[(1, &use_frame(1))]))
        .unwrap();
    assert!(step(&net).is_empty());
    assert_eq!(net.connections[slot as usize].next_seq_to_client.load(Relaxed), 1);
}

#[test]
fn slots_of_one_port_are_consecutive_and_every_slot_is_used_once() {
    let net = Net::open(0, 16).unwrap();
    let on_port_three: Vec<u32> = (0..200).map(|_| net.take_slot(3).unwrap()).collect();
    assert!(on_port_three[..128].iter().copied().eq(384..512));
    assert!(on_port_three[128..].iter().copied().eq(2432..2504));
    let mut rest: Vec<u32> = std::iter::from_fn(|| net.take_slot(3)).collect();
    rest.extend(on_port_three);
    rest.sort();
    assert!(rest.iter().copied().eq(0..MAX_PLAYERS as u32));
    net.release_slot(385);
    assert_eq!((net.take_slot(9), net.take_slot(9)), (Some(385), None));
}
