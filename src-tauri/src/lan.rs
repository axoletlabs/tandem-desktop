use std::{
    collections::HashMap,
    io,
    net::{Ipv4Addr, SocketAddrV4, UdpSocket},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, Ordering},
    },
    time::Duration,
};

use serde::Serialize;
use tauri::{State, ipc::Channel};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::{OwnedSemaphorePermit, Semaphore, mpsc, oneshot},
    time::{sleep, timeout},
};

const MAX_FRAME_BYTES: usize = 2 * 1024 * 1024;
const CONNECTION_TIMEOUT: Duration = Duration::from_secs(5);
const PEER_IDLE_TIMEOUT: Duration = Duration::from_secs(40);
const PEER_DRAIN_GRACE: Duration = Duration::from_millis(250);

#[derive(Clone, Default)]
pub struct LanSockets(Arc<Pool>);

#[derive(Default)]
struct Pool {
    next_id: AtomicU32,
    sockets: Mutex<HashMap<u32, SocketEntry>>,
    listeners: Mutex<HashMap<u32, ListenerControl>>,
}

struct SocketEntry {
    listener: Option<u32>,
    write: mpsc::Sender<Vec<u8>>,
}

struct ListenerControl {
    stop: oneshot::Sender<()>,
    stopped: oneshot::Receiver<()>,
}

#[derive(Clone, Serialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum SocketEvent {
    Open { id: u32 },
    Message { id: u32, text: String },
    Close { id: u32, reason: Option<&'static str> },
    ListenerError { reason: &'static str },
}

#[derive(Serialize)]
pub struct ListenerInfo {
    id: u32,
    address: Option<Ipv4Addr>,
    port: u16,
}

fn next_id(pool: &Pool) -> u32 {
    pool.next_id.fetch_add(1, Ordering::Relaxed)
}

#[tauri::command]
pub async fn room_socket_listen(
    port: u16,
    events: Channel<SocketEvent>,
    sockets: State<'_, LanSockets>,
) -> Result<ListenerInfo, String> {
    let listener = TcpListener::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, port))
        .await
        .map_err(|error| {
            if error.kind() == io::ErrorKind::AddrInUse {
                format!("Port {port} is already in use. Close the other room and try again.")
            } else {
                "Could not start the LAN room.".to_string()
            }
        })?;
    let port = listener.local_addr().map_err(|error| error.to_string())?.port();
    let address = tauri::async_runtime::spawn_blocking(lan_address).await.ok().flatten();
    let pool = sockets.0.clone();
    let id = next_id(&pool);
    let (stop, mut stopped) = oneshot::channel();
    let (done, listener_closed) = oneshot::channel();
    pool.listeners.lock().unwrap().insert(id, ListenerControl { stop, stopped: listener_closed });
    let connections = Arc::new(Semaphore::new(16));
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut stopped => break,
                result = listener.accept() => match result {
                    Ok((socket, _)) => {
                        if let Ok(permit) = connections.clone().try_acquire_owned() {
                            spawn_socket(pool.clone(), socket, events.clone(), Some((id, permit)));
                        }
                    }
                    Err(error) if matches!(
                        error.kind(), io::ErrorKind::Interrupted | io::ErrorKind::ConnectionAborted
                            | io::ErrorKind::ConnectionReset | io::ErrorKind::WouldBlock
                    ) => sleep(Duration::from_millis(20)).await,
                    Err(_) => {
                        let _ = events.send(SocketEvent::ListenerError {
                            reason: "The LAN listener stopped accepting connections.",
                        });
                        break;
                    }
                }
            }
        }
        drop(listener);
        pool.listeners.lock().unwrap().remove(&id);
        let _ = done.send(());
        sleep(PEER_DRAIN_GRACE).await;
        pool.sockets.lock().unwrap().retain(|_, entry| entry.listener != Some(id));
    });
    Ok(ListenerInfo { id, address, port })
}

#[tauri::command]
pub async fn room_socket_stop_listener(id: u32, sockets: State<'_, LanSockets>) -> Result<(), String> {
    let control = sockets.0.listeners.lock().unwrap().remove(&id);
    if let Some(ListenerControl { stop, stopped }) = control {
        let _ = stop.send(());
        let _ = stopped.await;
    }
    Ok(())
}

#[tauri::command]
pub async fn room_socket_connect(
    host: String,
    port: u16,
    events: Channel<SocketEvent>,
    sockets: State<'_, LanSockets>,
) -> Result<(), String> {
    if port == 0 || host.len() > 253 || host.is_empty()
        || !host.bytes().all(|byte| byte.is_ascii_alphanumeric() || b".-".contains(&byte))
    {
        return Err("The LAN address is invalid.".into());
    }
    let stream = timeout(CONNECTION_TIMEOUT, TcpStream::connect((host.as_str(), port)))
        .await
        .ok()
        .and_then(Result::ok)
        .ok_or_else(|| format!("Could not reach {host}:{port}. Check that both devices are on the same network."))?;
    spawn_socket(sockets.0.clone(), stream, events, None);
    Ok(())
}

