use super::*;
use crate::sending::sending_sockets::open_sending_sockets_on_queue;
use crate::sending::socket_options::deliver_incoming_to_first_socket;

const ROUTES: &str = "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT
docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0
ens5\t00000000\t01101FAC\t0003\t0\t0\t512\t00000000\t0\t0\t0
";
const INTERRUPTS: &str = "           CPU0       CPU1
  27:          4          0 PCI-MSIX-0000:00:05.0   0-edge      ena-mgmnt@pci:0000:00:05.0
  28:          0   69385595 PCI-MSIX-0000:00:05.0   1-edge      ens5-Tx-Rx-0
  29:        105          0 PCI-MSIX-0000:00:05.0   2-edge      ens5-Tx-Rx-1
  30:        105          0 PCI-MSIX-0000:00:05.0   2-edge      ens55-Tx-Rx-7
  41:        105          0 PCI-MSIX-0000:00:05.0   2-edge      ens5-Tx-Rx-11
 LOC:  123  456   Local timer interrupts
";

#[test]
fn finds_the_card_and_the_interrupt_of_each_queue() {
    assert_eq!(name_on_default_route(ROUTES).as_deref(), Some("ens5"));
    assert_eq!(name_on_default_route("Iface\tDestination\n"), None);
    assert_eq!(
        [0, 1, 7, 11].map(|queue| interrupt_of_queue(INTERRUPTS, "ens5", queue)),
        [Some(28), Some(29), None, Some(41)]
    );
    let card = NetworkCard {
        queues: 3,
        core_of_queue: vec![Some(1), None, Some(0)],
    };
    assert_eq!([0, 1, 2].map(|core| card.queue_of_core(core)), [Some(2), Some(0), None]);
}

#[test]
fn both_threads_of_a_core_name_the_same_first_thread() {
    assert_eq!(first_number_in("1,5\n"), Some(1));
    assert_eq!(first_number_in("2-3\n"), Some(2));
    assert_eq!(first_number_in(""), None);
}

fn open_receiver() -> UdpSocket {
    let socket = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::DGRAM, None).unwrap();
    socket.set_reuse_port(true).unwrap();
    socket
        .bind(&SocketAddr::from((Ipv4Addr::UNSPECIFIED, 0)).into())
        .unwrap();
    deliver_incoming_to_first_socket(&socket).unwrap();
    let socket = UdpSocket::from(socket);
    socket.set_read_timeout(Some(PROBE_TIMEOUT)).unwrap();
    socket
}

fn assert_sends_on_queue(sender: &UdpSocket, port: u16, queue: u32, probe: &QueueProbe) {
    let from = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    for _ in 0..20 {
        sender
            .send_to(&vec![0; probe.queues as usize], probe.address().unwrap())
            .unwrap();
        assert_eq!(probe.receive().unwrap(), (queue, from));
    }
}

fn assert_receives_from_new_clients(receiver: &UdpSocket) {
    let address = (Ipv4Addr::LOCALHOST, receiver.local_addr().unwrap().port());
    for number in 0..64 {
        let client = UdpSocket::bind("127.0.0.1:0").unwrap();
        client.send_to(&[number, 7], address).unwrap();
        let mut datagram = [0; 8];
        let (length, from) = receiver.recv_from(&mut datagram).unwrap();
        assert_eq!(from, client.local_addr().unwrap());
        assert_eq!(datagram[..length], [number, 7]);
    }
}

#[test]
fn a_sending_socket_keeps_its_queue_and_port_and_takes_no_incoming_packets() {
    let receivers: Vec<UdpSocket> = (0..4).map(|_| open_receiver()).collect();
    for queues in [2, 3, 8, 32] {
        let probe = QueueProbe::new(queues).unwrap();
        for queue in [0, queues / 2, queues - 1] {
            let senders = open_sending_sockets_on_queue(&receivers, &probe, queue).unwrap();
            for (receiver, sender) in receivers.iter().zip(&senders) {
                let address = receiver.local_addr().unwrap();
                assert_eq!(sender.local_addr().unwrap(), address);
                assert!(sender.peer_addr().is_err());
                assert_sends_on_queue(sender, address.port(), queue, &probe);
            }
            receivers.iter().for_each(assert_receives_from_new_clients);
        }
    }
}
