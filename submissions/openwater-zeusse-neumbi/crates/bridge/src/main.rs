//! WebSocket <-> game server bridge, plus a static file server for the browser
//! client. Runs on its own machine in official runs (never on the server box).
//! Browsers can't speak raw TCP or UDP, so the browser always sends and gets
//! the plain frame stream over a WebSocket:
//!
//! - TCP server: bytes are forwarded as they are.
//! - UDP server (the default; `--transport tcp` for a TCP server): the bridge is the UDP client
//!   (`tide::udp::ClientConn`) and turns datagrams back into the frame stream.
//!
//!   TIDE_SERVER=127.0.0.1:7100 tide-bridge --listen 0.0.0.0:8080 --web web --data data [--transport tcp]
//!
//! `--web` is served at `/` (your client's index.html and assets), `--data` at
//! `/data/`, and the game connection is the WebSocket at `/ws` on the same host.

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::response::IntoResponse;
use axum::routing::get;
use axum::Router;
use futures_util::{SinkExt, StreamExt};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use axum::http::{header, HeaderValue};
use tower_http::services::ServeDir;
use tower_http::set_header::SetResponseHeaderLayer;

fn arg(name: &str, def: &str) -> String {
    let args: Vec<String> = std::env::args().collect();
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned()).unwrap_or_else(|| def.to_string())
}

#[tokio::main]
async fn main() {
    let server = Arc::new(std::env::var("TIDE_SERVER").unwrap_or_else(|_| "127.0.0.1:7100".into()));
    let listen = arg("--listen", "0.0.0.0:8080");
    let web = arg("--web", "web");
    let data = arg("--data", "data");
    let app = Router::new()
        .route("/ws", get(ws))
        .nest_service("/data", ServeDir::new(data))
        .fallback_service(ServeDir::new(web))
        .with_state(server.clone())
        // the client changes often; always revalidate so a reload picks it up
        .layer(SetResponseHeaderLayer::overriding(header::CACHE_CONTROL, HeaderValue::from_static("no-cache")));
    let l = tokio::net::TcpListener::bind(&listen).await.expect("bind");
    eprintln!("bridge: http://{listen}  ->  game server {server}");
    axum::serve(l, app).await.unwrap();
}

async fn ws(up: WebSocketUpgrade, State(server): State<Arc<String>>) -> impl IntoResponse {
    if arg("--transport", "udp") == "udp" {
        up.on_upgrade(move |sock| pipe_udp(sock, server))
    } else {
        up.on_upgrade(move |sock| pipe(sock, server))
    }
}

/// Max reliable frames queued before/independent of the UDP handshake
/// completing (an unauthenticated client must not grow this unboundedly).
const MAX_PENDING_FRAMES: usize = 64;
/// Max pending + unacked bytes retained for one browser client.
const MAX_PENDING_BYTES: usize = 64 * 1024;
/// Close the WS if the UDP handshake has not completed within this.
const HANDSHAKE_DEADLINE: std::time::Duration = std::time::Duration::from_secs(10);
/// Close the WS if no UDP datagram arrives within this (server restart,
/// lost BYE): the browser then reconnects cleanly on a fresh session.
const RX_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

fn pending_over_limit(open: bool, queued_frames: usize, pending_bytes: usize) -> bool {
    pending_bytes > MAX_PENDING_BYTES || (!open && queued_frames > MAX_PENDING_FRAMES)
}
fn handshake_expired(open: bool, started: std::time::Instant, now: std::time::Instant) -> bool {
    !open && now.duration_since(started) >= HANDSHAKE_DEADLINE
}
fn rx_timed_out(last_rx: Option<std::time::Instant>, now: std::time::Instant) -> bool {
    last_rx.is_some_and(|t| now.duration_since(t) >= RX_TIMEOUT)
}