#[tauri::command]
pub fn room_socket_send(id: u32, text: String, sockets: State<'_, LanSockets>) -> Result<(), String> {
    if text.len() > MAX_FRAME_BYTES || text.bytes().any(|byte| matches!(byte, b'\n' | b'\r')) {
        return Err("The room message is invalid.".into());
    }
    let mut bytes = text.into_bytes();
    bytes.push(b'\n');
    let pool = sockets.0.sockets.lock().unwrap();
    pool.get(&id)
        .ok_or_else(|| "The LAN connection is closed.".to_string())?
        .write.try_send(bytes)
        .map_err(|_| "The LAN connection could not accept a message.".to_string())
}

#[tauri::command]
pub fn room_socket_close(id: u32, sockets: State<'_, LanSockets>) {
    sockets.0.sockets.lock().unwrap().remove(&id);
}

fn spawn_socket(
    pool: Arc<Pool>,
    socket: TcpStream,
    events: Channel<SocketEvent>,
    owner: Option<(u32, OwnedSemaphorePermit)>,
) {
    let id = next_id(&pool);
    let _ = socket.set_nodelay(true);
    let (write, receive) = mpsc::channel(32);
    let listener = owner.as_ref().map(|(id, _)| *id);
    pool.sockets.lock().unwrap().insert(id, SocketEntry { listener, write });
    if events.send(SocketEvent::Open { id }).is_err() {
        pool.sockets.lock().unwrap().remove(&id);
        return;
    }
    tauri::async_runtime::spawn(async move {
        let _owner = owner;
        let reason = run_socket(id, socket, &events, receive).await.err();
        pool.sockets.lock().unwrap().remove(&id);
        let _ = events.send(SocketEvent::Close { id, reason });
    });
}

async fn run_socket(
    id: u32,
    stream: TcpStream,
    events: &Channel<SocketEvent>,
    mut receive: mpsc::Receiver<Vec<u8>>,
) -> Result<(), &'static str> {
    let (mut reader, mut writer) = stream.into_split();
    let read = async {
        let mut frame = Vec::new();
        let mut buffer = [0; 8192];
        let mut discarding = false;
        let mut first_frame = true;
        loop {
            let deadline = if first_frame { CONNECTION_TIMEOUT } else { PEER_IDLE_TIMEOUT };
            let count = timeout(deadline, reader.read(&mut buffer))
                .await
                .map_err(|_| "The LAN connection stopped responding.")?
                .map_err(|_| "The LAN connection dropped.")?;
            if count == 0 {
                return Ok(());
            }
            for &byte in &buffer[..count] {
                if byte == b'\n' {
                    if !discarding {
                        let text = String::from_utf8_lossy(&frame);
                        let text = text.trim();
                        if !text.is_empty() {
                            first_frame = false;
                            events.send(SocketEvent::Message { id, text: text.to_owned() })
                                .map_err(|_| "The room window closed.")?;
                        }
                    }
                    discarding = false;
                    frame.clear();
                } else if !discarding {
                    if frame.len() < MAX_FRAME_BYTES {
                        frame.push(byte);
                    } else {
                        discarding = true;
                        frame.clear();
                    }
                }
            }
        }
    };
    let write = async {
        while let Some(bytes) = receive.recv().await {
            timeout(CONNECTION_TIMEOUT, writer.write_all(&bytes))
                .await
                .map_err(|_| "The LAN connection stopped responding.")?
                .map_err(|_| "The LAN connection dropped.")?;
        }
        let _ = writer.shutdown().await;
        Ok(())
    };
    tokio::select! {
        result = read => result,
        result = write => result,
    }
}

/// The IPv4 address phones on the same Wi-Fi can reach this computer on.
pub(crate) fn lan_address() -> Option<Ipv4Addr> {
    let default_address = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok().and_then(|socket| {
        socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).ok()?;
        match socket.local_addr().ok()?.ip() {
            std::net::IpAddr::V4(address) => Some(address),
            _ => None,
        }
    });
    if_addrs::get_if_addrs().ok()?.into_iter().filter_map(|interface| {
        let std::net::IpAddr::V4(address) = interface.ip() else { return None };
        if !interface.is_oper_up() || address.is_loopback() || address.is_link_local() || address.is_unspecified() {
            return None;
        }
        let name = interface.name.to_ascii_lowercase();
        let virtual_interface = ["vethernet", "docker", "vbox", "tailscale", "wireguard", "wg", "vmnet", "tun", "tap"]
            .iter().any(|prefix| name.starts_with(prefix));
        let priority = match (address.is_private(), virtual_interface) {
            (true, false) => 0,
            (true, true) => 1,
            (false, false) => 2,
            (false, true) => 3,
        };
        Some((priority, Some(address) != default_address, address))
    }).min().map(|(_, _, address)| address)
}
