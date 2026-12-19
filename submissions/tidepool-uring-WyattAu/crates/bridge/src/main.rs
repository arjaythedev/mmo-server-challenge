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
    loop {
        let mut out: Vec<Vec<u8>> = Vec::new();
        tokio::select! {
            m = sock.recv() => match m {
                Some(Ok(Message::Binary(b))) => {
                    pending.extend_from_slice(&b);
                    let Ok(used) = tide::proto::for_each_frame(&pending, |_, _| true) else { return };
                    conn.queue(&pending[..used]);
                    pending.drain(..used);
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            },
            r = udp.recv(&mut buf) => {
                let Ok(n) = r else { continue };
                if !conn.on_datagram(&buf[..n], &mut stream) {
                    break;
                }
                if !stream.is_empty() && sock.send(Message::Binary(std::mem::take(&mut stream).into())).await.is_err() {
                    break;
                }
            },
            _ = tick.tick() => {},
        }
        conn.poll(Instant::now(), |d| out.push(d.to_vec()));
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