async fn pipe_udp(mut sock: WebSocket, server: Arc<String>) {
    use std::time::{Duration, Instant};
    use tide::udp::ClientConn;
    let Ok(addr) = tokio::net::lookup_host(server.as_str()).await.map(|mut a| a.next()) else { return };
    let Some(addr) = addr else { return };
    let Ok(udp) = tokio::net::UdpSocket::bind(if addr.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" }).await else { return };
    if udp.connect(addr).await.is_err() {
        return;
    }
    let mut conn = ClientConn::new(rand_nonce());
    let mut pending: Vec<u8> = Vec::new(); // browser bytes not yet a whole frame
    let mut tick = tokio::time::interval(Duration::from_millis(10));
    let mut buf = vec![0u8; 65536];
    let mut stream = Vec::new();
    let started = Instant::now();
    let mut last_rx: Option<Instant> = None;
    loop {
        let mut out: Vec<Vec<u8>> = Vec::new();
        tokio::select! {
            m = sock.recv() => match m {
                Some(Ok(Message::Binary(b))) => {
                    if pending.len() + b.len() > MAX_PENDING_BYTES {
                        break;
                    }
                    pending.extend_from_slice(&b);
                    let Ok(used) = tide::proto::for_each_frame(&pending, |_, _| true) else { return };
                    // Exact frame count in the complete prefix, checked
                    // before queueing so the pre-handshake cap is real.
                    let mut new_frames = 0usize;
                    let _ = tide::proto::for_each_frame(&pending[..used], |_, _| { new_frames += 1; true });
                    if pending_over_limit(conn.is_open(), conn.queued_frames() + new_frames, pending.len() + conn.unacked()) {
                        break;
                    }
                    conn.queue(&pending[..used]);
                    pending.drain(..used);
                    if pending_over_limit(conn.is_open(), conn.queued_frames(), pending.len() + conn.unacked()) {
                        break;
                    }
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            },
            r = udp.recv(&mut buf) => {
                let Ok(n) = r else { break }; // dead session: let the browser reconnect
                last_rx = Some(Instant::now());
                if !conn.on_datagram(&buf[..n], &mut stream) {
                    break;
                }
                if !stream.is_empty() {
                    // Bound the send so a peer that stops reading cannot
                    // stall the loop past the receive/handshake deadlines.
                    let msg = Message::Binary(std::mem::take(&mut stream).into());
                    match tokio::time::timeout(Duration::from_secs(5), sock.send(msg)).await {
                        Ok(Ok(())) => {}
                        _ => break,
                    }
                }
            },
            _ = tick.tick() => {},
        }
        let now = Instant::now();
        if handshake_expired(conn.is_open(), started, now) || rx_timed_out(last_rx, now) {
            break;
        }
        conn.poll(now, |d| out.push(d.to_vec()));
        for d in out {
            let _ = udp.send(&d).await;
        }
    }
    let mut out = Vec::new();
    conn.bye(|d| out.push(d.to_vec()));
    for d in out {
        let _ = udp.send(&d).await;
    }
}

fn rand_nonce() -> u64 {
    use std::hash::{BuildHasher, Hasher};
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
    h.finish()
}

async fn pipe(sock: WebSocket, server: Arc<String>) {
    let Ok(tcp) = TcpStream::connect(server.as_str()).await else { return };
    let _ = tcp.set_nodelay(true);
    let (mut tr, mut tw) = tcp.into_split();
    let (mut ws_tx, mut ws_rx) = sock.split();
    let up = async move {
        while let Some(Ok(m)) = ws_rx.next().await {
            match m {
                Message::Binary(b) => {
                    if tw.write_all(&b).await.is_err() {
                        break;
                    }
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
    };
    let down = async move {
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            match tr.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if ws_tx.send(Message::Binary(buf[..n].to_vec().into())).await.is_err() {
                        break;
                    }
                }
            }
        }
    };
    tokio::select! { _ = up => {}, _ = down => {} }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn pre_handshake_queue_is_bounded() {
        assert!(pending_over_limit(false, MAX_PENDING_FRAMES + 1, 0));
        assert!(!pending_over_limit(false, MAX_PENDING_FRAMES, 0));
        // Byte cap applies even once open.
        assert!(pending_over_limit(true, 0, MAX_PENDING_BYTES + 1));
        assert!(!pending_over_limit(true, 500, 1024));
    }

    #[test]
    fn handshake_and_receive_deadlines_fire() {
        let t0 = Instant::now();
        assert!(!handshake_expired(false, t0, t0 + Duration::from_secs(9)));
        assert!(handshake_expired(false, t0, t0 + HANDSHAKE_DEADLINE));
        assert!(!handshake_expired(true, t0, t0 + Duration::from_secs(60)));
        assert!(!rx_timed_out(None, t0 + Duration::from_secs(60)));
        assert!(!rx_timed_out(Some(t0), t0 + Duration::from_secs(9)));
        assert!(rx_timed_out(Some(t0), t0 + RX_TIMEOUT));
    }
}
