unit udp_server;

{$H+}

interface

uses
  sysutils, cpu, core_rules, wire_proto;

type
  TServerConfig = record
    BindAddr: string;
    BasePort: Word;
    NumPorts: Word;
    HotspotSeed: UInt64;
    TerrainPath: string; { '' = the open map }
  end;

procedure RunServer(const Cfg: TServerConfig);

implementation

const
  GRID_CELL  = 50;
  GRID_DIM   = 200; { 10000 / 50 }
  GRID_CELLS = GRID_DIM * GRID_DIM;

  MAX_PLAYERS_CAP = 32768;
  { Session and peer-nonce hash tables: a power of two, indexed with and SessMapMask }
  SESS_MAP_SIZE = 65536;
  SessMapMask = SESS_MAP_SIZE - 1;
  INFO_STRIDE = 32; { bytes per slot in InfoFrames }
  MAX_WORKERS     = 16;
  MAX_PORTS       = 16;
  TX_BATCH        = 64;
  GSO_OFF_STREAK  = 16;
  { Most DGRAM_MAX segments in one GSO message: a UDP payload is at most
    65507 bytes (65535 minus the IP and UDP headers), and 46 * 1400 = 64400.
    A larger message is refused with EMSGSIZE. }
  GSO_MAX_SEGS    = 65507 div DGRAM_MAX;
  WORK_UNIT_SIZE  = TX_BATCH; { players of one port per work unit: one full sendmmsg }
  RESEND_TICKS    = 5;
  IDLE_TIMEOUT_MS = 5000;
  HELLO_TIMEOUT_MS = 5000;        { CONNECTed but no HELLO: drop (PROTOCOL.md) }
  MAX_RX_PKTS_PER_TICK = 256;     { per session, per tick (PROTOCOL.md) }
  MAX_RX_BYTES_PER_TICK = 262144; { 256 KB per session, per tick }
  MAX_INQ_PER_PORT = 16384;       { receive queue cap per port; excess is dropped }
  RX_DIRECT_BATCH = 64;           { datagrams per recvmmsg when the workers read the sockets }
  MAX_REL_QUEUE   = 512;
  MAX_OOO_SLOTS   = 16;

{$IFDEF DARWIN}
  CLOCK_MONOTONIC = 6;
  SC_NPROCESSORS_ONLN = 58;
{$ELSE}
  CLOCK_MONOTONIC = 1;
  SC_NPROCESSORS_ONLN = 84;
{$ENDIF}

type
  TTimeSpec = record
    tv_sec: Int64;
    tv_nsec: Int64;
  end;
  PTimeSpec = ^TTimeSpec;

  TThreadFunc = function(Arg: Pointer): Pointer; cdecl;
  TOpaqueSync = array[0..7] of UInt64;
  PInteger = ^Integer;
  PUInt32 = ^UInt32;
  PUInt64 = ^UInt64;
  PSingle = ^Single;

  TPollFd = record
    fd: LongInt;
    events: SmallInt;
    revents: SmallInt;
  end;
  PPollFd = ^TPollFd;

  TSocket = LongInt;
  PSockAddrIn = ^TSockAddrIn;
  TSockAddrIn = record
{$IFDEF DARWIN}
    len: Byte;
    family: Byte;
{$ELSE}
    family: Word;
{$ENDIF}
    port: Word;
    addr: Cardinal;
    zero: array[0..7] of Byte;
  end;

{$IFDEF LINUX}
  TIovec = record
    iov_base: Pointer;
    iov_len: UInt64;
  end;
  TIovecPtr = ^TIovec;

  TMsghdr = record
    msg_name: Pointer;
    msg_namelen: LongWord;
    msg_pad0: LongWord;
    msg_iov: Pointer;
    msg_iovlen: UInt64;
    msg_control: Pointer;
    msg_controllen: UInt64;
    msg_flags: LongInt;
    msg_pad1: LongInt;
  end;

  TMmsghdr = record
    msg_hdr: TMsghdr;
    msg_len: LongWord;
    msg_pad: LongWord;
  end;

  TCmsgUdpSeg = packed record
    cmsg_len: UInt64;
    cmsg_level: LongInt;
    cmsg_type: LongInt;
    seg_size: Word;
    pad: array[0..5] of Byte;
  end;
{$ENDIF}

const
  POLLIN = 1;
  AF_INET = 2;
  SOCK_DGRAM = 2;
  F_GETFL = 3;
  F_SETFL = 4;
  O_NONBLOCK = {$IFDEF DARWIN}$0004{$ELSE}$0800{$ENDIF};
  { Per-call non-blocking. The direct reads rely on this, not on O_NONBLOCK:
    fcntl is variadic, and on arm64 macOS a fixed-argument call passes its
    third argument where fcntl doesn't look, so the flag is not set there }
  MSG_DONTWAIT = {$IFDEF DARWIN}$80{$ELSE}$40{$ENDIF};

function c_clock_gettime(clk_id: LongInt; tp: PTimeSpec): LongInt; cdecl; external 'c' name 'clock_gettime';
function c_nanosleep(req, rem: PTimeSpec): LongInt; cdecl; external 'c' name 'nanosleep';
function c_poll(fds: PPollFd; nfds: LongWord; timeout: LongInt): LongInt; cdecl; external 'c' name 'poll';
function c_socket(domain, stype, protocol: LongInt): LongInt; cdecl; external 'c' name 'socket';
function c_bind(s: LongInt; addr: Pointer; addrlen: LongWord): LongInt; cdecl; external 'c' name 'bind';
function c_fcntl(fd, cmd, arg: LongInt): LongInt; cdecl; external 'c' name 'fcntl';
function c_inet_pton(af: LongInt; src: PChar; dst: Pointer): LongInt; cdecl; external 'c' name 'inet_pton';
function c_recvfrom(s: LongInt; buf: Pointer; len: LongInt; flags: LongInt; src: Pointer; srclen: Pointer): Int64; cdecl; external 'c' name 'recvfrom';
function c_sendto(s: LongInt; buf: Pointer; len: LongInt; flags: LongInt; dst: Pointer; dstlen: LongInt): Int64; cdecl; external 'c' name 'sendto';
{$IFDEF LINUX}
function c_sendmmsg(sockfd: LongInt; msgvec: Pointer; vlen: LongWord; flags: LongInt): LongInt; cdecl; external 'c' name 'sendmmsg';
function c_recvmmsg(sockfd: LongInt; msgvec: Pointer; vlen: LongWord; flags: LongInt; timeout: Pointer): LongInt; cdecl; external 'c' name 'recvmmsg';
function c_errno_location: PInteger; cdecl; external 'c' name '__errno_location';
function c_connect(s: LongInt; addr: Pointer; addrlen: LongWord): LongInt; cdecl; external 'c' name 'connect';
function c_sched_getaffinity(pid: LongInt; size: UInt64; mask: Pointer): LongInt; cdecl; external 'c' name 'sched_getaffinity';
function c_sched_setaffinity(pid: LongInt; size: UInt64; mask: Pointer): LongInt; cdecl; external 'c' name 'sched_setaffinity';
{$ENDIF}
function c_setsockopt(s: LongInt; level, optname: LongInt; optval: Pointer; optlen: LongInt): LongInt; cdecl; external 'c' name 'setsockopt';
function c_getsockopt(s: LongInt; level, optname: LongInt; optval: Pointer; optlen: Pointer): LongInt; cdecl; external 'c' name 'getsockopt';
function c_sysconf(name: LongInt): Int64; cdecl; external 'c' name 'sysconf';
function c_getentropy(buf: Pointer; buflen: LongWord): LongInt; cdecl; external 'c' name 'getentropy';
function c_pthread_create(var thread: Pointer; attr: Pointer; start_routine: TThreadFunc; arg: Pointer): LongInt; cdecl; external 'c' name 'pthread_create';
function c_pthread_mutex_init(mutex: Pointer; attr: Pointer): LongInt; cdecl; external 'c' name 'pthread_mutex_init';
function c_pthread_mutex_lock(mutex: Pointer): LongInt; cdecl; external 'c' name 'pthread_mutex_lock';
function c_pthread_mutex_unlock(mutex: Pointer): LongInt; cdecl; external 'c' name 'pthread_mutex_unlock';
function c_pthread_cond_init(cond: Pointer; attr: Pointer): LongInt; cdecl; external 'c' name 'pthread_cond_init';
function c_pthread_cond_wait(cond, mutex: Pointer): LongInt; cdecl; external 'c' name 'pthread_cond_wait';
function c_pthread_cond_signal(cond: Pointer): LongInt; cdecl; external 'c' name 'pthread_cond_signal';
function c_pthread_cond_broadcast(cond: Pointer): LongInt; cdecl; external 'c' name 'pthread_cond_broadcast';

const
  SOL_SOCKET = {$IFDEF DARWIN}$FFFF{$ELSE}1{$ENDIF};
  SO_SNDBUF  = {$IFDEF DARWIN}$1001{$ELSE}7{$ENDIF};
  SO_RCVBUF  = {$IFDEF DARWIN}$1002{$ELSE}8{$ENDIF};
{$IFDEF LINUX}
  EINTR           = 4;
  EAGAIN          = 11;
  POLLOUT         = 4;
  IPPROTO_IP      = 0;
  IP_MTU_DISCOVER = 10;
  IP_PMTUDISC_DO  = 2;
  SOL_UDP         = 17;
  UDP_SEGMENT     = 103;
{$ENDIF}

type
  TS4 = vector[4] of Single;
  TS8 = vector[8] of Single;

  TRelOut = record
    Seq: UInt32;
    Len: Word;
    SentTick: UInt32;
    NeverSent: Boolean;
    Data: array of Byte;
  end;

  TOooSlot = record
    Valid: Boolean;
    Seq: UInt32;
    Len: Word;
    Data: array[0..REL_MAX - 1] of Byte;
  end;

  TPlayer = record
    Active: Boolean;
    Welcomed: Boolean;
    DropRequested: Boolean;
    SessionId: UInt32;
    SockIdx: Integer;
    Peer: TSockAddrIn;
    ConnectNonce: UInt64;
    LastHeardMs: UInt64;
    ConnectMs: UInt64;
    RxTick: UInt32;
    RxPkts: Integer;
    RxBytes: Integer;

    PlayerId: UInt32;
    Name: string;
    LastMoveSeq: UInt32;
    HasUsed: Boolean;
    LastUseTick: UInt32;
    Balance: UInt64;
    SurgeScore: UInt64;
    Charges: Byte;
    PulseFlashTicks: Byte;
    HasChatted: Boolean;
    LastChatTick: UInt32;
    HasPulsed: Boolean;
    LastPulseTick: UInt32;
    Layer: Byte;
    Flags: Byte;

    AckToSend: UInt32;
    RelNext: UInt32;
    RelHead: Integer;
    RelCount: Integer;
    RelOut: array of TRelOut;
    OooIn: array of TOooSlot;

    VisSlots: array of Integer;
    VisIds: array of UInt32;
    VisCount: Integer;
  end;

  TWorkerScratch = record
    { Per observed slot, for the player being processed: (stamp shl 32) or
      the id seen there. Stamp CurStamp = was in view last tick, CurStamp + 1
      = in view this tick; CurStamp steps by 2. Carrying the id means a slot
      reused by another player never matches, so no liveness lookup is needed. }
    Mark: array of UInt64;
    CurStamp: UInt32;
    { This tick's STATE records, already in wire format (13 bytes each) }
    StateBytes: array of Byte;
    { Near-tick hits (grid entries) of the row being scanned }
    Hits: array of Integer;
    LeaveScratch: array of UInt32;
    { Outgoing datagrams, written in place at a DGRAM_MAX stride: a player's
      datagrams are consecutive, so each GSO message is one slice of it.
      Pending messages hold offsets (TxOffs), turned into pointers when sent,
      so the arena may grow while they wait. Reset when nothing is pending. }
    Arena: array of Byte;
    ArenaPos: Integer;
    { The pending batch: TxCount messages, all for socket TxPort. Work units
      are cut per port and flushed at their end, so one batch per worker is
      enough; a player of another port flushes the batch first. }
    TxCount, TxPort: Integer;
    { Tick log counters (P3MMO_TICKLOG), summed and cleared by the main thread }
    StNewVis, StLeaves, StStates, StMsgs, StEagain, StDropped: Integer;
    StSendUs, StBusyUs: UInt64;
    StSendBytes, StProbeUs, StProbeBytes: UInt64;
    { GSO messages refused in a row, and in all (see GsoDisabled) }
    GsoFailStreak, GsoFallbacks: Integer;
    StProbeMsgs: Integer;
{$IFDEF LINUX}
    { Entry C's header points at TxPeers[C] and TxIovs[C], and its GSO
      control at TxCmsgs[C]; set once (InitTxMsgs), not per message }
    TxOffs: array[0..TX_BATCH - 1] of Integer;
    TxPeers: array[0..TX_BATCH - 1] of TSockAddrIn;
    TxIovs: array[0..TX_BATCH - 1] of TIovec;
    TxMsgs: array[0..TX_BATCH - 1] of TMmsghdr;
    TxCmsgs: array[0..TX_BATCH - 1] of TCmsgUdpSeg;
    { Message carries no reliable frame (only those may go to the TX probe) }
    TxStateOnly: array[0..TX_BATCH - 1] of Boolean;
    { recvmmsg headers for this worker's share of the socket reads }
    RxIovs: array[0..RX_DIRECT_BATCH - 1] of TIovec;
    RxMsgs: array[0..RX_DIRECT_BATCH - 1] of TMmsghdr;
    ProbeThis: Boolean;
{$ENDIF}
  end;

  TRxPacket = record
    Peer: TSockAddrIn;
    Len: Word;
    Data: array[0..DGRAM_MAX + 63] of Byte;
  end;
  PRxPacket = ^TRxPacket;

  TPortRxQueue = record
    Mutex: TOpaqueSync;
    InQ: array of TRxPacket;
    InCount: Integer;
    DrainQ: array of TRxPacket;
    DrainCount: Integer;   { packets read into DrainQ this tick (no receive threads) }
  end;

var
  pas_threads_started: LongInt; external name '__pas_threads_started';
  Sockets: array of TSocket;
  Players: array of TPlayer;
  MaxSlotUsed: Integer = -1;
  FreeSlots: array of Integer;
  FreeCount: Integer = 0;

  { SessionId -> Slot hash map (open addressing, power of 2) }
  SessMapKeys: array of UInt32;
  SessMapVals: array of Integer;

  { (Peer, Nonce) -> Slot hash map for O(1) K_CONNECT retry lookup }
  PeerNonceKeys: array of UInt64;
  PeerNonceVals: array of Integer;

  { Per-port IO receive threads & queues }
  PortRx: array of TPortRxQueue;
  IoThreadIds: array of Integer;
  IoThreads: array of Pointer;

  { SoA movement & flat counting-sort spatial grid }
  UseAvx2: Boolean = False;
{$IFDEF LINUX}
  { Set if the kernel refuses GSO_OFF_STREAK GSO messages in a row on one
  worker (it has no UDP_SEGMENT); a single refused message only falls back
  for itself. Never cleared. }
  GsoDisabled: Boolean = False;
  GsoFallbackLogged: Boolean = False;
  { Segments per GSO message; P3MMO_GSO_SEGS (1..64) overrides it, for
    testing the per-message fallback with oversized messages }
  GsoMaxSegs: Integer = GSO_MAX_SEGS;
{$ENDIF}
  LeaderboardPending: Boolean = False;
  LeaderboardLen: Integer = 0;
  LeaderboardBuf: array[0..255] of Byte;
  PosX: array[0..MAX_PLAYERS_CAP - 1] of Single;
  PosY: array[0..MAX_PLAYERS_CAP - 1] of Single;
  NormDx: array[0..MAX_PLAYERS_CAP - 1] of Single;
  NormDy: array[0..MAX_PLAYERS_CAP - 1] of Single;
  PlayerCell: array[0..MAX_PLAYERS_CAP - 1] of Integer;
  { PlayerId of the slot's occupant if it is active and welcomed, else 0.
    A compact copy (128 KB, stays in cache) of what the grid scans for chat and
    pulse check, instead of reading the large TPlayer record. }
  LiveId: array[0..MAX_PLAYERS_CAP - 1] of UInt32;
  { Terrain layer of each slot (a copy of Players[].Layer for the movement
    pass), and how many players are off layer 0 }
  LayerOf: array[0..MAX_PLAYERS_CAP - 1] of Byte;
  { Each welcomed player's INFO frame, built once at HELLO, so a viewer who
    sees them appear copies 8 + name bytes from this compact table instead of
    reading their player record and name string (names are at most 16
    characters, so a frame is at most 24 bytes) }
  InfoFrames: array[0..MAX_PLAYERS_CAP * INFO_STRIDE - 1] of Byte;
  InfoLen: array[0..MAX_PLAYERS_CAP - 1] of Byte;
  NumOffLayer0: Integer = 0;
  { Movement scratch: the players off layer 0 and where they stood }
  OffSlots: array[0..MAX_PLAYERS_CAP - 1] of Integer;
  OffX, OffY: array[0..MAX_PLAYERS_CAP - 1] of Single;

  CellCounts: array[0..GRID_CELLS - 1] of Integer;
  CellStart: array[0..GRID_CELLS - 1] of Integer;
  CellCursor: array[0..GRID_CELLS - 1] of Integer;
  GridX: array[0..MAX_PLAYERS_CAP - 1] of Single;
  GridY: array[0..MAX_PLAYERS_CAP - 1] of Single;
  GridSlot: array[0..MAX_PLAYERS_CAP - 1] of Integer;
  GridId: array[0..MAX_PLAYERS_CAP - 1] of UInt32;
  GridFlags: array[0..MAX_PLAYERS_CAP - 1] of Byte;
  { Tick the grid entry's player was welcomed (see the survey scheme) }
  GridJoin: array[0..MAX_PLAYERS_CAP - 1] of UInt32;
  { Each grid entry's STATE record, ready in wire format (13 bytes, in grid
    order), so a hit is a copy and consecutive hits one Move. 16 spare bytes:
    a single record is copied as two 8-byte words. }
  GridRec: array[0..MAX_PLAYERS_CAP * STATE_REC_SIZE + 15] of Byte;
  { Each slot's grid entry this tick, and the latest join tick in the grid }
  PlayerGridK: array[0..MAX_PLAYERS_CAP - 1] of Integer;
  GridLastJoin: UInt32 = 0;
  { Set bits of each byte, ascending, and how many: a distance mask becomes
    up to 8 hit indices with 8 stores and no branch per hit }
  NearBits: array[0..255, 0..7] of Byte;
  NearCnt: array[0..255] of Byte;
  { Survey scheme (P3MMO_SURVEY, on by default). A viewer's full visibility
    pass (up to 155 units: INFO, LEAVE, far and near records) runs every 4th
    tick, staggered by when the viewer joined; on the 3 ticks between, only
    the cells within 50 units are scanned and their records sent. Movement is
    at most 5 units a tick, so anyone within 50 now was within 80 at the last
    survey and is already in view, unless welcomed since: those are looked up
    among the entries added since the survey. Far records still go out every
    4th tick, entering and leaving view take at most 3 ticks extra (4 allowed),
    and nothing beyond 155 is ever sent. }
  SurveyMode: Boolean = True;
  { P3MMO_IOTHREADS=1: one receive thread per port queues packets under a
    lock, as before. Otherwise the workers read the sockets at the start of
    each tick, a port at a time (no extra threads to preempt them) }
  IoThreadsOn: Boolean = False;
  { P3MMO_UNITS=port: work units ordered port by port (all of port 0 first),
    as before. Otherwise they alternate across the ports }
  UnitsByPort: Boolean = False;
  JoinTickOf: array[0..MAX_PLAYERS_CAP - 1] of UInt32;
  SurveyNext: array[0..MAX_PLAYERS_CAP - 1] of UInt32;
  SurveyLast: array[0..MAX_PLAYERS_CAP - 1] of UInt32;
  VisAtSurvey: array[0..MAX_PLAYERS_CAP - 1] of Integer;

  { Worker pool & per-worker scratch buffers }
  NumWorkers: Integer = 1;
  { CPU each worker pins itself to (-1 = not pinned) }
  WorkerCpu: array[0..MAX_WORKERS - 1] of Integer;
  WorkerScratch: array[0..MAX_WORKERS - 1] of TWorkerScratch;
  WorkerIds: array[0..MAX_WORKERS - 1] of Integer;
  WorkerThreads: array[0..MAX_WORKERS - 1] of Pointer;
  WorkMutex: TOpaqueSync;
  WorkStartCond: TOpaqueSync;
  WorkDoneCond: TOpaqueSync;
  WorkGen: UInt32 = 0;
  { Work units: the tick's welcomed players grouped by port, in chunks of
    WORK_UNIT_SIZE, so a worker can send each unit as soon as it is built }
  PortCounts: array of Integer;
  PortCursor: array of Integer;
  WorkSlots: array[0..MAX_PLAYERS_CAP - 1] of Integer;
  WorkUnitStart: array of Integer;
  WorkUnitEnd: array of Integer;
  WorkUnitPort: array of Integer;
  WorkUnitCount: Integer = 0;
  WorkNextUnit: Integer = 0;
  WorkersDone: Integer = 0;
  { What a dispatch asks of the workers: 0 = the tick's work units,
    1 = read the sockets into the drain queues (WorkNextUnit counts ports) }
  WorkPhase: Integer = 0;

  CookieSecret: UInt64;
  NextSessionId: UInt32 = 1;
  NextPlayerId: UInt32 = 1;
  Hotspot: THotspotState;
  Tick: UInt32 = 0;
  SpawnRng: TSplitMix64;

  { Overload valve, off unless P3MMO_SKIP_LATE_MS is set (challenge issue #21).
    A tick that starts at least SkipAfterMs late is simulated but not sent:
    every player misses that one TICK_END and the loop is back on schedule.
    A token bucket in thousandths of a token caps it at 0.3% of ticks
    (3 per tick, 1000 per skip, burst of 3 skips), never two in a row, so a
    reply waiting in a resend queue is delayed one tick at most. }
  SkipAfterMs: UInt64 = 0;
  SkipTokens: Integer = 0;
  SkipPrevSilent: Boolean = False;
  SilentTicks: UInt64 = 0;
  { Tick log: a line for every tick slower than TickLogUs (P3MMO_TICKLOG=<ms>) }
  TickLogUs: UInt64 = 0;
  TickRxPkts: Integer = 0;
  { TX probe (P3MMO_TXPROBE=a.b.c.d:port:every): every Nth tick, the first
    work unit of port 0 sends its state-only messages to that address instead,
    out of a real NIC, to time the send path without loopback's receive work }
  ProbeEvery: Integer = 0;
  ProbeAddr: TSockAddrIn;
  ProbeUnit: Integer = -1;

const
  SKIP_TOKENS_PER_TICK = 3;
  SKIP_TOKEN_COST = 1000;
  SKIP_TOKEN_MAX = 3000;

function NowUs: UInt64;
var
  Ts: TTimeSpec;
begin
  c_clock_gettime(CLOCK_MONOTONIC, @Ts);
  Result := UInt64(Ts.tv_sec) * 1000000 + UInt64(Ts.tv_nsec div 1000);
end;

function NowMs: UInt64;
var
  Ts: TTimeSpec;
begin
  c_clock_gettime(CLOCK_MONOTONIC, @Ts);
  Result := UInt64(Ts.tv_sec) * 1000 + UInt64(Ts.tv_nsec div 1000000);
end;

{ Called once per tick, before it runs, with how late it starts.
  Proved by verify.sh: the bucket stays in range, each skip is paid for by
  SKIP_TOKEN_COST tokens, only a late enough tick is skipped, and never two
  ticks in a row. }
function SkipThisTick(LateMs: UInt64): Boolean;
  modifies SkipTokens, SkipPrevSilent;
  requires (SkipTokens >= 0) and (SkipTokens <= SKIP_TOKEN_MAX);
  ensures (SkipTokens >= 0) and (SkipTokens <= SKIP_TOKEN_MAX);
  ensures Result implies ((SkipAfterMs > 0) and (LateMs >= SkipAfterMs));
  ensures Result implies (not old(SkipPrevSilent));
  ensures Result implies (SkipTokens + SKIP_TOKEN_COST <= old(SkipTokens) + SKIP_TOKENS_PER_TICK);
  ensures (SkipAfterMs > 0) implies (SkipPrevSilent = Result);
begin
  Result := False;
  if SkipAfterMs = 0 then Exit;
  Inc(SkipTokens, SKIP_TOKENS_PER_TICK);
  if SkipTokens > SKIP_TOKEN_MAX then SkipTokens := SKIP_TOKEN_MAX;
  if (not SkipPrevSilent) and (LateMs >= SkipAfterMs) and (SkipTokens >= SKIP_TOKEN_COST) then
  begin
    Dec(SkipTokens, SKIP_TOKEN_COST);
    Result := True;
  end;
  SkipPrevSilent := Result;
end;

procedure SleepUntilMs(TargetMs: UInt64);
var
  Cur: UInt64;
  Diff: UInt64;
  Req: TTimeSpec;
begin
  Cur := NowMs;
  if Cur >= TargetMs then Exit;
  Diff := TargetMs - Cur;
  Req.tv_sec := Int64(Diff div 1000);
  Req.tv_nsec := Int64((Diff mod 1000) * 1000000);
  c_nanosleep(@Req, nil);
end;

function Mix64(X: UInt64): UInt64;
begin
  {$PUSH}{$Q-}{$R-}
  X := (X xor (X shr 30)) * UInt64($BF58476D1CE4E5B9);
  X := (X xor (X shr 27)) * UInt64($94D049BB133111EB);
  Result := X xor (X shr 31);
  {$POP}
end;

function ComputeCookie(Nonce: UInt64; const Peer: TSockAddrIn): UInt64;
var
  H: UInt64;
begin
  {$PUSH}{$Q-}{$R-}
  H := CookieSecret xor Nonce;
  H := Mix64(H xor UInt64(Peer.addr));
  H := Mix64(H xor UInt64(Peer.port));
  Result := H;
  {$POP}
end;

procedure InitServerState(const Cfg: TServerConfig);
var
  TerrainErr: string;
  I, Sz: Integer;
  Cpus: Int64;
{$IFDEF LINUX}
  CpuSet: array[0..15] of UInt64; { 1024-bit cpu_set_t }
  CpuList: array[0..1023] of Integer;
  NCpu: Integer;
{$ENDIF}
begin
  SetLength(Players, MAX_PLAYERS_CAP);
  SetLength(FreeSlots, MAX_PLAYERS_CAP);
  UseAvx2 := CpuHas(cfAVX2);
  FreeCount := 0;
  for I := MAX_PLAYERS_CAP - 1 downto 0 do
  begin
    Players[I].Active := False;
    Players[I].VisCount := 0;
    LiveId[I] := 0;
    NormDx[I] := 0.0;
    NormDy[I] := 0.0;
    FreeSlots[FreeCount] := I;
    Inc(FreeCount);
  end;

  for I := 0 to MAX_WORKERS - 1 do
    WorkerCpu[I] := -1;
  Cpus := c_sysconf(SC_NPROCESSORS_ONLN);
{$IFDEF LINUX}
  { One worker per CPU we may run on (the affinity mask, e.g. under taskset or
    a cgroup), each pinned to its own CPU so workers don't migrate or pile up.
    P3MMO_PIN=0 keeps the worker count but turns pinning off. }
  FillChar(CpuSet, SizeOf(CpuSet), 0);
  if c_sched_getaffinity(0, SizeOf(CpuSet), @CpuSet) = 0 then
  begin
    NCpu := 0;
    for I := 0 to High(CpuList) do
      if (CpuSet[I shr 6] and (UInt64(1) shl (I and 63))) <> 0 then
      begin
        CpuList[NCpu] := I;
        Inc(NCpu);
      end;
    if NCpu > 0 then
    begin
      Cpus := NCpu;
      if Cpus > MAX_WORKERS then Cpus := MAX_WORKERS;
      if GetEnvironmentVariable('P3MMO_PIN') <> '0' then
        for I := 0 to Integer(Cpus) - 1 do
          WorkerCpu[I] := CpuList[I];
    end;
  end;
{$ENDIF}
  if Cpus < 1 then Cpus := 1;
  if Cpus > MAX_WORKERS then Cpus := MAX_WORKERS;
  NumWorkers := Integer(Cpus);

  for I := 0 to NumWorkers - 1 do
  begin
    SetLength(WorkerScratch[I].Mark, MAX_PLAYERS_CAP);
    WorkerScratch[I].CurStamp := 0;
    SetLength(WorkerScratch[I].StateBytes, 1024 * STATE_REC_SIZE);
    SetLength(WorkerScratch[I].Hits, 1024);
    SetLength(WorkerScratch[I].LeaveScratch, 1024);
    SetLength(WorkerScratch[I].Arena, 256 * DGRAM_MAX);
    WorkerScratch[I].ArenaPos := 0;
    WorkerScratch[I].TxCount := 0;
    WorkerScratch[I].TxPort := -1;
  end;

  Sz := SESS_MAP_SIZE;
  SetLength(SessMapKeys, Sz);
  SetLength(SessMapVals, Sz);
  SetLength(PeerNonceKeys, Sz);
  SetLength(PeerNonceVals, Sz);
  for I := 0 to Sz - 1 do
  begin
    SessMapKeys[I] := 0;
    SessMapVals[I] := -1;
    PeerNonceKeys[I] := 0;
    PeerNonceVals[I] := -1;
  end;

  { Cookie secret from the OS CSPRNG, so cookies can't be predicted from the
    start time and the public hotspot seed. Fall back only if that fails. }
  if c_getentropy(@CookieSecret, SizeOf(CookieSecret)) <> 0 then
    CookieSecret := Mix64(NowMs xor Cfg.HotspotSeed xor UInt64($A5A5A5A55A5A5A5A));
  SplitMixInit(SpawnRng, Cfg.HotspotSeed xor UInt64($123456789ABCDEF0));
  TerrainErr := TerrainLoad(Cfg.TerrainPath);
  if TerrainErr <> '' then
  begin
    WriteLn(TerrainErr);
    Halt(1);
  end;
  HotspotInit(Hotspot, Cfg.HotspotSeed);
  FillChar(CellCounts[0], SizeOf(CellCounts), 0);
end;

procedure SessMapPut(SessId: UInt32; Slot: Integer);
var
  Idx: Integer;
begin
  Idx := Integer(SessId) and SessMapMask;
  while (SessMapKeys[Idx] <> 0) and (SessMapKeys[Idx] <> SessId) do
    Idx := (Idx + 1) and SessMapMask;
  SessMapKeys[Idx] := SessId;
  SessMapVals[Idx] := Slot;
end;

function SessMapGet(SessId: UInt32): Integer;
  requires (Length(SessMapKeys) = SESS_MAP_SIZE) and (Length(SessMapVals) = SESS_MAP_SIZE);
var
  Idx: Integer;
begin
  if SessId = 0 then Exit(-1);
  Idx := Integer(SessId) and SessMapMask;
  while SessMapKeys[Idx] <> 0 do
  begin
    invariant (Idx >= 0) and (Idx <= SessMapMask);
    if SessMapKeys[Idx] = SessId then
      Exit(SessMapVals[Idx]);
    Idx := (Idx + 1) and SessMapMask;
  end;
  Result := -1;
end;

procedure SessMapRemove(SessId: UInt32);
var
  Idx, NextIdx, Home: Integer;
begin
  if SessId = 0 then Exit;
  Idx := Integer(SessId) and SessMapMask;
  while SessMapKeys[Idx] <> 0 do
  begin
    if SessMapKeys[Idx] = SessId then
    begin
      { Backward shift deletion }
      NextIdx := (Idx + 1) and SessMapMask;
      while SessMapKeys[NextIdx] <> 0 do
      begin
        Home := Integer(SessMapKeys[NextIdx]) and SessMapMask;
        if ((NextIdx > Idx) and ((Home <= Idx) or (Home > NextIdx))) or
           ((NextIdx < Idx) and ((Home <= Idx) and (Home > NextIdx))) then
        begin
          SessMapKeys[Idx] := SessMapKeys[NextIdx];
          SessMapVals[Idx] := SessMapVals[NextIdx];
          Idx := NextIdx;
        end;
        NextIdx := (NextIdx + 1) and SessMapMask;
      end;
      SessMapKeys[Idx] := 0;
      SessMapVals[Idx] := -1;
      Exit;
    end;
    Idx := (Idx + 1) and SessMapMask;
  end;
end;

function PeerNonceHash(const Peer: TSockAddrIn; Nonce: UInt64): UInt64;
begin
  {$PUSH}{$Q-}{$R-}
  Result := Mix64(Nonce xor (UInt64(Peer.addr) shl 16) xor UInt64(Peer.port));
  if Result = 0 then Result := 1;
  {$POP}
end;

procedure PeerNoncePut(Key: UInt64; Slot: Integer);
var
  Idx: Integer;
begin
  Idx := Integer(Key) and SessMapMask;
  while (PeerNonceKeys[Idx] <> 0) and (PeerNonceKeys[Idx] <> Key) do
    Idx := (Idx + 1) and SessMapMask;
  PeerNonceKeys[Idx] := Key;
  PeerNonceVals[Idx] := Slot;
end;

procedure PeerNonceRemove(Key: UInt64);
var
  Idx, NextIdx, Home: Integer;
begin
  if Key = 0 then Exit;
  Idx := Integer(Key) and SessMapMask;
  while PeerNonceKeys[Idx] <> 0 do
  begin
    if PeerNonceKeys[Idx] = Key then
    begin
      NextIdx := (Idx + 1) and SessMapMask;
      while PeerNonceKeys[NextIdx] <> 0 do
      begin
        Home := Integer(PeerNonceKeys[NextIdx]) and SessMapMask;
        if ((NextIdx > Idx) and ((Home <= Idx) or (Home > NextIdx))) or
           ((NextIdx < Idx) and ((Home <= Idx) and (Home > NextIdx))) then
        begin
          PeerNonceKeys[Idx] := PeerNonceKeys[NextIdx];
          PeerNonceVals[Idx] := PeerNonceVals[NextIdx];
          Idx := NextIdx;
        end;
        NextIdx := (NextIdx + 1) and SessMapMask;
      end;
      PeerNonceKeys[Idx] := 0;
      PeerNonceVals[Idx] := -1;
      Exit;
    end;
    Idx := (Idx + 1) and SessMapMask;
  end;
end;

function FindSessionByPeerNonce(const Peer: TSockAddrIn; Nonce: UInt64): Integer;
var
  Key: UInt64;
  Idx, Slot: Integer;
begin
  Key := PeerNonceHash(Peer, Nonce);
  Idx := Integer(Key) and SessMapMask;
  while PeerNonceKeys[Idx] <> 0 do
  begin
    if PeerNonceKeys[Idx] = Key then
    begin
      Slot := PeerNonceVals[Idx];
      if (Slot >= 0) and Players[Slot].Active and
         (Players[Slot].ConnectNonce = Nonce) and
         (Players[Slot].Peer.addr = Peer.addr) and
         (Players[Slot].Peer.port = Peer.port) then
        Exit(Slot);
    end;
    Idx := (Idx + 1) and SessMapMask;
  end;
  Result := -1;
end;

{ Proved by verify.sh: the free list stays within its array, and a slot
  handed out is a valid index that MaxSlotUsed covers. }
function AllocPlayerSlot: Integer;
  modifies FreeCount, MaxSlotUsed;
  requires (FreeCount >= 0) and (FreeCount <= Length(FreeSlots));
  requires forall i in 0..FreeCount - 1:
    (FreeSlots[i] >= 0) and (FreeSlots[i] < MAX_PLAYERS_CAP);
  ensures (FreeCount >= 0) and (FreeCount <= Length(FreeSlots));
  ensures (Result = -1) implies ((old(FreeCount) = 0) and (FreeCount = 0));
  ensures (Result <> -1) implies ((FreeCount = old(FreeCount) - 1) and
    (Result >= 0) and (Result < MAX_PLAYERS_CAP) and (MaxSlotUsed >= Result));
begin
  if FreeCount = 0 then Exit(-1);
  Dec(FreeCount);
  Result := FreeSlots[FreeCount];
  if Result > MaxSlotUsed then
    MaxSlotUsed := Result;
end;

procedure FreePlayerSlot(Slot: Integer);
begin
  if not Players[Slot].Active then Exit;
  SessMapRemove(Players[Slot].SessionId);
  PeerNonceRemove(PeerNonceHash(Players[Slot].Peer, Players[Slot].ConnectNonce));
  Players[Slot].Active := False;
  Players[Slot].Welcomed := False;
  LiveId[Slot] := 0;
  if LayerOf[Slot] <> 0 then Dec(NumOffLayer0);
  LayerOf[Slot] := 0;
  Players[Slot].Layer := 0;
  Players[Slot].DropRequested := False;
  NormDx[Slot] := 0.0;
  NormDy[Slot] := 0.0;
  Players[Slot].RelHead := 0;
  Players[Slot].RelCount := 0;
  if Length(Players[Slot].RelOut) > 32 then
    SetLength(Players[Slot].RelOut, 0);
  SetLength(Players[Slot].VisSlots, 0);
  SetLength(Players[Slot].VisIds, 0);
  Players[Slot].VisCount := 0;
  SetLength(Players[Slot].OooIn, 0);
  FreeSlots[FreeCount] := Slot;
  Inc(FreeCount);
  while (MaxSlotUsed >= 0) and (not Players[MaxSlotUsed].Active) do
    Dec(MaxSlotUsed);
end;

{ Double a full resend queue, oldest first. Kept out of AllocReliableBuf:
  its local dynamic array needs an exception frame (_setjmp), which would
  otherwise be set up on every call of that hot routine. }
procedure GrowRelOut(Slot: Integer);
var
  OldCap, I: Integer;
  NewArr: array of TRelOut;
begin
  OldCap := Length(Players[Slot].RelOut);
  SetLength(NewArr, OldCap * 2);
  for I := 0 to Players[Slot].RelCount - 1 do
    NewArr[I] := Players[Slot].RelOut[(Players[Slot].RelHead + I) and (OldCap - 1)];
  Players[Slot].RelOut := NewArr;
  Players[Slot].RelHead := 0;
end;

{ The queue's capacity is a power of two (16, doubled when full), so ring
  positions wrap with a mask. }
function AllocReliableBuf(Slot: Integer; Len: Integer): PByte;
var
  Tail, LastTail, OldCap, OldLen: Integer;
begin
  if (Len <= 0) or (Len > REL_MAX) then Exit(nil);
  OldCap := Length(Players[Slot].RelOut);
  if (OldCap > 0) and (Players[Slot].RelCount > 0) then
  begin
    LastTail := (Players[Slot].RelHead + Players[Slot].RelCount - 1) and (OldCap - 1);
    if Players[Slot].RelOut[LastTail].NeverSent and
       (Integer(Players[Slot].RelOut[LastTail].Len) + Len <= REL_MAX) then
    begin
      OldLen := Integer(Players[Slot].RelOut[LastTail].Len);
      if Length(Players[Slot].RelOut[LastTail].Data) < OldLen + Len then
        SetLength(Players[Slot].RelOut[LastTail].Data, REL_MAX);
      Players[Slot].RelOut[LastTail].Len := Word(OldLen + Len);
      Exit(@Players[Slot].RelOut[LastTail].Data[OldLen]);
    end;
  end;
  if Players[Slot].RelCount >= MAX_REL_QUEUE then
  begin
    Players[Slot].DropRequested := True;
    Exit(nil);
  end;
  if OldCap = 0 then
  begin
    SetLength(Players[Slot].RelOut, 16);
    OldCap := 16;
  end
  else if Players[Slot].RelCount = OldCap then
  begin
    GrowRelOut(Slot);
    OldCap := OldCap * 2;
  end;
  Tail := (Players[Slot].RelHead + Players[Slot].RelCount) and (OldCap - 1);
  Players[Slot].RelOut[Tail].Seq := Players[Slot].RelNext;
  Inc(Players[Slot].RelNext);
  Players[Slot].RelOut[Tail].Len := Word(Len);
  Players[Slot].RelOut[Tail].SentTick := Tick;
  Players[Slot].RelOut[Tail].NeverSent := True;
  if Length(Players[Slot].RelOut[Tail].Data) < Len then
    SetLength(Players[Slot].RelOut[Tail].Data, Len);
  Inc(Players[Slot].RelCount);
  Result := @Players[Slot].RelOut[Tail].Data[0];
end;

procedure EnqueueReliable(Slot: Integer; Data: PByte; Len: Integer);
var
  Dst: PByte;
begin
  Dst := AllocReliableBuf(Slot, Len);
  if Dst <> nil then
    Move(Data^, Dst^, Len);
end;

procedure AckReliable(Slot: Integer; AckSeq: UInt32);
var
  Cap: Integer;
begin
  Cap := Length(Players[Slot].RelOut);
  if Cap = 0 then Exit;
  while Players[Slot].RelCount > 0 do
  begin
    if Players[Slot].RelOut[Players[Slot].RelHead].Seq < AckSeq then
    begin
      Players[Slot].RelHead := (Players[Slot].RelHead + 1) and (Cap - 1);
      Dec(Players[Slot].RelCount);
    end
    else
      Break;
  end;
end;

procedure UpdatePlayerFlags(Slot: Integer); inline;
var
  Tier: Byte;
  S: UInt64;
begin
  S := Players[Slot].SurgeScore;
  if S >= 10000 then Tier := 4
  else if S >= 1000 then Tier := 3
  else if S >= 100 then Tier := 2
  else if S >= 10 then Tier := 1
  else Tier := 0;
  if Players[Slot].PulseFlashTicks > 0 then
    Players[Slot].Flags := Tier or $08
  else
    Players[Slot].Flags := Tier;
end;

{ True if grid entry K (built last tick) still refers to the same welcomed
  player. Between ticks a slot can be freed or reused by a new, unwelcomed one. }
function GridEntryLive(K: Integer): Boolean; inline;
  requires (K >= 0) and (K < MAX_PLAYERS_CAP);
  requires (GridSlot[K] >= 0) and (GridSlot[K] < MAX_PLAYERS_CAP);
  ensures Result = (LiveId[GridSlot[K]] = GridId[K]);
begin
  Result := LiveId[GridSlot[K]] = GridId[K];
end;

const
  { New players appear at least this far from the hotspot, so a joiner never
    lands in the densest crowd (the spawn point is the game's choice). }
  SPAWN_HOTSPOT_CLEAR = 600.0;
  SPAWN_TRIES = 64;

{ A spawn point on a cell that allows layer 0, away from the hotspot when the
  draws allow it }
procedure SpawnPosition(out X, Y: Single);
var
  T: Integer;
  Dx, Dy: Double;
begin
  for T := 1 to SPAWN_TRIES do
  begin
    X := Single(500.0 + 9000.0 * SplitMixDraw(SpawnRng));
    Y := Single(500.0 + 9000.0 * SplitMixDraw(SpawnRng));
    if not TerrainAllowedAt(X, Y, 0) then Continue;
    Dx := X - Hotspot.X;
    Dy := Y - Hotspot.Y;
    if Dx * Dx + Dy * Dy >= SPAWN_HOTSPOT_CLEAR * SPAWN_HOTSPOT_CLEAR then Exit;
  end;
  { Rare: settle for any cell that allows layer 0 }
  while not TerrainAllowedAt(X, Y, 0) do
  begin
    X := Single(500.0 + 9000.0 * SplitMixDraw(SpawnRng));
    Y := Single(500.0 + 9000.0 * SplitMixDraw(SpawnRng));
  end;
end;

procedure HandleClientFrame(Slot: Integer; Op: Byte; Payload: PByte; PayloadLen: Integer);
var
  NameLen, I, Cx, Cy, Gx, Gy, Other, Hits: Integer;
  Seq: UInt32;
  Dx, Dy, Px, Py, Ox, Oy, DistSq: Single;
  Layer: Byte;
  Outcome: Word;
  Reward: UInt64;
  Tmp: array[0..REL_MAX - 1] of Byte;
  FLen: Integer;
  ChatText: string;
  B: Byte;
begin
  if Players[Slot].DropRequested then Exit;

  case Op of
    OP_HELLO:
      begin
        if PayloadLen < 1 then
        begin
          Players[Slot].DropRequested := True;
          Exit;
        end;
        NameLen := Payload[0];
        if PayloadLen <> 1 + NameLen then
        begin
          Players[Slot].DropRequested := True;
          Exit;
        end;
        if not Players[Slot].Welcomed then
        begin
          Players[Slot].PlayerId := NextPlayerId;
          Inc(NextPlayerId);
          Players[Slot].Name := SanitizeNamePtr(@Payload[1], NameLen, Players[Slot].PlayerId);
          SpawnPosition(PosX[Slot], PosY[Slot]);
          NormDx[Slot] := 0.0;
          NormDy[Slot] := 0.0;
          Players[Slot].LastMoveSeq := 0;
          Players[Slot].HasUsed := False;
          Players[Slot].LastUseTick := 0;
          Players[Slot].Balance := 0;
          Players[Slot].SurgeScore := 0;
          Players[Slot].Charges := 1;
          Players[Slot].PulseFlashTicks := 0;
          Players[Slot].HasChatted := False;
          Players[Slot].LastChatTick := 0;
          Players[Slot].HasPulsed := False;
          Players[Slot].LastPulseTick := 0;
          Players[Slot].Layer := 0;
          Players[Slot].Flags := 0;
          JoinTickOf[Slot] := Tick;
          SurveyNext[Slot] := 0;
          SurveyLast[Slot] := 0;
          VisAtSurvey[Slot] := 0;
          Players[Slot].Welcomed := True;
          LiveId[Slot] := Players[Slot].PlayerId;
          if 8 + Length(Players[Slot].Name) <= INFO_STRIDE then
            InfoLen[Slot] := Byte(BuildInfoFrame(@InfoFrames[Slot * INFO_STRIDE],
              Players[Slot].PlayerId, Players[Slot].Name))
          else
            InfoLen[Slot] := 0;

          FLen := BuildWelcomeFrame(@Tmp[0], Players[Slot].PlayerId, Tick, PosX[Slot], PosY[Slot], Players[Slot].Name);
          EnqueueReliable(Slot, @Tmp[0], FLen);

          FLen := BuildHotspotFrame(@Tmp[0], Tick, Single(Hotspot.X), Single(Hotspot.Y), Single(HOTSPOT_RADIUS));
          EnqueueReliable(Slot, @Tmp[0], FLen);

          FLen := BuildExtScoreFrame(@Tmp[0], Players[Slot].SurgeScore, Players[Slot].Charges);
          EnqueueReliable(Slot, @Tmp[0], FLen);
        end;
      end;

    OP_MOVE:
      begin
        if PayloadLen <> 12 then
        begin
          Players[Slot].DropRequested := True;
          Exit;
        end;
        if not Players[Slot].Welcomed then Exit;
        Seq := ReadU32(Payload, 0);
        Dx := ReadF32(Payload, 4);
        Dy := ReadF32(Payload, 8);
        Players[Slot].LastMoveSeq := Seq;
        NormalizeDir(Dx, Dy, NormDx[Slot], NormDy[Slot]);
      end;

    OP_USE:
      begin
        if PayloadLen <> 4 then
        begin
          Players[Slot].DropRequested := True;
          Exit;
        end;
        if not Players[Slot].Welcomed then Exit;
        Seq := ReadU32(Payload, 0);
        if (not Players[Slot].HasUsed) or (Tick - Players[Slot].LastUseTick >= USE_COOLDOWN_TICKS) then
        begin
          Players[Slot].HasUsed := True;
          Players[Slot].LastUseTick := Tick;
          Outcome := RollUseOutcome(SpawnRng, Reward);
          Players[Slot].Balance := Players[Slot].Balance + Reward;
          Players[Slot].SurgeScore := Players[Slot].SurgeScore + Reward;
          if Players[Slot].Charges < 5 then
            Inc(Players[Slot].Charges);
          UpdatePlayerFlags(Slot);
          FLen := BuildResultFrame(@Tmp[0], Seq, Outcome, Players[Slot].Balance);
          EnqueueReliable(Slot, @Tmp[0], FLen);
        end
        else
        begin
          FLen := BuildRejectFrame(@Tmp[0], OP_USE, REJ_USE_COOLDOWN);
          EnqueueReliable(Slot, @Tmp[0], FLen);
        end;
      end;

    OP_LAYER:
      begin
        if PayloadLen <> 5 then
        begin
          Players[Slot].DropRequested := True;
          Exit;
        end;
        if not Players[Slot].Welcomed then Exit;
        { Seq := ReadU32(Payload, 0); }
        Layer := ReadU8(Payload, 4);
        { The map is checked first (reason 16), then whether the layer is
          free (17); our game unlocks no layer, so free is all there is.
          The current layer is a harmless no-op. }
        if Layer <> Players[Slot].Layer then
        begin
          if not TerrainAllowedAt(PosX[Slot], PosY[Slot], Layer) then
          begin
            FLen := BuildRejectFrame(@Tmp[0], OP_LAYER, REJ_LAYER_CELL);
            EnqueueReliable(Slot, @Tmp[0], FLen);
          end
          else if ((TerrainFree shr Layer) and 1) = 0 then
          begin
            FLen := BuildRejectFrame(@Tmp[0], OP_LAYER, REJ_LAYER_LOCKED);
            EnqueueReliable(Slot, @Tmp[0], FLen);
          end
          else
          begin
            if (LayerOf[Slot] = 0) and (Layer <> 0) then Inc(NumOffLayer0)
            else if (LayerOf[Slot] <> 0) and (Layer = 0) then Dec(NumOffLayer0);
            Players[Slot].Layer := Layer;
            LayerOf[Slot] := Layer;
          end;
        end;
      end;

    OP_EXT_CHAT:
      begin
        if (not Players[Slot].Welcomed) or (PayloadLen < 1) then Exit;
        NameLen := Payload[0];
        if (NameLen = 0) or (NameLen > 100) or (PayloadLen <> 1 + NameLen) then Exit;
        if Players[Slot].HasChatted and (Tick - Players[Slot].LastChatTick < 40) then Exit;
        Players[Slot].HasChatted := True;
        Players[Slot].LastChatTick := Tick;

        SetLengthRaw(ChatText, NameLen);
        for I := 1 to NameLen do
        begin
          B := Payload[I];
          if B < 32 then B := 32;
          ChatText[I] := Chr(B);
        end;

        FLen := BuildExtChatFrame(@Tmp[0], Players[Slot].PlayerId, Players[Slot].Name, ChatText);
        EnqueueReliable(Slot, @Tmp[0], FLen);

        Px := PosX[Slot];
        Py := PosY[Slot];
        Cx := Trunc(Px) div GRID_CELL;
        Cy := Trunc(Py) div GRID_CELL;
        if Cx < 0 then Cx := 0 else if Cx >= GRID_DIM then Cx := GRID_DIM - 1;
        if Cy < 0 then Cy := 0 else if Cy >= GRID_DIM then Cy := GRID_DIM - 1;
        for Gy := Cy - 3 to Cy + 3 do
        begin
          if (Gy < 0) or (Gy >= GRID_DIM) then Continue;
          for Gx := Cx - 3 to Cx + 3 do
          begin
            if (Gx < 0) or (Gx >= GRID_DIM) then Continue;
            I := Gy * GRID_DIM + Gx;
            for Other := CellStart[I] to CellStart[I] + CellCounts[I] - 1 do
            begin
              if (GridSlot[Other] <> Slot) and GridEntryLive(Other) then
              begin
                Ox := GridX[Other] - Px;
                Oy := GridY[Other] - Py;
                if Ox * Ox + Oy * Oy <= Single(AOI_RADIUS_SQ) then
                  EnqueueReliable(GridSlot[Other], @Tmp[0], FLen);
              end;
            end;
          end;
        end;
      end;

    OP_EXT_PULSE:
      begin
        if not Players[Slot].Welcomed then Exit;
        if (Players[Slot].Charges = 0) or (Players[Slot].HasPulsed and (Tick - Players[Slot].LastPulseTick < 20)) then Exit;
        Dec(Players[Slot].Charges);
        Players[Slot].HasPulsed := True;
        Players[Slot].LastPulseTick := Tick;
        Players[Slot].PulseFlashTicks := 4;

        Px := PosX[Slot];
        Py := PosY[Slot];
        Cx := Trunc(Px) div GRID_CELL;
        Cy := Trunc(Py) div GRID_CELL;
        if Cx < 0 then Cx := 0 else if Cx >= GRID_DIM then Cx := GRID_DIM - 1;
        if Cy < 0 then Cy := 0 else if Cy >= GRID_DIM then Cy := GRID_DIM - 1;

        Hits := 0;
        for Gy := Cy - 2 to Cy + 2 do
        begin
          if (Gy < 0) or (Gy >= GRID_DIM) then Continue;
          for Gx := Cx - 2 to Cx + 2 do
          begin
            if (Gx < 0) or (Gx >= GRID_DIM) then Continue;
            I := Gy * GRID_DIM + Gx;
            for Other := CellStart[I] to CellStart[I] + CellCounts[I] - 1 do
            begin
              if (GridSlot[Other] <> Slot) and GridEntryLive(Other) then
              begin
                Ox := GridX[Other] - Px;
                Oy := GridY[Other] - Py;
                DistSq := Ox * Ox + Oy * Oy;
                if DistSq <= 6400.0 then { 80 units }
                  Inc(Hits);
              end;
            end;
          end;
        end;

        if Hits > 5 then
          Players[Slot].SurgeScore := Players[Slot].SurgeScore + 50
        else
          Players[Slot].SurgeScore := Players[Slot].SurgeScore + UInt64(Hits) * 10;
        UpdatePlayerFlags(Slot);

        FLen := BuildExtScoreFrame(@Tmp[0], Players[Slot].SurgeScore, Players[Slot].Charges);
        EnqueueReliable(Slot, @Tmp[0], FLen);

        FLen := BuildExtPulseFrame(@Tmp[0], Players[Slot].PlayerId, Px, Py, Word(Hits));
        EnqueueReliable(Slot, @Tmp[0], FLen);
        for Gy := Cy - 3 to Cy + 3 do
        begin
          if (Gy < 0) or (Gy >= GRID_DIM) then Continue;
          for Gx := Cx - 3 to Cx + 3 do
          begin
            if (Gx < 0) or (Gx >= GRID_DIM) then Continue;
            I := Gy * GRID_DIM + Gx;
            for Other := CellStart[I] to CellStart[I] + CellCounts[I] - 1 do
            begin
              if (GridSlot[Other] <> Slot) and GridEntryLive(Other) then
              begin
                Ox := GridX[Other] - Px;
                Oy := GridY[Other] - Py;
                if Ox * Ox + Oy * Oy <= Single(AOI_RADIUS_SQ) then
                  EnqueueReliable(GridSlot[Other], @Tmp[0], FLen);
              end;
            end;
          end;
        end;
      end;
  else
    begin
      if Op < $A0 then
        Players[Slot].DropRequested := True;
    end;
  end;
end;

procedure ProcessReliableBody(Slot: Integer; Body: PByte; BodyLen: Integer);
var
  Pos: Integer;
  FLen: Word;
  Op: Byte;
begin
  Pos := 0;
  while Pos < BodyLen do
  begin
    if Pos + 2 > BodyLen then
    begin
      Players[Slot].DropRequested := True;
      Exit;
    end;
    FLen := ReadU16(Body, Pos);
    Inc(Pos, 2);
    if (FLen = 0) or (Pos + Integer(FLen) > BodyLen) then
    begin
      Players[Slot].DropRequested := True;
      Exit;
    end;
    Op := Body[Pos];
    HandleClientFrame(Slot, Op, @Body[Pos + 1], Integer(FLen) - 1);
    if Players[Slot].DropRequested then Exit;
    Inc(Pos, Integer(FLen));
  end;
end;

function IoThreadLoop(Arg: Pointer): Pointer; cdecl;
{$IFDEF LINUX}
const
  RX_BATCH = 64;
{$ENDIF}
var
  SockIdx, Pos, Cap, Cnt: Integer;
  Pfd: TPollFd;
  N: Int64;
  Reply: array[0..31] of Byte;
  Nonce, Cookie: UInt64;
{$IFDEF LINUX}
  BatchN, I: Integer;
  Batch: array[0..RX_BATCH - 1] of TRxPacket;
  Iovs: array[0..RX_BATCH - 1] of TIovec;
  Msgs: array[0..RX_BATCH - 1] of TMmsghdr;
  Ret: LongInt;
{$ELSE}
  SrcLen: LongWord;
  Peer: TSockAddrIn;
  Buf: array[0..DGRAM_MAX + 63] of Byte;
{$ENDIF}
begin
  SockIdx := PInteger(Arg)^;
  Pfd.fd := Sockets[SockIdx];
  Pfd.events := POLLIN;
  Pfd.revents := 0;

  while True do
  begin
    if c_poll(@Pfd, 1, 100) <= 0 then Continue;
{$IFDEF LINUX}
    while True do
    begin
      BatchN := 0;
      for I := 0 to RX_BATCH - 1 do
      begin
        Iovs[I].iov_base := @Batch[I].Data[0];
        Iovs[I].iov_len := SizeOf(Batch[I].Data);
        FillChar(Msgs[I], SizeOf(TMmsghdr), 0);
        Msgs[I].msg_hdr.msg_name := @Batch[I].Peer;
        Msgs[I].msg_hdr.msg_namelen := SizeOf(TSockAddrIn);
        Msgs[I].msg_hdr.msg_iov := @Iovs[I];
        Msgs[I].msg_hdr.msg_iovlen := 1;
      end;
      Ret := c_recvmmsg(Sockets[SockIdx], @Msgs[0], RX_BATCH, 0, nil);
      if Ret <= 0 then Break;
      for I := 0 to Ret - 1 do
      begin
        N := Int64(Msgs[I].msg_len);
        if N <= 0 then Continue;
        if Batch[I].Data[0] = K_HELLO then
        begin
          if N >= HELLO_MIN then
          begin
            Nonce := ReadU64(@Batch[I].Data[0], 1);
            Cookie := ComputeCookie(Nonce, Batch[I].Peer);
            Pos := 0;
            WriteU8(@Reply[0], Pos, K_CHALLENGE);
            WriteU64(@Reply[0], Pos, Nonce);
            WriteU64(@Reply[0], Pos, Cookie);
            c_sendto(Sockets[SockIdx], @Reply[0], Pos, 0, @Batch[I].Peer, SizeOf(TSockAddrIn));
          end;
          Continue;
        end;
        Batch[BatchN].Peer := Batch[I].Peer;
        Batch[BatchN].Len := Word(N);
        if BatchN <> I then
          Move(Batch[I].Data[0], Batch[BatchN].Data[0], N);
        Inc(BatchN);
      end;
      if BatchN > 0 then
      begin
        c_pthread_mutex_lock(@PortRx[SockIdx].Mutex[0]);
        Cnt := PortRx[SockIdx].InCount;
        { Bounded queue: under a flood, drop what doesn't fit, like a full socket buffer }
        if Cnt + BatchN > MAX_INQ_PER_PORT then
          BatchN := MAX_INQ_PER_PORT - Cnt;
        if BatchN < 0 then BatchN := 0;
        Cap := Length(PortRx[SockIdx].InQ);
        while Cnt + BatchN > Cap do
        begin
          if Cap < 256 then Cap := 256 else Cap := Cap * 2;
        end;
        if Cap <> Length(PortRx[SockIdx].InQ) then
          SetLength(PortRx[SockIdx].InQ, Cap);
        for I := 0 to BatchN - 1 do
          PortRx[SockIdx].InQ[Cnt + I] := Batch[I];
        PortRx[SockIdx].InCount := Cnt + BatchN;
        c_pthread_mutex_unlock(@PortRx[SockIdx].Mutex[0]);
      end;
      if Ret < RX_BATCH then Break;
    end;
{$ELSE}
    while True do
    begin
      SrcLen := SizeOf(TSockAddrIn);
      N := c_recvfrom(Sockets[SockIdx], @Buf[0], SizeOf(Buf), 0, @Peer, @SrcLen);
      if N <= 0 then Break;

      if Buf[0] = K_HELLO then
      begin
        if N >= HELLO_MIN then
        begin
          Nonce := ReadU64(@Buf[0], 1);
          Cookie := ComputeCookie(Nonce, Peer);
          Pos := 0;
          WriteU8(@Reply[0], Pos, K_CHALLENGE);
          WriteU64(@Reply[0], Pos, Nonce);
          WriteU64(@Reply[0], Pos, Cookie);
          c_sendto(Sockets[SockIdx], @Reply[0], Pos, 0, @Peer, SizeOf(TSockAddrIn));
        end;
        Continue;
      end;

      c_pthread_mutex_lock(@PortRx[SockIdx].Mutex[0]);
      Cnt := PortRx[SockIdx].InCount;
      if Cnt >= MAX_INQ_PER_PORT then
      begin
        { Bounded queue: drop the packet }
        c_pthread_mutex_unlock(@PortRx[SockIdx].Mutex[0]);
        Continue;
      end;
      Cap := Length(PortRx[SockIdx].InQ);
      if Cnt >= Cap then
      begin
        if Cap < 256 then Cap := 256 else Cap := Cap * 2;
        SetLength(PortRx[SockIdx].InQ, Cap);
      end;
      PortRx[SockIdx].InQ[Cnt].Peer := Peer;
      PortRx[SockIdx].InQ[Cnt].Len := Word(N);
      Move(Buf[0], PortRx[SockIdx].InQ[Cnt].Data[0], N);
      PortRx[SockIdx].InCount := Cnt + 1;
      c_pthread_mutex_unlock(@PortRx[SockIdx].Mutex[0]);
    end;
{$ENDIF}
  end;
  Result := nil;
end;

{ Answer a HELLO with its cookie challenge (stateless) }
procedure AnswerHello(SockIdx: Integer; Data: PByte; N: Int64; const Peer: TSockAddrIn);
var
  Reply: array[0..31] of Byte;
  Nonce, Cookie: UInt64;
  Pos: Integer;
begin
  if N < HELLO_MIN then Exit;
  Nonce := ReadU64(Data, 1);
  Cookie := ComputeCookie(Nonce, Peer);
  Pos := 0;
  WriteU8(@Reply[0], Pos, K_CHALLENGE);
  WriteU64(@Reply[0], Pos, Nonce);
  WriteU64(@Reply[0], Pos, Cookie);
  c_sendto(Sockets[SockIdx], @Reply[0], Pos, 0, @Peer, SizeOf(TSockAddrIn));
end;

{ Read every datagram waiting on one socket straight into its drain queue:
  no receive thread, no lock, no copy (the sockets are non-blocking). HELLO
  gets its challenge here, as the receive threads did. Stops at
  MAX_INQ_PER_PORT; anything more waits in the socket buffer for the next
  tick. Returns the number of packets queued. }
function PullSocket(SockIdx: Integer; var W: TWorkerScratch): Integer;
var
  Cnt, I, Want, NewCap, Kept: Integer;
  N: Int64;
  Q, D: PRxPacket;
{$IFDEF LINUX}
  Ret: LongInt;
{$ELSE}
  SrcLen: LongWord;
{$ENDIF}
begin
  Cnt := 0;
  while Cnt < MAX_INQ_PER_PORT do
  begin
    Want := RX_DIRECT_BATCH;
    if Cnt + Want > MAX_INQ_PER_PORT then
      Want := MAX_INQ_PER_PORT - Cnt;
    if Cnt + Want > Length(PortRx[SockIdx].DrainQ) then
    begin
      NewCap := Length(PortRx[SockIdx].DrainQ) * 2;
      if NewCap < Cnt + Want then NewCap := Cnt + Want;
      SetLength(PortRx[SockIdx].DrainQ, NewCap);
    end;
{$IFDEF LINUX}
    for I := 0 to Want - 1 do
    begin
      Q := @PortRx[SockIdx].DrainQ[Cnt + I];
      W.RxIovs[I].iov_base := @Q^.Data[0];
      W.RxMsgs[I].msg_hdr.msg_name := @Q^.Peer;
      W.RxMsgs[I].msg_hdr.msg_namelen := SizeOf(TSockAddrIn);
    end;
    Ret := c_recvmmsg(Sockets[SockIdx], @W.RxMsgs[0], LongWord(Want), MSG_DONTWAIT, nil);
    if Ret <= 0 then Break;
    Kept := Cnt;
    for I := 0 to Ret - 1 do
    begin
      N := Int64(W.RxMsgs[I].msg_len);
      if N <= 0 then Continue;
      Q := @PortRx[SockIdx].DrainQ[Cnt + I];
      if Q^.Data[0] = K_HELLO then
      begin
        AnswerHello(SockIdx, @Q^.Data[0], N, Q^.Peer);
        Continue;
      end;
      Q^.Len := Word(N);
      if Kept <> Cnt + I then
      begin
        D := @PortRx[SockIdx].DrainQ[Kept];
        D^.Peer := Q^.Peer;
        D^.Len := Q^.Len;
        Move(Q^.Data[0], D^.Data[0], N);
      end;
      Inc(Kept);
    end;
    Cnt := Kept;
    if Ret < Want then Break;
{$ELSE}
    Q := @PortRx[SockIdx].DrainQ[Cnt];
    SrcLen := SizeOf(TSockAddrIn);
    N := c_recvfrom(Sockets[SockIdx], @Q^.Data[0], SizeOf(Q^.Data), MSG_DONTWAIT, @Q^.Peer, @SrcLen);
    if N <= 0 then Break;
    if Q^.Data[0] = K_HELLO then
    begin
      AnswerHello(SockIdx, @Q^.Data[0], N, Q^.Peer);
      Continue;
    end;
    Q^.Len := Word(N);
    Inc(Cnt);
{$ENDIF}
  end;
  Result := Cnt;
end;

procedure InitIoThreads;
var
  I, N: Integer;
begin
  pas_threads_started := 1;
  N := Length(Sockets);
  SetLength(PortRx, N);
  SetLength(IoThreadIds, N);
  SetLength(IoThreads, N);
  for I := 0 to N - 1 do
  begin
    c_pthread_mutex_init(@PortRx[I].Mutex[0], nil);
    SetLength(PortRx[I].InQ, 512);
    SetLength(PortRx[I].DrainQ, 512);
    PortRx[I].InCount := 0;
    IoThreadIds[I] := I;
    if IoThreadsOn then
      c_pthread_create(IoThreads[I], nil, @IoThreadLoop, @IoThreadIds[I]);
  end;
  if IoThreadsOn then
    WriteLn('rx: one receive thread per port (P3MMO_IOTHREADS=1)')
  else
    WriteLn('rx: read by the workers at the start of each tick, no receive threads');
end;

{ Read all sockets in parallel: the workers take a port at a time
  (WorkPhase 1), and DrainSockets then processes the queues in port order }
procedure PullAllSockets;
begin
  c_pthread_mutex_lock(@WorkMutex[0]);
  WorkPhase := 1;
  WorkNextUnit := 0;
  WorkersDone := 0;
  Inc(WorkGen);
  c_pthread_cond_broadcast(@WorkStartCond[0]);
  while WorkersDone < NumWorkers do
    c_pthread_cond_wait(@WorkDoneCond[0], @WorkMutex[0]);
  WorkPhase := 0;
  c_pthread_mutex_unlock(@WorkMutex[0]);
end;

procedure DrainSockets(Now: UInt64);
var
  SockIdx, QIdx, QCount, I, P, NRel, Slot, FreeOoo: Integer;
  N: Integer;
  Peer: TSockAddrIn;
  TmpQ: array of TRxPacket;
  Pkt: PRxPacket;
  Kind: Byte;
  Nonce, Cookie: UInt64;
  Reply: array[0..31] of Byte;
  Pos: Integer;
  SessId, Ack, RelSeq: UInt32;
  RelLen, ULen: Word;
  Progress: Boolean;
begin
  if not IoThreadsOn then
    PullAllSockets;
  for SockIdx := 0 to High(Sockets) do
  begin
    if not IoThreadsOn then
      QCount := PortRx[SockIdx].DrainCount
    else
    begin
      c_pthread_mutex_lock(@PortRx[SockIdx].Mutex[0]);
      QCount := PortRx[SockIdx].InCount;
      if QCount > 0 then
      begin
        TmpQ := PortRx[SockIdx].InQ;
        PortRx[SockIdx].InQ := PortRx[SockIdx].DrainQ;
        PortRx[SockIdx].DrainQ := TmpQ;
        PortRx[SockIdx].InCount := 0;
      end;
      c_pthread_mutex_unlock(@PortRx[SockIdx].Mutex[0]);
    end;

    for QIdx := 0 to QCount - 1 do
    begin
      Pkt := @PortRx[SockIdx].DrainQ[QIdx];
      N := Integer(Pkt^.Len);
      Peer := Pkt^.Peer;
      Kind := Pkt^.Data[0];

      case Kind of
        K_CONNECT:
          begin
            if N = 17 then
            begin
              Nonce := ReadU64(@Pkt^.Data[0], 1);
              Cookie := ReadU64(@Pkt^.Data[0], 9);
              if Cookie = ComputeCookie(Nonce, Peer) then
              begin
                Slot := FindSessionByPeerNonce(Peer, Nonce);
                if Slot < 0 then
                begin
                  Slot := AllocPlayerSlot;
                  if Slot >= 0 then
                  begin
                    Players[Slot].Active := True;
                    Players[Slot].Welcomed := False;
                    Players[Slot].DropRequested := False;
                    Players[Slot].SessionId := NextSessionId;
                    Inc(NextSessionId);
                    if NextSessionId = 0 then NextSessionId := 1;
                    Players[Slot].SockIdx := SockIdx;
                    Players[Slot].Peer := Peer;
                    Players[Slot].ConnectNonce := Nonce;
                    Players[Slot].LastHeardMs := Now;
                    Players[Slot].ConnectMs := Now;
                    Players[Slot].RxTick := Tick;
                    Players[Slot].RxPkts := 0;
                    Players[Slot].RxBytes := 0;
                    Players[Slot].AckToSend := 1;
                    Players[Slot].RelNext := 1;
                    Players[Slot].RelHead := 0;
                    Players[Slot].RelCount := 0;
                    SetLength(Players[Slot].OooIn, 0);
                    SessMapPut(Players[Slot].SessionId, Slot);
                    PeerNoncePut(PeerNonceHash(Peer, Nonce), Slot);
                  end;
                end;
                if Slot >= 0 then
                begin
                  Pos := 0;
                  WriteU8(@Reply[0], Pos, K_ACCEPT);
                  WriteU64(@Reply[0], Pos, Nonce);
                  WriteU32(@Reply[0], Pos, Players[Slot].SessionId);
                  c_sendto(Sockets[SockIdx], @Reply[0], Pos, 0, @Peer, SizeOf(TSockAddrIn));
                end;
              end;
            end;
          end;

        K_DATA:
          begin
            if N >= DATA_HDR then
            begin
              SessId := ReadU32(@Pkt^.Data[0], 1);
              Slot := SessMapGet(SessId);
              if (Slot >= 0) and (Players[Slot].SockIdx = SockIdx) and
                 (Players[Slot].Peer.addr = Peer.addr) and (Players[Slot].Peer.port = Peer.port) then
              begin
                { Per-tick flood limit (PROTOCOL.md): drop the client }
                if Players[Slot].RxTick <> Tick then
                begin
                  Players[Slot].RxTick := Tick;
                  Players[Slot].RxPkts := 0;
                  Players[Slot].RxBytes := 0;
                end;
                Inc(Players[Slot].RxPkts);
                Inc(TickRxPkts);
                Inc(Players[Slot].RxBytes, N);
                if (Players[Slot].RxPkts > MAX_RX_PKTS_PER_TICK) or
                   (Players[Slot].RxBytes > MAX_RX_BYTES_PER_TICK) then
                begin
                  FreePlayerSlot(Slot);
                  Continue;
                end;
                Players[Slot].LastHeardMs := Now;
                Ack := ReadU32(@Pkt^.Data[0], 5);
                AckReliable(Slot, Ack);
                NRel := ReadU16(@Pkt^.Data[0], 19);
                P := DATA_HDR;
                for I := 0 to NRel - 1 do
                begin
                  if P + REL_HDR > N then
                  begin
                    Players[Slot].DropRequested := True;
                    Break;
                  end;
                  RelSeq := ReadU32(@Pkt^.Data[0], P);
                  RelLen := ReadU16(@Pkt^.Data[0], P + 4);
                  Inc(P, REL_HDR);
                  if (RelLen = 0) or (RelLen > REL_MAX) or (P + Integer(RelLen) > N) then
                  begin
                    Players[Slot].DropRequested := True;
                    Break;
                  end;

                  if RelSeq = Players[Slot].AckToSend then
                  begin
                    ProcessReliableBody(Slot, @Pkt^.Data[P], Integer(RelLen));
                    Inc(Players[Slot].AckToSend);
                  end
                  else if RelSeq > Players[Slot].AckToSend then
                  begin
                    if Length(Players[Slot].OooIn) = 0 then
                    begin
                      SetLength(Players[Slot].OooIn, MAX_OOO_SLOTS);
                      for Pos := 0 to MAX_OOO_SLOTS - 1 do
                        Players[Slot].OooIn[Pos].Valid := False;
                    end;
                    FreeOoo := -1;
                    for Pos := 0 to High(Players[Slot].OooIn) do
                    begin
                      if Players[Slot].OooIn[Pos].Valid and (Players[Slot].OooIn[Pos].Seq = RelSeq) then
                      begin
                        FreeOoo := -2;
                        Break;
                      end;
                      if (not Players[Slot].OooIn[Pos].Valid) and (FreeOoo = -1) then
                        FreeOoo := Pos;
                    end;
                    if FreeOoo >= 0 then
                    begin
                      Players[Slot].OooIn[FreeOoo].Valid := True;
                      Players[Slot].OooIn[FreeOoo].Seq := RelSeq;
                      Players[Slot].OooIn[FreeOoo].Len := RelLen;
                      Move(Pkt^.Data[P], Players[Slot].OooIn[FreeOoo].Data[0], RelLen);
                    end;
                  end;
                  Inc(P, Integer(RelLen));
                end;

                { Drain buffered out-of-order messages }
                if Length(Players[Slot].OooIn) > 0 then
                begin
                  repeat
                    Progress := False;
                    for Pos := 0 to High(Players[Slot].OooIn) do
                    begin
                      if not Players[Slot].OooIn[Pos].Valid then Continue;
                      if Players[Slot].OooIn[Pos].Seq = Players[Slot].AckToSend then
                      begin
                        Players[Slot].OooIn[Pos].Valid := False;
                        ProcessReliableBody(Slot, @Players[Slot].OooIn[Pos].Data[0], Integer(Players[Slot].OooIn[Pos].Len));
                        Inc(Players[Slot].AckToSend);
                        Progress := True;
                      end
                      else if Players[Slot].OooIn[Pos].Seq < Players[Slot].AckToSend then
                        { Already delivered in order by a later resend: free the slot }
                        Players[Slot].OooIn[Pos].Valid := False;
                    end;
                  until (not Progress) or Players[Slot].DropRequested;
                end;

                { Parse optional trailing unreliable client frames }
                while (not Players[Slot].DropRequested) and (P < N) do
                begin
                  if P + 2 > N then
                  begin
                    Players[Slot].DropRequested := True;
                    Break;
                  end;
                  ULen := ReadU16(@Pkt^.Data[0], P);
                  Inc(P, 2);
                  if (ULen = 0) or (P + Integer(ULen) > N) then
                  begin
                    Players[Slot].DropRequested := True;
                    Break;
                  end;
                  HandleClientFrame(Slot, Pkt^.Data[P], @Pkt^.Data[P + 1], Integer(ULen) - 1);
                  Inc(P, Integer(ULen));
                end;

                if Players[Slot].DropRequested then
                  FreePlayerSlot(Slot);
              end;
            end;
          end;

        K_BYE:
          begin
            if N >= 5 then
            begin
              SessId := ReadU32(@Pkt^.Data[0], 1);
              Slot := SessMapGet(SessId);
              if (Slot >= 0) and (Players[Slot].SockIdx = SockIdx) and
                 (Players[Slot].Peer.addr = Peer.addr) and (Players[Slot].Peer.port = Peer.port) then
                FreePlayerSlot(Slot);
            end;
          end;
      end;
    end;
  end;
end;

procedure PrepareTickGrid(Now: UInt64; NeedLb: Boolean);
var
  I, J, Limit, Cx, Cy, Cell, Acc, K, TopCount, Pos, BodyLen, P, R: Integer;
  Rp: PByte;
  Added: Boolean;
  TopSlots: array[0..4] of Integer;
  S: UInt64;
begin
  FillChar(CellCounts[0], SizeOf(CellCounts), 0);
  for P := 0 to High(PortCounts) do PortCounts[P] := 0;
  TopCount := 0;
  Limit := MaxSlotUsed;
  for I := 0 to Limit do
  begin
    if Players[I].Active then
    begin
      if Players[I].DropRequested or (Now - Players[I].LastHeardMs > IDLE_TIMEOUT_MS) or
         ((not Players[I].Welcomed) and (Now - Players[I].ConnectMs > HELLO_TIMEOUT_MS)) then
      begin
        FreePlayerSlot(I);
        Continue;
      end;
      if Players[I].Welcomed then
      begin
        if Players[I].PulseFlashTicks > 0 then
        begin
          Dec(Players[I].PulseFlashTicks);
          if Players[I].PulseFlashTicks = 0 then
            UpdatePlayerFlags(I);
        end;
        Cx := Trunc(PosX[I]) div GRID_CELL;
        Cy := Trunc(PosY[I]) div GRID_CELL;
        if Cx < 0 then Cx := 0 else if Cx >= GRID_DIM then Cx := GRID_DIM - 1;
        if Cy < 0 then Cy := 0 else if Cy >= GRID_DIM then Cy := GRID_DIM - 1;
        Cell := Cy * GRID_DIM + Cx;
        PlayerCell[I] := Cell;
        Inc(CellCounts[Cell]);
        Inc(PortCounts[Players[I].SockIdx]);

        if NeedLb then
        begin
          S := Players[I].SurgeScore;
          if (TopCount < 5) or (S > Players[TopSlots[TopCount - 1]].SurgeScore) then
          begin
            if TopCount < 5 then Inc(TopCount);
            J := TopCount - 1;
            while (J > 0) and (S > Players[TopSlots[J - 1]].SurgeScore) do
            begin
              TopSlots[J] := TopSlots[J - 1];
              Dec(J);
            end;
            TopSlots[J] := I;
          end;
        end;
      end;
    end;
  end;

  if NeedLb and (TopCount > 0) then
  begin
    Pos := 2;
    WriteU8(@LeaderboardBuf[0], Pos, OP_EXT_LEADERBOARD);
    WriteU8(@LeaderboardBuf[0], Pos, Byte(TopCount));
    for I := 0 to TopCount - 1 do
    begin
      WriteU32(@LeaderboardBuf[0], Pos, Players[TopSlots[I]].PlayerId);
      WriteU64(@LeaderboardBuf[0], Pos, Players[TopSlots[I]].SurgeScore);
      WriteStr(@LeaderboardBuf[0], Pos, Players[TopSlots[I]].Name);
    end;
    BodyLen := Pos - 2;
    LeaderboardBuf[0] := Byte(BodyLen and $FF);
    LeaderboardBuf[1] := Byte((BodyLen shr 8) and $FF);
    LeaderboardLen := Pos;
    LeaderboardPending := True;
  end;

  Acc := 0;
  for Cell := 0 to GRID_CELLS - 1 do
  begin
    CellStart[Cell] := Acc;
    CellCursor[Cell] := Acc;
    Inc(Acc, CellCounts[Cell]);
  end;

  Acc := 0;
  for P := 0 to High(PortCounts) do
  begin
    PortCursor[P] := Acc;
    Inc(Acc, PortCounts[P]);
  end;

  for I := 0 to MaxSlotUsed do
  begin
    if Players[I].Active and Players[I].Welcomed then
    begin
      Cell := PlayerCell[I];
      K := CellCursor[Cell];
      Inc(CellCursor[Cell]);
      GridX[K] := PosX[I];
      GridY[K] := PosY[I];
      GridSlot[K] := I;
      GridId[K] := Players[I].PlayerId;
      GridFlags[K] := Players[I].Flags;
      GridJoin[K] := JoinTickOf[I];
      if JoinTickOf[I] > GridLastJoin then GridLastJoin := JoinTickOf[I];
      PlayerGridK[I] := K;
      Rp := @GridRec[K * STATE_REC_SIZE];
      PUInt32(Rp)^ := Players[I].PlayerId;
      PSingle(@Rp[4])^ := PosX[I];
      PSingle(@Rp[8])^ := PosY[I];
      Rp[12] := Players[I].Flags;
      P := Players[I].SockIdx;
      WorkSlots[PortCursor[P]] := I;
      Inc(PortCursor[P]);
    end;
  end;

  { Cut each port's run of players into work units }
  WorkUnitCount := 0;
  if UnitsByPort then
  begin
    { All of port 0's units, then port 1's, ... }
    Acc := 0;
    for P := 0 to High(PortCounts) do
    begin
      K := Acc;
      while K < Acc + PortCounts[P] do
      begin
        WorkUnitStart[WorkUnitCount] := K;
        J := K + WORK_UNIT_SIZE - 1;
        if J > Acc + PortCounts[P] - 1 then J := Acc + PortCounts[P] - 1;
        WorkUnitEnd[WorkUnitCount] := J;
        WorkUnitPort[WorkUnitCount] := P;
        Inc(WorkUnitCount);
        K := J + 1;
      end;
      Inc(Acc, PortCounts[P]);
    end;
  end
  else
  begin
    { Round-robin over the ports: port 0's first unit, port 1's first, ...,
      then the second units. The workers take units in order, so at any
      moment they send on different sockets instead of all on one.
      PortCursor[P] is the end of port P's run here. }
    R := 0;
    repeat
      Added := False;
      for P := 0 to High(PortCounts) do
      begin
        K := PortCursor[P] - PortCounts[P] + R * WORK_UNIT_SIZE;
        if K < PortCursor[P] then
        begin
          J := K + WORK_UNIT_SIZE - 1;
          if J > PortCursor[P] - 1 then J := PortCursor[P] - 1;
          WorkUnitStart[WorkUnitCount] := K;
          WorkUnitEnd[WorkUnitCount] := J;
          WorkUnitPort[WorkUnitCount] := P;
          Inc(WorkUnitCount);
          Added := True;
        end;
      end;
      Inc(R);
    until not Added;
  end;
end;

{$IFDEF LINUX}
{ Point each batch entry at its own peer, iov and GSO control block; only
  the control pointer and length change per message after this }
procedure InitTxMsgs(var W: TWorkerScratch);
var
  C: Integer;
begin
  for C := 0 to TX_BATCH - 1 do
  begin
    FillChar(W.TxMsgs[C], SizeOf(TMmsghdr), 0);
    W.TxMsgs[C].msg_hdr.msg_name := @W.TxPeers[C];
    W.TxMsgs[C].msg_hdr.msg_namelen := SizeOf(TSockAddrIn);
    W.TxMsgs[C].msg_hdr.msg_iov := @W.TxIovs[C];
    W.TxMsgs[C].msg_hdr.msg_iovlen := 1;
    W.TxCmsgs[C].cmsg_len := 18;
    W.TxCmsgs[C].cmsg_level := SOL_UDP;
    W.TxCmsgs[C].cmsg_type := UDP_SEGMENT;
    W.TxCmsgs[C].seg_size := DGRAM_MAX;
  end;
end;

{ Send one GSO message as individual datagrams (fallback when the kernel
  refuses UDP_SEGMENT). Segments are DGRAM_MAX bytes, the last one shorter. }
procedure SendMsgUnsegmented(SIdx, C: Integer; var W: TWorkerScratch);
var
  Off, Total, Len: Integer;
  Iov: TIovecPtr;
  Base: PByte;
begin
  { The entry's own iov and peer: the probe may have reordered the entries }
  Iov := TIovecPtr(W.TxMsgs[C].msg_hdr.msg_iov);
  Base := PByte(Iov^.iov_base);
  Total := Integer(Iov^.iov_len);
  Off := 0;
  while Off < Total do
  begin
    Len := Total - Off;
    if Len > DGRAM_MAX then Len := DGRAM_MAX;
    c_sendto(Sockets[SIdx], @Base[Off], Len, 0,
      W.TxMsgs[C].msg_hdr.msg_name, SizeOf(TSockAddrIn));
    Inc(Off, Len);
  end;
end;

procedure FlushTxBatch(SIdx: Integer; var W: TWorkerScratch);
var
  Total, R, K, ProbeN: Integer;
  Tmp: TMmsghdr;
  Reordered: Boolean;
  T0, Bytes: UInt64;

  { sendmmsg messages From..Till-1 of this port's batch }
  procedure SendRange(From, Till: Integer);
  var
    Done, R, Err, Retries: Integer;
    Pfd: TPollFd;
  begin
    Done := From;
    Retries := 0;
    while Done < Till do
    begin
      R := c_sendmmsg(Sockets[SIdx], @W.TxMsgs[Done], LongWord(Till - Done), 0);
      if R > 0 then
      begin
        Inc(Done, R);
        Retries := 0;
        W.GsoFailStreak := 0;
        Continue;
      end;
      Err := c_errno_location^;
      if Err = EINTR then
        Continue;
      if Err = EAGAIN then
      begin
        { Send buffer full: wait briefly for room, then give up on the rest }
        if Retries >= 4 then
        begin
          Inc(W.StDropped, Till - Done);
          Break;
        end;
        Inc(Retries);
        Inc(W.StEagain);
        Pfd.fd := Sockets[SIdx];
        Pfd.events := POLLOUT;
        Pfd.revents := 0;
        c_poll(@Pfd, 1, 2);
        Continue;
      end;
      { The kernel refused message Done (sendmmsg fails only on the first one).
        A GSO message goes out datagram by datagram instead; any other is
        skipped. Either way, keep going with the rest of the batch. Only a run
        of refused GSO messages (no UDP_SEGMENT support) turns GSO off. }
      if W.TxMsgs[Done].msg_hdr.msg_controllen <> 0 then
      begin
        Inc(W.GsoFallbacks);
        Inc(W.GsoFailStreak);
        if not GsoFallbackLogged then
        begin
          GsoFallbackLogged := True;
          WriteLn('GSO: the kernel refused a ',
            TIovecPtr(W.TxMsgs[Done].msg_hdr.msg_iov)^.iov_len,
            '-byte message at tick ', Tick, ' (errno ', Err,
            '); sent unsegmented, GSO stays on');
          Flush(Output);
        end;
        if (W.GsoFailStreak >= GSO_OFF_STREAK) and not GsoDisabled then
        begin
          GsoDisabled := True;
          WriteLn('GSO off from tick ', Tick, ': ', GSO_OFF_STREAK,
            ' GSO messages refused in a row (errno ', Err, ')');
          Flush(Output);
        end;
        SendMsgUnsegmented(SIdx, Done, W);
      end;
      Inc(Done);
      Retries := 0;
    end;
    Inc(W.StMsgs, Done - From);
  end;

  function RangeBytes(From, Till: Integer): UInt64;
  var
    J: Integer;
  begin
    Result := 0;
    for J := From to Till - 1 do
      Inc(Result, TIovecPtr(W.TxMsgs[J].msg_hdr.msg_iov)^.iov_len);
  end;

begin
  Total := W.TxCount;
  Reordered := False;
  for R := 0 to Total - 1 do
    W.TxIovs[R].iov_base := @W.Arena[W.TxOffs[R]];
  K := Total;
  if W.ProbeThis then
  begin
    { TX probe: state-only messages go to the probe address, moved to the end
      (whole mmsghdr entries, which keep pointing at their own peer and iov)
      and sent in their own call so its time is the NIC path's alone }
    ProbeN := 0;
    for R := 0 to Total - 1 do
      if W.TxStateOnly[R] then
        PSockAddrIn(W.TxMsgs[R].msg_hdr.msg_name)^ := ProbeAddr;
    K := 0;
    for R := 0 to Total - 1 do
      if PSockAddrIn(W.TxMsgs[R].msg_hdr.msg_name)^.addr <> ProbeAddr.addr then
      begin
        if R <> K then
        begin
          Tmp := W.TxMsgs[K];
          W.TxMsgs[K] := W.TxMsgs[R];
          W.TxMsgs[R] := Tmp;
        end;
        Inc(K);
      end;
    ProbeN := Total - K;
    W.ProbeThis := False;
    Reordered := True;
    if ProbeN > 0 then
    begin
      Bytes := RangeBytes(K, Total);
      T0 := NowUs;
      SendRange(K, Total);
      Inc(W.StProbeUs, NowUs - T0);
      Inc(W.StProbeBytes, Bytes);
      Inc(W.StProbeMsgs, ProbeN);
    end;
  end;
  Bytes := RangeBytes(0, K);
  T0 := NowUs;
  SendRange(0, K);
  Inc(W.StSendUs, NowUs - T0);
  Inc(W.StSendBytes, Bytes);
  W.TxCount := 0;
  W.TxPort := -1;
  { The probe moved whole entries: point each back at its own peer and iov }
  if Reordered then
    InitTxMsgs(W);
end;
{$ENDIF}

procedure SendTickForPlayer(Slot: Integer; StateCount: Integer; var W: TWorkerScratch);
var
  NumDgrams, Cap, I, Idx, Pos, NRelHere, Avail, RecsHere, StatePos, MaxRecs: Integer;
  DgramIdx, Base, CurOff, LastLen: Integer;
  NeedSend, AnyRel: Boolean;
  P: PByte;
  MsgLen: Word;
{$IFDEF LINUX}
  SIdx, C, SliceStart, SliceN, TotalBytes: Integer;
{$ENDIF}

  procedure StartDgram;
  var
    Pos0, NewLen: Integer;
  begin
    { The previous datagram is not the last: GSO needs it full size }
    if (NumDgrams > 0) and (LastLen < DGRAM_MAX) then
      FillChar(W.Arena[CurOff + LastLen], DGRAM_MAX - LastLen, 0);
    CurOff := W.ArenaPos;
    if CurOff + DGRAM_MAX > Length(W.Arena) then
    begin
      NewLen := Length(W.Arena) * 2;
      while CurOff + DGRAM_MAX > NewLen do NewLen := NewLen * 2;
      SetLength(W.Arena, NewLen);
    end;
    Inc(W.ArenaPos, DGRAM_MAX);
    P := @W.Arena[CurOff];
    Pos0 := 0;
    WriteU8(P, Pos0, K_DATA);
    WriteU32(P, Pos0, Players[Slot].SessionId);
    WriteU32(P, Pos0, Players[Slot].AckToSend);
    WriteU32(P, Pos0, Tick);
    WriteU32(P, Pos0, Players[Slot].RelNext);
    WriteU8(P, Pos0, 0); { seg placeholder }
    WriteU8(P, Pos0, 0); { nseg placeholder }
    WriteU16(P, Pos0, 0); { nrel placeholder }
    Pos := DATA_HDR;
    NRelHere := 0;
    Inc(NumDgrams);
  end;

  procedure FinishCurrentDgram;
  begin
    if NumDgrams > 0 then
    begin
      LastLen := Pos;
      P[19] := Byte(NRelHere and $FF);
      P[20] := Byte((NRelHere shr 8) and $FF);
    end;
  end;

begin
  NumDgrams := 0;
  AnyRel := False;
  LastLen := 0;
  CurOff := 0;
  { Nothing waiting to be sent from this worker: reuse the arena from the start }
  if W.TxCount = 0 then
    W.ArenaPos := 0;
  Base := W.ArenaPos;
  StartDgram;

  { 1. Pack reliable messages (new or due for resend) }
  Cap := Length(Players[Slot].RelOut);
  if (Cap > 0) and (Players[Slot].RelCount > 0) then
  begin
    for I := 0 to Players[Slot].RelCount - 1 do
    begin
      Idx := (Players[Slot].RelHead + I) and (Cap - 1);
      NeedSend := Players[Slot].RelOut[Idx].NeverSent or (Tick - Players[Slot].RelOut[Idx].SentTick >= RESEND_TICKS);
      if NeedSend then
      begin
        MsgLen := Players[Slot].RelOut[Idx].Len;
        if Pos + REL_HDR + Integer(MsgLen) > DGRAM_MAX then
        begin
          FinishCurrentDgram;
          StartDgram;
        end;
        WriteU32(P, Pos, Players[Slot].RelOut[Idx].Seq);
        WriteU16(P, Pos, MsgLen);
        Move(Players[Slot].RelOut[Idx].Data[0], P[Pos], MsgLen);
        Inc(Pos, Integer(MsgLen));
        Inc(NRelHere);
        AnyRel := True;
        Players[Slot].RelOut[Idx].NeverSent := False;
        Players[Slot].RelOut[Idx].SentTick := Tick;
      end;
    end;
  end;

  { 2. Pack STATE records }
  StatePos := 0;
  while StatePos < StateCount do
  begin
    Avail := DGRAM_MAX - Pos;
    if Avail < 9 + STATE_REC_SIZE then
    begin
      FinishCurrentDgram;
      StartDgram;
      Avail := DGRAM_MAX - Pos;
    end;
    MaxRecs := (Avail - 9) div STATE_REC_SIZE;
    RecsHere := StateCount - StatePos;
    if RecsHere > MaxRecs then RecsHere := MaxRecs;

    WriteU16(P, Pos, Word(1 + 4 + 2 + RecsHere * STATE_REC_SIZE));
    WriteU8(P, Pos, OP_STATE);
    WriteU32(P, Pos, Tick);
    WriteU16(P, Pos, Word(RecsHere));
    Move(W.StateBytes[StatePos * STATE_REC_SIZE], P[Pos], RecsHere * STATE_REC_SIZE);
    Inc(Pos, RecsHere * STATE_REC_SIZE);
    Inc(StatePos, RecsHere);
  end;

  { 3. Pack TICK_END (21 bytes) }
  if DGRAM_MAX - Pos < 21 then
  begin
    FinishCurrentDgram;
    StartDgram;
  end;
  Pos := Pos + BuildTickEndFrame(@P[Pos], Tick, Players[Slot].LastMoveSeq,
    PosX[Slot], PosY[Slot], Players[Slot].Flags, Players[Slot].Layer);
  FinishCurrentDgram;

  { 4. Patch seg/nseg and send. Datagram D of this player is at
    Base + D * DGRAM_MAX; all but the last are DGRAM_MAX long. }
  for DgramIdx := 0 to NumDgrams - 1 do
  begin
    W.Arena[Base + DgramIdx * DGRAM_MAX + 17] := Byte(DgramIdx);
    W.Arena[Base + DgramIdx * DGRAM_MAX + 18] := Byte(NumDgrams);
  end;
{$IFDEF LINUX}
  SIdx := Players[Slot].SockIdx;
  if SIdx >= MAX_PORTS then
  begin
    for DgramIdx := 0 to NumDgrams - 1 do
    begin
      if DgramIdx = NumDgrams - 1 then I := LastLen else I := DGRAM_MAX;
      c_sendto(Sockets[SIdx], @W.Arena[Base + DgramIdx * DGRAM_MAX], I, 0,
        @Players[Slot].Peer, SizeOf(TSockAddrIn));
    end;
    if W.TxCount = 0 then W.ArenaPos := 0;
    Exit;
  end;
  SliceStart := 0;
  while SliceStart < NumDgrams do
  begin
    SliceN := NumDgrams - SliceStart;
    if SliceN > GsoMaxSegs then SliceN := GsoMaxSegs;
    if GsoDisabled then SliceN := 1;
    if SliceStart + SliceN = NumDgrams then
      TotalBytes := (SliceN - 1) * DGRAM_MAX + LastLen
    else
      TotalBytes := SliceN * DGRAM_MAX;
    { A flush sends only earlier, complete messages; this player's datagrams
      stay where they are in the arena }
    if (W.TxCount > 0) and ((W.TxPort <> SIdx) or (W.TxCount >= TX_BATCH)) then
      FlushTxBatch(W.TxPort, W);
    W.TxPort := SIdx;
    C := W.TxCount;
    W.TxOffs[C] := Base + SliceStart * DGRAM_MAX;
    W.TxPeers[C] := Players[Slot].Peer;
    W.TxStateOnly[C] := not AnyRel;
    W.TxIovs[C].iov_len := UInt64(TotalBytes);
    if SliceN > 1 then
    begin
      W.TxMsgs[C].msg_hdr.msg_control := @W.TxCmsgs[C];
      W.TxMsgs[C].msg_hdr.msg_controllen := 24;
    end
    else
    begin
      W.TxMsgs[C].msg_hdr.msg_control := nil;
      W.TxMsgs[C].msg_hdr.msg_controllen := 0;
    end;
    Inc(W.TxCount);
    Inc(SliceStart, SliceN);
  end;
{$ELSE}
  for DgramIdx := 0 to NumDgrams - 1 do
  begin
    if DgramIdx = NumDgrams - 1 then I := LastLen else I := DGRAM_MAX;
    c_sendto(Sockets[Players[Slot].SockIdx], @W.Arena[Base + DgramIdx * DGRAM_MAX], I, 0,
      @Players[Slot].Peer, SizeOf(TSockAddrIn));
  end;
  W.ArenaPos := 0;
{$ENDIF}
end;

{ Append STATE record Idx (u32 id, f32 x, f32 y, u8 flags) in wire format.
  The wire is little-endian and so are the hosts (x86-64, arm64), so each
  field is a single 4-byte store instead of four shifted byte writes. }
procedure PutStateRec(var W: TWorkerScratch; Idx: Integer; OId: UInt32;
  Ox, Oy: Single; OFlags: Byte); inline;
var
  Off: Integer;
begin
  Off := Idx * STATE_REC_SIZE;
  if Off + STATE_REC_SIZE > Length(W.StateBytes) then
    SetLength(W.StateBytes, Length(W.StateBytes) * 2);
  Move(OId, W.StateBytes[Off], 4);
  Move(Ox, W.StateBytes[Off + 4], 4);
  Move(Oy, W.StateBytes[Off + 8], 4);
  W.StateBytes[Off + 12] := OFlags;
end;

{ Copy grid entry K's prebuilt record to position Idx (as two 8-byte words:
  the 3 bytes past it are overwritten by the next record or left as slack) }
procedure PutRecK(var W: TWorkerScratch; Idx, K: Integer); inline;
var
  Off: Integer;
  Src, Dst: PByte;
begin
  Off := Idx * STATE_REC_SIZE;
  if Off + 16 > Length(W.StateBytes) then
    SetLength(W.StateBytes, Length(W.StateBytes) * 2);
  Src := @GridRec[K * STATE_REC_SIZE];
  Dst := @W.StateBytes[Off];
  PUInt64(Dst)^ := PUInt64(Src)^;
  PUInt64(@Dst[8])^ := PUInt64(@Src[8])^;
end;

{ Start a player's visibility pass: advance the stamp and mark every slot
  that was in view last tick with that player's id. }
procedure MarkPreviousView(Slot: Integer; var W: TWorkerScratch);
var
  I, N: Integer;
  VS: PInteger;
  VI: PUInt32;
  M: PUInt64;
  Hi: UInt64;
begin
  { Reset before the counter would wrap: overflow checks are on by default in p3 }
  if W.CurStamp >= $FFFFFFF0 then
  begin
    FillChar(W.Mark[0], Length(W.Mark) * SizeOf(UInt64), 0);
    W.CurStamp := 2;
  end
  else
    Inc(W.CurStamp, 2);
  N := Players[Slot].VisCount;
  if N = 0 then Exit;
  { Local pointers: a store through M can't make the compiler reload them }
  VS := @Players[Slot].VisSlots[0];
  VI := @Players[Slot].VisIds[0];
  M := @W.Mark[0];
  Hi := UInt64(W.CurStamp) shl 32;
  for I := 0 to N - 1 do
    M[VS[I]] := Hi or VI[I];
end;

{ Survey pass: grid entry K came into view of Slot. Kept apart from
  AddVisibleNeighbor, which runs for every player in view, so that one stays
  small enough to inline into the scan ([NoInline]: LLVM would otherwise
  pull it back in, which makes AddVisibleNeighbor too big to inline). }
[NoInline]
procedure AddNewNeighbor(Slot, K, Other: Integer; OId: UInt32; var W: TWorkerScratch);
var
  I, NewCap, FLen: Integer;
  RelPtr: PByte;
begin
  I := Players[Slot].VisCount;
  if I >= Length(Players[Slot].VisSlots) then
  begin
    NewCap := Length(Players[Slot].VisSlots) * 2;
    if NewCap < 64 then NewCap := 64;
    SetLength(Players[Slot].VisSlots, NewCap);
    SetLength(Players[Slot].VisIds, NewCap);
  end;
  Players[Slot].VisSlots[I] := Other;
  Players[Slot].VisIds[I] := OId;
  Inc(Players[Slot].VisCount);
  Inc(W.StNewVis);

  FLen := InfoLen[Other];
  if FLen > 0 then
  begin
    RelPtr := AllocReliableBuf(Slot, FLen);
    if RelPtr <> nil then
      Move(InfoFrames[Other * INFO_STRIDE], RelPtr^, FLen);
  end
  else
  begin
    FLen := 8 + Length(Players[Other].Name);
    RelPtr := AllocReliableBuf(Slot, FLen);
    if RelPtr <> nil then
      BuildInfoFrame(RelPtr, OId, Players[Other].Name);
  end;
end;

{ Survey pass: grid entry K is within 155 units of Slot (Px, Py). Returns the
  new record count. The squared distance is recomputed (the same float
  operations as the scan's, so the same value) only where it decides
  anything: for a player not yet in view, and for far records when the survey
  scheme is off. Passing it in made the scan spill its distance vector to the
  stack and reload one lane per hit. }
function AddVisibleNeighbor(Slot, K: Integer; Px, Py: Single; TickPhase: Cardinal;
  var W: TWorkerScratch; StateCount: Integer): Integer; inline;
var
  Other: Integer;
  OId: UInt32;
  Key: UInt64;
  Dx, Dy: Single;
begin
  Result := StateCount;
  Other := GridSlot[K];
  if Other = Slot then Exit;
  OId := GridId[K];
  Key := (UInt64(W.CurStamp) shl 32) or OId;
  if W.Mark[Other] = Key then
  begin
    W.Mark[Other] := Key + (UInt64(1) shl 32);
    { Survey scheme: every kept record goes out on the viewer's survey tick.
      Otherwise far records (50-155 units) go out every 4th tick, phased by
      the observed player's id so each tick carries a quarter of them. }
    if not SurveyMode then
    begin
      Dx := GridX[K] - Px;
      Dy := GridY[K] - Py;
      if (Dx * Dx + Dy * Dy > Single(NEAR_RADIUS_SQ)) and
         (((TickPhase + (OId and 3)) and 3) <> 0) then
        Exit;
    end;
    PutRecK(W, Result, K);
    Inc(Result);
  end
  else
  begin
    Dx := GridX[K] - Px;
    Dy := GridY[K] - Py;
    if Dx * Dx + Dy * Dy <= Single(AOI_RADIUS_SQ) then
    begin
      W.Mark[Other] := Key + (UInt64(1) shl 32);
      AddNewNeighbor(Slot, K, Other, OId, W);
      PutRecK(W, Result, K);
      Inc(Result);
    end;
  end;
end;

procedure FinishVisibilityAndSend(Slot: Integer; StateCount: Integer; var W: TWorkerScratch);
var
  I, Other, LeaveCount, WriteIdx, FLen, LPos, LChunk, LIdx: Integer;
  RelPtr: PByte;
  Kept: UInt64;
  Id: UInt32;
  VS: PInteger;
  VI: PUInt32;
  M: PUInt64;
begin
  LeaveCount := 0;
  WriteIdx := 0;
  if Players[Slot].VisCount > 0 then
  begin
    VS := @Players[Slot].VisSlots[0];
    VI := @Players[Slot].VisIds[0];
    M := @W.Mark[0];
    Kept := UInt64(W.CurStamp + 1) shl 32;
    for I := 0 to Players[Slot].VisCount - 1 do
    begin
      Other := VS[I];
      Id := VI[I];
      { Kept this tick with the same id: a slot reused by another player
        carries the new id in its mark, so the old entry leaves }
      if M[Other] = (Kept or Id) then
      begin
        VS[WriteIdx] := Other;
        VI[WriteIdx] := Id;
        Inc(WriteIdx);
      end
      else
      begin
        if LeaveCount >= Length(W.LeaveScratch) then
          SetLength(W.LeaveScratch, Length(W.LeaveScratch) * 2);
        W.LeaveScratch[LeaveCount] := Id;
        Inc(LeaveCount);
      end;
    end;
  end;
  Players[Slot].VisCount := WriteIdx;
  VisAtSurvey[Slot] := WriteIdx;
  SurveyLast[Slot] := Tick;
  { Next survey on the slot's own phase, so viewers welcomed together don't
    all survey on the same tick; the gap is never more than 4 }
  SurveyNext[Slot] := Tick + 4 - ((Tick + UInt32(Slot)) and 3);
  Inc(W.StLeaves, LeaveCount);
  Inc(W.StStates, StateCount);

  LIdx := 0;
  while LIdx < LeaveCount do
  begin
    LChunk := LeaveCount - LIdx;
    if LChunk > 320 then LChunk := 320;
    FLen := 9 + LChunk * 4;
    RelPtr := AllocReliableBuf(Slot, FLen);
    if RelPtr <> nil then
    begin
      LPos := 0;
      WriteU16(RelPtr, LPos, Word(1 + 4 + 2 + LChunk * 4));
      WriteU8(RelPtr, LPos, OP_LEAVE);
      WriteU32(RelPtr, LPos, Tick);
      WriteU16(RelPtr, LPos, Word(LChunk));
      for I := 0 to LChunk - 1 do
        WriteU32(RelPtr, LPos, W.LeaveScratch[LIdx + I]);
    end;
    Inc(LIdx, LChunk);
  end;

  if LeaderboardPending then
    EnqueueReliable(Slot, @LeaderboardBuf[0], LeaderboardLen);

  SendTickForPlayer(Slot, StateCount, W);
end;

{ Near tick (survey scheme): a player within 50 units welcomed since this
  viewer's last survey may not be in view yet. Entries added since the survey
  sit at the end of the list, so only those are searched. }
procedure AddNearNewcomer(Slot, K, Other: Integer; OId: UInt32;
  var W: TWorkerScratch; var StateCount: Integer);
var
  I, NewCap, FLen: Integer;
  RelPtr: PByte;
begin
  for I := VisAtSurvey[Slot] to Players[Slot].VisCount - 1 do
    if Players[Slot].VisIds[I] = OId then
    begin
      PutRecK(W, StateCount, K);
      Inc(StateCount);
      Exit;
    end;
  I := Players[Slot].VisCount;
  if I >= Length(Players[Slot].VisSlots) then
  begin
    NewCap := Length(Players[Slot].VisSlots) * 2;
    if NewCap < 64 then NewCap := 64;
    SetLength(Players[Slot].VisSlots, NewCap);
    SetLength(Players[Slot].VisIds, NewCap);
  end;
  Players[Slot].VisSlots[I] := Other;
  Players[Slot].VisIds[I] := OId;
  Inc(Players[Slot].VisCount);
  Inc(W.StNewVis);
  FLen := InfoLen[Other];
  if FLen > 0 then
  begin
    RelPtr := AllocReliableBuf(Slot, FLen);
    if RelPtr <> nil then
      Move(InfoFrames[Other * INFO_STRIDE], RelPtr^, FLen);
  end
  else
  begin
    FLen := 8 + Length(Players[Other].Name);
    RelPtr := AllocReliableBuf(Slot, FLen);
    if RelPtr <> nil then
      BuildInfoFrame(RelPtr, OId, Players[Other].Name);
  end;
  PutRecK(W, StateCount, K);
  Inc(StateCount);
end;

procedure NearHit(Slot, K: Integer; var W: TWorkerScratch; var StateCount: Integer); inline;
begin
  if GridSlot[K] = Slot then Exit;
  if GridJoin[K] > SurveyLast[Slot] then
    AddNearNewcomer(Slot, K, GridSlot[K], GridId[K], W, StateCount)
  else
  begin
    PutRecK(W, StateCount, K);
    Inc(StateCount);
  end;
end;

procedure FinishNearAndSend(Slot: Integer; StateCount: Integer; var W: TWorkerScratch);
begin
  Inc(W.StStates, StateCount);
  if LeaderboardPending then
    EnqueueReliable(Slot, @LeaderboardBuf[0], LeaderboardLen);
  SendTickForPlayer(Slot, StateCount, W);
end;

{ Near tick: the row's hits (ascending grid entries) become records. With
  nobody welcomed since this viewer's last survey, consecutive entries are
  copied as one run, skipping only the viewer; otherwise each goes through
  NearHit, which looks out for newcomers. }
procedure EmitNearHits(Slot, N: Integer; Fast: Boolean; var W: TWorkerScratch;
  var StateCount: Integer);
var
  I, J, First, Last, SelfK, Len: Integer;
begin
  if not Fast then
  begin
    for I := 0 to N - 1 do
      NearHit(Slot, W.Hits[I], W, StateCount);
    Exit;
  end;
  if (StateCount + N) * STATE_REC_SIZE + 16 > Length(W.StateBytes) then
  begin
    Len := Length(W.StateBytes) * 2;
    while (StateCount + N) * STATE_REC_SIZE + 16 > Len do Len := Len * 2;
    SetLength(W.StateBytes, Len);
  end;
  SelfK := PlayerGridK[Slot];
  I := 0;
  while I < N do
  begin
    First := W.Hits[I];
    J := I;
    while (J + 1 < N) and (W.Hits[J + 1] = W.Hits[J] + 1) do Inc(J);
    Last := W.Hits[J];
    if (SelfK >= First) and (SelfK <= Last) then
    begin
      if SelfK > First then
      begin
        Move(GridRec[First * STATE_REC_SIZE], W.StateBytes[StateCount * STATE_REC_SIZE],
          (SelfK - First) * STATE_REC_SIZE);
        Inc(StateCount, SelfK - First);
      end;
      First := SelfK + 1;
    end;
    if Last >= First then
    begin
      Len := Last - First + 1;
      if Len = 1 then
        PutRecK(W, StateCount, First)
      else
        Move(GridRec[First * STATE_REC_SIZE], W.StateBytes[StateCount * STATE_REC_SIZE],
          Len * STATE_REC_SIZE);
      Inc(StateCount, Len);
    end;
    I := J + 1;
  end;
end;

procedure ProcessNear4(Slot: Integer; var W: TWorkerScratch);
var
  I, Cx0, Cx1, Cy0, Cy1, Gy, Cell, K, KEnd, StateCount, NH: Integer;
  Px, Py, Dx, Dy, Half, Ey, EySq: Single;
  PxA, PyA, NearA: array[0..3] of Single;
  Vpx, Vpy, VNearSq, Vdx, Vdy, Vd2: TS4;
  Mask: Cardinal;
  Fast: Boolean;
  H: PInteger;
begin
  Px := PosX[Slot];
  Py := PosY[Slot];
  for I := 0 to 3 do
  begin
    PxA[I] := Px;
    PyA[I] := Py;
    NearA[I] := Single(NEAR_RADIUS_SQ);
  end;
  Vpx := VectorLoad(TS4, @PxA[0]);
  Vpy := VectorLoad(TS4, @PyA[0]);
  VNearSq := VectorLoad(TS4, @NearA[0]);
  Cy0 := Trunc(Py - Single(NEAR_RADIUS)) div GRID_CELL;
  Cy1 := Trunc(Py + Single(NEAR_RADIUS)) div GRID_CELL;
  if Cy0 < 0 then Cy0 := 0;
  if Cy1 >= GRID_DIM then Cy1 := GRID_DIM - 1;
  StateCount := 0;
  Fast := GridLastJoin <= SurveyLast[Slot];
  for Gy := Cy0 to Cy1 do
  begin
    Ey := Single(Gy * GRID_CELL) - Py;
    if Ey < 0.0 then
    begin
      Ey := Py - Single((Gy + 1) * GRID_CELL);
      if Ey < 0.0 then Ey := 0.0;
    end;
    EySq := Ey * Ey;
    if EySq > Single(NEAR_RADIUS_SQ) then Continue;
    Half := Sqrt(Single(NEAR_RADIUS_SQ) - EySq) + 0.01;
    Cx0 := Trunc(Px - Half) div GRID_CELL;
    Cx1 := Trunc(Px + Half) div GRID_CELL;
    if Cx0 < 0 then Cx0 := 0;
    if Cx1 >= GRID_DIM then Cx1 := GRID_DIM - 1;
    Cell := Gy * GRID_DIM;
    K := CellStart[Cell + Cx0];
    KEnd := CellStart[Cell + Cx1] + CellCounts[Cell + Cx1];
    if KEnd <= K then Continue;
    if Length(W.Hits) < KEnd - K + 8 then
      SetLength(W.Hits, 2 * (KEnd - K) + 8);
    H := @W.Hits[0];
    NH := 0;
    { Branch-free filter: each mask writes all 4 lanes' candidate indices,
      and only its set bits count }
    while K + 4 <= KEnd do
    begin
      Vdx := VectorLoad(TS4, @GridX[K]) - Vpx;
      Vdy := VectorLoad(TS4, @GridY[K]) - Vpy;
      Vd2 := Vdx * Vdx + Vdy * Vdy;
      Mask := VectorMask(Vd2 <= VNearSq);
      H[NH + 0] := K + NearBits[Mask, 0];
      H[NH + 1] := K + NearBits[Mask, 1];
      H[NH + 2] := K + NearBits[Mask, 2];
      H[NH + 3] := K + NearBits[Mask, 3];
      Inc(NH, NearCnt[Mask]);
      Inc(K, 4);
    end;
    while K < KEnd do
    begin
      Dx := GridX[K] - Px;
      Dy := GridY[K] - Py;
      if Dx * Dx + Dy * Dy <= Single(NEAR_RADIUS_SQ) then
      begin
        H[NH] := K;
        Inc(NH);
      end;
      Inc(K);
    end;
    if NH > 0 then
      EmitNearHits(Slot, NH, Fast, W, StateCount);
  end;
  FinishNearAndSend(Slot, StateCount, W);
end;

[Target('avx2')]
procedure ProcessNear8(Slot: Integer; var W: TWorkerScratch);
var
  I, Cx0, Cx1, Cy0, Cy1, Gy, Cell, K, KEnd, StateCount, NH: Integer;
  Px, Py, Dx, Dy, Half, Ey, EySq: Single;
  PxA, PyA, NearA: array[0..7] of Single;
  Vpx, Vpy, VNearSq, Vdx, Vdy, Vd2: TS8;
  Mask: Cardinal;
  Fast: Boolean;
  H: PInteger;
begin
  Px := PosX[Slot];
  Py := PosY[Slot];
  for I := 0 to 7 do
  begin
    PxA[I] := Px;
    PyA[I] := Py;
    NearA[I] := Single(NEAR_RADIUS_SQ);
  end;
  Vpx := VectorLoad(TS8, @PxA[0]);
  Vpy := VectorLoad(TS8, @PyA[0]);
  VNearSq := VectorLoad(TS8, @NearA[0]);
  Cy0 := Trunc(Py - Single(NEAR_RADIUS)) div GRID_CELL;
  Cy1 := Trunc(Py + Single(NEAR_RADIUS)) div GRID_CELL;
  if Cy0 < 0 then Cy0 := 0;
  if Cy1 >= GRID_DIM then Cy1 := GRID_DIM - 1;
  StateCount := 0;
  Fast := GridLastJoin <= SurveyLast[Slot];
  for Gy := Cy0 to Cy1 do
  begin
    Ey := Single(Gy * GRID_CELL) - Py;
    if Ey < 0.0 then
    begin
      Ey := Py - Single((Gy + 1) * GRID_CELL);
      if Ey < 0.0 then Ey := 0.0;
    end;
    EySq := Ey * Ey;
    if EySq > Single(NEAR_RADIUS_SQ) then Continue;
    Half := Sqrt(Single(NEAR_RADIUS_SQ) - EySq) + 0.01;
    Cx0 := Trunc(Px - Half) div GRID_CELL;
    Cx1 := Trunc(Px + Half) div GRID_CELL;
    if Cx0 < 0 then Cx0 := 0;
    if Cx1 >= GRID_DIM then Cx1 := GRID_DIM - 1;
    Cell := Gy * GRID_DIM;
    K := CellStart[Cell + Cx0];
    KEnd := CellStart[Cell + Cx1] + CellCounts[Cell + Cx1];
    if KEnd <= K then Continue;
    if Length(W.Hits) < KEnd - K + 8 then
      SetLength(W.Hits, 2 * (KEnd - K) + 8);
    H := @W.Hits[0];
    NH := 0;
    { Branch-free filter: each mask writes all 8 lanes' candidate indices,
      and only its set bits count }
    while K + 8 <= KEnd do
    begin
      Vdx := VectorLoad(TS8, @GridX[K]) - Vpx;
      Vdy := VectorLoad(TS8, @GridY[K]) - Vpy;
      Vd2 := Vdx * Vdx + Vdy * Vdy;
      Mask := VectorMask(Vd2 <= VNearSq);
      H[NH + 0] := K + NearBits[Mask, 0];
      H[NH + 1] := K + NearBits[Mask, 1];
      H[NH + 2] := K + NearBits[Mask, 2];
      H[NH + 3] := K + NearBits[Mask, 3];
      H[NH + 4] := K + NearBits[Mask, 4];
      H[NH + 5] := K + NearBits[Mask, 5];
      H[NH + 6] := K + NearBits[Mask, 6];
      H[NH + 7] := K + NearBits[Mask, 7];
      Inc(NH, NearCnt[Mask]);
      Inc(K, 8);
    end;
    while K < KEnd do
    begin
      Dx := GridX[K] - Px;
      Dy := GridY[K] - Py;
      if Dx * Dx + Dy * Dy <= Single(NEAR_RADIUS_SQ) then
      begin
        H[NH] := K;
        Inc(NH);
      end;
      Inc(K);
    end;
    if NH > 0 then
      EmitNearHits(Slot, NH, Fast, W, StateCount);
  end;
  FinishNearAndSend(Slot, StateCount, W);
end;

procedure ProcessVisibilityAndSend4(Slot: Integer; var W: TWorkerScratch);
var
  I, Cx0, Cx1, Cy0, Cy1, Gy, Cell, K, KEnd, Lane, StateCount: Integer;
  Px, Py, Ox, Oy, Dx, Dy, DistSq, Half, Ey, EySq: Single;
  Px4, Py4, Keep4: array[0..3] of Single;
  Vpx, Vpy, VKeepSq, Vdx, Vdy, Vd2: TS4;
  Mask: Cardinal;
  TickPhase: Cardinal;
begin
  MarkPreviousView(Slot, W);

  Px := PosX[Slot];
  Py := PosY[Slot];
  for I := 0 to 3 do
  begin
    Px4[I] := Px;
    Py4[I] := Py;
    Keep4[I] := Single(AOI_KEEP_SQ);
  end;
  Vpx := VectorLoad(TS4, @Px4[0]);
  Vpy := VectorLoad(TS4, @Py4[0]);
  VKeepSq := VectorLoad(TS4, @Keep4[0]);

  { Rows overlapping [Py - AOI_KEEP, Py + AOI_KEEP], so the 150/155
  hysteresis holds on every side, not just the high one }
  Cy0 := Trunc(Py - Single(AOI_KEEP)) div GRID_CELL;
  Cy1 := Trunc(Py + Single(AOI_KEEP)) div GRID_CELL;
  if Cy0 < 0 then Cy0 := 0;
  if Cy1 >= GRID_DIM then Cy1 := GRID_DIM - 1;

  StateCount := 0;
  TickPhase := Tick and 3;

  for Gy := Cy0 to Cy1 do
  begin
    Ey := Single(Gy * GRID_CELL) - Py;
    if Ey < 0.0 then
    begin
      Ey := Py - Single((Gy + 1) * GRID_CELL);
      if Ey < 0.0 then Ey := 0.0;
    end;
    EySq := Ey * Ey;
    if EySq > Single(AOI_KEEP_SQ) then Continue;
    { The circle's half-width at this row's nearest y (plus a hair against
      rounding) gives the row's cells; the grid stores a row's cells back to
      back, so they are one contiguous run of entries }
    Half := Sqrt(Single(AOI_KEEP_SQ) - EySq) + 0.01;
    Cx0 := Trunc(Px - Half) div GRID_CELL;
    Cx1 := Trunc(Px + Half) div GRID_CELL;
    if Cx0 < 0 then Cx0 := 0;
    if Cx1 >= GRID_DIM then Cx1 := GRID_DIM - 1;
    Cell := Gy * GRID_DIM;
    K := CellStart[Cell + Cx0];
    KEnd := CellStart[Cell + Cx1] + CellCounts[Cell + Cx1];
    while K + 4 <= KEnd do
    begin
      Vdx := VectorLoad(TS4, @GridX[K]) - Vpx;
      Vdy := VectorLoad(TS4, @GridY[K]) - Vpy;
      Vd2 := Vdx * Vdx + Vdy * Vdy;
      Mask := VectorMask(Vd2 <= VKeepSq);
      { Visit only the lanes that hit: lowest set bit, then clear it }
      while Mask <> 0 do
      begin
        Lane := Integer(CountTrailingZeros(Mask));
        StateCount := AddVisibleNeighbor(Slot, K + Lane, Px, Py, TickPhase, W, StateCount);
        Mask := Mask and (Mask - 1);
      end;
      Inc(K, 4);
    end;
    while K < KEnd do
    begin
      Ox := GridX[K];
      Oy := GridY[K];
      Dx := Ox - Px;
      Dy := Oy - Py;
      DistSq := Dx * Dx + Dy * Dy;
      if DistSq <= Single(AOI_KEEP_SQ) then
        StateCount := AddVisibleNeighbor(Slot, K, Px, Py, TickPhase, W, StateCount);
      Inc(K);
    end;
  end;

  FinishVisibilityAndSend(Slot, StateCount, W);
end;

[Target('avx2')]
procedure ProcessVisibilityAndSend8(Slot: Integer; var W: TWorkerScratch);
var
  I, Cx0, Cx1, Cy0, Cy1, Gy, Cell, K, KEnd, Lane, StateCount: Integer;
  Px, Py, Ox, Oy, Dx, Dy, DistSq, Half, Ey, EySq: Single;
  Px8, Py8, Keep8: array[0..7] of Single;
  Vpx, Vpy, VKeepSq, Vdx, Vdy, Vd2: TS8;
  Mask: Cardinal;
  TickPhase: Cardinal;
begin
  MarkPreviousView(Slot, W);

  Px := PosX[Slot];
  Py := PosY[Slot];
  for I := 0 to 7 do
  begin
    Px8[I] := Px;
    Py8[I] := Py;
    Keep8[I] := Single(AOI_KEEP_SQ);
  end;
  Vpx := VectorLoad(TS8, @Px8[0]);
  Vpy := VectorLoad(TS8, @Py8[0]);
  VKeepSq := VectorLoad(TS8, @Keep8[0]);

  { Rows overlapping [Py - AOI_KEEP, Py + AOI_KEEP], so the 150/155
  hysteresis holds on every side, not just the high one }
  Cy0 := Trunc(Py - Single(AOI_KEEP)) div GRID_CELL;
  Cy1 := Trunc(Py + Single(AOI_KEEP)) div GRID_CELL;
  if Cy0 < 0 then Cy0 := 0;
  if Cy1 >= GRID_DIM then Cy1 := GRID_DIM - 1;

  StateCount := 0;
  TickPhase := Tick and 3;

  for Gy := Cy0 to Cy1 do
  begin
    Ey := Single(Gy * GRID_CELL) - Py;
    if Ey < 0.0 then
    begin
      Ey := Py - Single((Gy + 1) * GRID_CELL);
      if Ey < 0.0 then Ey := 0.0;
    end;
    EySq := Ey * Ey;
    if EySq > Single(AOI_KEEP_SQ) then Continue;
    { The circle's half-width at this row's nearest y (plus a hair against
      rounding) gives the row's cells; the grid stores a row's cells back to
      back, so they are one contiguous run of entries }
    Half := Sqrt(Single(AOI_KEEP_SQ) - EySq) + 0.01;
    Cx0 := Trunc(Px - Half) div GRID_CELL;
    Cx1 := Trunc(Px + Half) div GRID_CELL;
    if Cx0 < 0 then Cx0 := 0;
    if Cx1 >= GRID_DIM then Cx1 := GRID_DIM - 1;
    Cell := Gy * GRID_DIM;
    K := CellStart[Cell + Cx0];
    KEnd := CellStart[Cell + Cx1] + CellCounts[Cell + Cx1];
    while K + 8 <= KEnd do
    begin
      Vdx := VectorLoad(TS8, @GridX[K]) - Vpx;
      Vdy := VectorLoad(TS8, @GridY[K]) - Vpy;
      Vd2 := Vdx * Vdx + Vdy * Vdy;
      Mask := VectorMask(Vd2 <= VKeepSq);
      { Visit only the lanes that hit: lowest set bit, then clear it }
      while Mask <> 0 do
      begin
        Lane := Integer(CountTrailingZeros(Mask));
        StateCount := AddVisibleNeighbor(Slot, K + Lane, Px, Py, TickPhase, W, StateCount);
        Mask := Mask and (Mask - 1);
      end;
      Inc(K, 8);
    end;
    while K < KEnd do
    begin
      Ox := GridX[K];
      Oy := GridY[K];
      Dx := Ox - Px;
      Dy := Oy - Py;
      DistSq := Dx * Dx + Dy * Dy;
      if DistSq <= Single(AOI_KEEP_SQ) then
        StateCount := AddVisibleNeighbor(Slot, K, Px, Py, TickPhase, W, StateCount);
      Inc(K);
    end;
  end;

  FinishVisibilityAndSend(Slot, StateCount, W);
end;

function WorkerLoop(Arg: Pointer): Pointer; cdecl;
var
  WId: Integer;
  MyGen: UInt32;
  U, K, Phase: Integer;
  BusyT0: UInt64;
{$IFDEF LINUX}
  P, I: Integer;
  PinSet: array[0..15] of UInt64;
{$ENDIF}
begin
  WId := PInteger(Arg)^;
  MyGen := 0;
{$IFDEF LINUX}
  if WorkerCpu[WId] >= 0 then
  begin
    FillChar(PinSet, SizeOf(PinSet), 0);
    PinSet[WorkerCpu[WId] shr 6] := UInt64(1) shl (WorkerCpu[WId] and 63);
    c_sched_setaffinity(0, SizeOf(PinSet), @PinSet);
  end;
{$ENDIF}
  while True do
  begin
    c_pthread_mutex_lock(@WorkMutex[0]);
    while WorkGen = MyGen do
      c_pthread_cond_wait(@WorkStartCond[0], @WorkMutex[0]);
    MyGen := WorkGen;
    Phase := WorkPhase;
    c_pthread_mutex_unlock(@WorkMutex[0]);
    if Phase = 1 then
    begin
      { Socket reads: one port at a time until all are taken }
      while True do
      begin
        c_pthread_mutex_lock(@WorkMutex[0]);
        U := WorkNextUnit;
        if U < Length(Sockets) then
          Inc(WorkNextUnit)
        else
          U := -1;
        c_pthread_mutex_unlock(@WorkMutex[0]);
        if U < 0 then Break;
        PortRx[U].DrainCount := PullSocket(U, WorkerScratch[WId]);
      end;
      c_pthread_mutex_lock(@WorkMutex[0]);
      Inc(WorkersDone);
      if WorkersDone = NumWorkers then
        c_pthread_cond_signal(@WorkDoneCond[0]);
      c_pthread_mutex_unlock(@WorkMutex[0]);
      Continue;
    end;
    BusyT0 := NowUs;

    while True do
    begin
      c_pthread_mutex_lock(@WorkMutex[0]);
      U := WorkNextUnit;
      if U < WorkUnitCount then
        Inc(WorkNextUnit)
      else
        U := -1;
      c_pthread_mutex_unlock(@WorkMutex[0]);

      if U < 0 then Break;
      { Every slot in a unit is welcomed and on the same port (PrepareTickGrid) }
      if UseAvx2 then
      begin
        for K := WorkUnitStart[U] to WorkUnitEnd[U] do
          if SurveyMode and (Tick < SurveyNext[WorkSlots[K]]) then
            ProcessNear8(WorkSlots[K], WorkerScratch[WId])
          else
            ProcessVisibilityAndSend8(WorkSlots[K], WorkerScratch[WId]);
      end
      else
      begin
        for K := WorkUnitStart[U] to WorkUnitEnd[U] do
          if SurveyMode and (Tick < SurveyNext[WorkSlots[K]]) then
            ProcessNear4(WorkSlots[K], WorkerScratch[WId])
          else
            ProcessVisibilityAndSend4(WorkSlots[K], WorkerScratch[WId]);
      end;
{$IFDEF LINUX}
      { Send the unit now instead of holding it until the worker runs dry }
      if WorkerScratch[WId].TxCount > 0 then
      begin
        WorkerScratch[WId].ProbeThis := (U = ProbeUnit);
        FlushTxBatch(WorkerScratch[WId].TxPort, WorkerScratch[WId]);
      end;
{$ENDIF}
    end;

{$IFDEF LINUX}
    { Safety net: normally empty, every unit flushes its batch }
    if WorkerScratch[WId].TxCount > 0 then
      FlushTxBatch(WorkerScratch[WId].TxPort, WorkerScratch[WId]);
{$ENDIF}

    Inc(WorkerScratch[WId].StBusyUs, NowUs - BusyT0);
    c_pthread_mutex_lock(@WorkMutex[0]);
    Inc(WorkersDone);
    if WorkersDone = NumWorkers then
      c_pthread_cond_signal(@WorkDoneCond[0]);
    c_pthread_mutex_unlock(@WorkMutex[0]);
  end;
  Result := nil;
end;

procedure InitNearBits;
var
  M, B, C: Integer;
begin
  for M := 0 to 255 do
  begin
    C := 0;
    for B := 0 to 7 do
    begin
      { C counts the set bits below B, so it never passes B }
      invariant (C >= 0) and (C <= B);
      NearBits[M, B] := 0;
      if (M shr B) and 1 <> 0 then
      begin
        NearBits[M, C] := Byte(B);
        Inc(C);
      end;
    end;
    NearCnt[M] := Byte(C);
  end;
end;

procedure InitWorkerPool;
var
  I{$IFDEF LINUX}, K{$ENDIF}: Integer;
begin
  InitNearBits;
  c_pthread_mutex_init(@WorkMutex[0], nil);
  c_pthread_cond_init(@WorkStartCond[0], nil);
  c_pthread_cond_init(@WorkDoneCond[0], nil);
  SetLength(PortCounts, Length(Sockets));
  SetLength(PortCursor, Length(Sockets));
  I := MAX_PLAYERS_CAP div WORK_UNIT_SIZE + Length(Sockets) + 1;
  SetLength(WorkUnitStart, I);
  SetLength(WorkUnitEnd, I);
  SetLength(WorkUnitPort, I);
{$IFDEF LINUX}
  for I := 0 to NumWorkers - 1 do
  begin
    InitTxMsgs(WorkerScratch[I]);
    for K := 0 to RX_DIRECT_BATCH - 1 do
    begin
      FillChar(WorkerScratch[I].RxMsgs[K], SizeOf(TMmsghdr), 0);
      WorkerScratch[I].RxMsgs[K].msg_hdr.msg_iov := @WorkerScratch[I].RxIovs[K];
      WorkerScratch[I].RxMsgs[K].msg_hdr.msg_iovlen := 1;
      WorkerScratch[I].RxIovs[K].iov_len := DGRAM_MAX + 64;
    end;
  end;
{$ENDIF}
  for I := 0 to NumWorkers - 1 do
  begin
    WorkerIds[I] := I;
    c_pthread_create(WorkerThreads[I], nil, @WorkerLoop, @WorkerIds[I]);
  end;
end;

function BindUdpSocket(const Host: string; Port: Integer): TSocket;
var
  S, Flags: LongInt;
  Addr: TSockAddrIn;
begin
  S := c_socket(AF_INET, SOCK_DGRAM, 0);
  if S < 0 then
  begin
    WriteLn('socket() failed');
    Halt(1);
  end;
  Flags := c_fcntl(S, F_GETFL, 0);
  if Flags >= 0 then
    c_fcntl(S, F_SETFL, Flags or O_NONBLOCK);
  FillChar(Addr, SizeOf(Addr), 0);
{$IFDEF DARWIN}
  Addr.len := SizeOf(TSockAddrIn);
{$ENDIF}
  Addr.family := AF_INET;
  Addr.port := Word((Port shr 8) or ((Port and $FF) shl 8));
  if (Host = '') or (Host = '0.0.0.0') then
    Addr.addr := 0
  else if c_inet_pton(AF_INET, PChar(Host), @Addr.addr) <= 0 then
  begin
    WriteLn('invalid bind address: ', Host);
    Halt(1);
  end;
  if c_bind(S, @Addr, SizeOf(Addr)) <> 0 then
  begin
    WriteLn('bind() failed on port ', Port);
    Halt(1);
  end;
{$IFDEF LINUX}
  { Fixed transmit hash: connect() gives the socket a random sk_txhash without
    sending anything, and disconnecting (AF_UNSPEC) keeps it and the bound
    port. GSO packets then skip flow dissection and the socket always feeds the
    same NIC TX queue. Technique from the Snow Man's Land entry. If there is
    no route (e.g. a loopback-only bind) the connect fails and nothing changes. }
  FillChar(Addr, SizeOf(Addr), 0);
  Addr.family := AF_INET;
  Addr.port := Word(9 shl 8);            { port 9 (discard), network order }
  Addr.addr := $01FFFF0A;               { 10.255.255.1, network order }
  if c_connect(S, @Addr, SizeOf(Addr)) = 0 then
  begin
    FillChar(Addr, SizeOf(Addr), 0);    { family 0 = AF_UNSPEC: disconnect }
    if c_connect(S, @Addr, SizeOf(Addr)) <> 0 then
    begin
      { Still connected: it would drop every client's datagrams }
      WriteLn('disconnect after txhash setup failed on port ', Port);
      Halt(1);
    end;
  end;
{$ENDIF}
  Result := S;
end;

procedure BroadcastLeaderboard;
var
  TopSlots: array[0..4] of Integer;
  TopCount, I, J, Pos, BodyLen: Integer;
  S: UInt64;
begin
  TopCount := 0;
  for I := 0 to MaxSlotUsed do
  begin
    if Players[I].Active and Players[I].Welcomed then
    begin
      S := Players[I].SurgeScore;
      if (TopCount < 5) or (S > Players[TopSlots[TopCount - 1]].SurgeScore) then
      begin
        if TopCount < 5 then Inc(TopCount);
        J := TopCount - 1;
        while (J > 0) and (S > Players[TopSlots[J - 1]].SurgeScore) do
        begin
          TopSlots[J] := TopSlots[J - 1];
          Dec(J);
        end;
        TopSlots[J] := I;
      end;
    end;
  end;
  if TopCount = 0 then Exit;

  Pos := 2;
  WriteU8(@LeaderboardBuf[0], Pos, OP_EXT_LEADERBOARD);
  WriteU8(@LeaderboardBuf[0], Pos, Byte(TopCount));
  for I := 0 to TopCount - 1 do
  begin
    WriteU32(@LeaderboardBuf[0], Pos, Players[TopSlots[I]].PlayerId);
    WriteU64(@LeaderboardBuf[0], Pos, Players[TopSlots[I]].SurgeScore);
    WriteStr(@LeaderboardBuf[0], Pos, Players[TopSlots[I]].Name);
  end;
  BodyLen := Pos - 2;
  LeaderboardBuf[0] := Byte(BodyLen and $FF);
  LeaderboardBuf[1] := Byte((BodyLen shr 8) and $FF);
  LeaderboardLen := Pos;
  LeaderboardPending := True;
end;

procedure StepMovementVec4(Count: Integer);
var
  I, J: Integer;
  S5, S0, SMax: array[0..3] of Single;
  V5, V0, VMax, Vx, Vy: TS4;
  Tx, Ty: Single;
begin
  for J := 0 to 3 do
  begin
    S5[J] := Single(MOVE_SPEED);
    S0[J] := 0.0;
    SMax[J] := Single(WORLD_SIZE);
  end;
  V5 := VectorLoad(TS4, @S5[0]);
  V0 := VectorLoad(TS4, @S0[0]);
  VMax := VectorLoad(TS4, @SMax[0]);

  I := 0;
  while I + 4 <= Count do
  begin
    Vx := VectorLoad(TS4, @PosX[I]) + V5 * VectorLoad(TS4, @NormDx[I]);
    Vy := VectorLoad(TS4, @PosY[I]) + V5 * VectorLoad(TS4, @NormDy[I]);
    VectorStore(@PosX[I], Vx);
    VectorStore(@PosY[I], Vy);
    if (VectorMask((Vx < V0) or (Vx > VMax)) <> 0) or (VectorMask((Vy < V0) or (Vy > VMax)) <> 0) then
    begin
      for J := 0 to 3 do
      begin
        if PosX[I + J] < 0.0 then PosX[I + J] := 0.0 else if PosX[I + J] > Single(WORLD_SIZE) then PosX[I + J] := Single(WORLD_SIZE);
        if PosY[I + J] < 0.0 then PosY[I + J] := 0.0 else if PosY[I + J] > Single(WORLD_SIZE) then PosY[I + J] := Single(WORLD_SIZE);
      end;
    end;
    Inc(I, 4);
  end;
  while I < Count do
  begin
    Tx := PosX[I] + Single(MOVE_SPEED) * NormDx[I];
    Ty := PosY[I] + Single(MOVE_SPEED) * NormDy[I];
    if Tx < 0.0 then Tx := 0.0 else if Tx > Single(WORLD_SIZE) then Tx := Single(WORLD_SIZE);
    if Ty < 0.0 then Ty := 0.0 else if Ty > Single(WORLD_SIZE) then Ty := Single(WORLD_SIZE);
    PosX[I] := Tx;
    PosY[I] := Ty;
    Inc(I);
  end;
end;

[Target('avx2')]
procedure StepMovementVec8(Count: Integer);
var
  I, J: Integer;
  S5, S0, SMax: array[0..7] of Single;
  V5, V0, VMax, Vx, Vy: TS8;
  Tx, Ty: Single;
begin
  for J := 0 to 7 do
  begin
    S5[J] := Single(MOVE_SPEED);
    S0[J] := 0.0;
    SMax[J] := Single(WORLD_SIZE);
  end;
  V5 := VectorLoad(TS8, @S5[0]);
  V0 := VectorLoad(TS8, @S0[0]);
  VMax := VectorLoad(TS8, @SMax[0]);

  I := 0;
  while I + 8 <= Count do
  begin
    Vx := VectorLoad(TS8, @PosX[I]) + V5 * VectorLoad(TS8, @NormDx[I]);
    Vy := VectorLoad(TS8, @PosY[I]) + V5 * VectorLoad(TS8, @NormDy[I]);
    VectorStore(@PosX[I], Vx);
    VectorStore(@PosY[I], Vy);
    if (VectorMask((Vx < V0) or (Vx > VMax)) <> 0) or (VectorMask((Vy < V0) or (Vy > VMax)) <> 0) then
    begin
      for J := 0 to 7 do
      begin
        if PosX[I + J] < 0.0 then PosX[I + J] := 0.0 else if PosX[I + J] > Single(WORLD_SIZE) then PosX[I + J] := Single(WORLD_SIZE);
        if PosY[I + J] < 0.0 then PosY[I + J] := 0.0 else if PosY[I + J] > Single(WORLD_SIZE) then PosY[I + J] := Single(WORLD_SIZE);
      end;
    end;
    Inc(I, 8);
  end;
  while I < Count do
  begin
    Tx := PosX[I] + Single(MOVE_SPEED) * NormDx[I];
    Ty := PosY[I] + Single(MOVE_SPEED) * NormDy[I];
    if Tx < 0.0 then Tx := 0.0 else if Tx > Single(WORLD_SIZE) then Tx := Single(WORLD_SIZE);
    if Ty < 0.0 then Ty := 0.0 else if Ty > Single(WORLD_SIZE) then Ty := Single(WORLD_SIZE);
    PosX[I] := Tx;
    PosY[I] := Ty;
    Inc(I);
  end;
end;

{ One tick of movement for slots 0..Count-1. On a map where every cell
  allows layer 0, the vector step is exact for players on layer 0; the few
  on another layer are stepped again from where they stood with the terrain
  rule. On any other map every player takes the terrain rule. }
procedure StepMovement(Count: Integer);
var
  I, N, S: Integer;
  X, Y: Single;
begin
  if not TerrainLayer0All then
  begin
    for I := 0 to Count - 1 do
    begin
      X := PosX[I];
      Y := PosY[I];
      StepTerrain(X, Y, NormDx[I], NormDy[I], LayerOf[I]);
      PosX[I] := X;
      PosY[I] := Y;
    end;
    Exit;
  end;
  N := 0;
  if NumOffLayer0 > 0 then
    for I := 0 to Count - 1 do
      if LayerOf[I] <> 0 then
      begin
        OffSlots[N] := I;
        OffX[N] := PosX[I];
        OffY[N] := PosY[I];
        Inc(N);
      end;
  if UseAvx2 then
    StepMovementVec8(Count)
  else
    StepMovementVec4(Count);
  for I := 0 to N - 1 do
  begin
    S := OffSlots[I];
    X := OffX[I];
    Y := OffY[I];
    StepTerrain(X, Y, NormDx[S], NormDy[S], LayerOf[S]);
    PosX[S] := X;
    PosY[S] := Y;
  end;
end;

{ P3MMO_TXPROBE=a.b.c.d:port:every (see ProbeEvery); anything else leaves it off }
procedure ParseTxProbe(const Spec: string);
var
  Parts: array[0..6] of Integer;
  NP, I, V: Integer;
  Ok: Boolean;
begin
  NP := 0; V := 0; Ok := Length(Spec) > 0;
  for I := 1 to Length(Spec) + 1 do
  begin
    if (I > Length(Spec)) or (Spec[I] = '.') or (Spec[I] = ':') then
    begin
      if NP > 6 then begin Ok := False; Break; end;
      Parts[NP] := V; Inc(NP); V := 0;
    end
    else if (Spec[I] >= '0') and (Spec[I] <= '9') then
      V := V * 10 + (Ord(Spec[I]) - Ord('0'))
    else
      Ok := False;
  end;
  if not Ok or (NP <> 6) or (Parts[5] <= 0) then Exit;
  FillChar(ProbeAddr, SizeOf(ProbeAddr), 0);
  ProbeAddr.family := AF_INET;
  ProbeAddr.port := Word(((Parts[4] and $FF) shl 8) or ((Parts[4] shr 8) and $FF));
  ProbeAddr.addr := Cardinal(Parts[0] and $FF) or (Cardinal(Parts[1] and $FF) shl 8) or
    (Cardinal(Parts[2] and $FF) shl 16) or (Cardinal(Parts[3] and $FF) shl 24);
  ProbeEvery := Parts[5];
  WriteLn('tx probe: every ', ProbeEvery, ' ticks to ', Parts[0], '.', Parts[1], '.',
    Parts[2], '.', Parts[3], ':', Parts[4]);
end;

{ One line per slow tick: when it started (late), the time in each phase,
  and what the workers did. Phase times are wall-clock microseconds; busy
  and send are summed over the workers. }
procedure LogTick(LateMs, TDrain, TMove, TGrid, TVis: UInt64);
var
  I, NewVis, Leaves, States, Msgs, Eagain, Dropped: Integer;
  SendUs, BusyUs, MaxBusy, SendBytes, PrUs, PrBytes: UInt64;
  PrMsgs: Integer;
begin
  SendBytes := 0; PrUs := 0; PrBytes := 0; PrMsgs := 0;
  NewVis := 0; Leaves := 0; States := 0; Msgs := 0; Eagain := 0; Dropped := 0;
  SendUs := 0; BusyUs := 0; MaxBusy := 0;
  for I := 0 to NumWorkers - 1 do
  begin
    Inc(NewVis, WorkerScratch[I].StNewVis);
    Inc(Leaves, WorkerScratch[I].StLeaves);
    Inc(States, WorkerScratch[I].StStates);
    Inc(Msgs, WorkerScratch[I].StMsgs);
    Inc(Eagain, WorkerScratch[I].StEagain);
    Inc(Dropped, WorkerScratch[I].StDropped);
    Inc(SendUs, WorkerScratch[I].StSendUs);
    Inc(BusyUs, WorkerScratch[I].StBusyUs);
    Inc(SendBytes, WorkerScratch[I].StSendBytes);
    Inc(PrUs, WorkerScratch[I].StProbeUs);
    Inc(PrBytes, WorkerScratch[I].StProbeBytes);
    Inc(PrMsgs, WorkerScratch[I].StProbeMsgs);
    WorkerScratch[I].StSendBytes := 0; WorkerScratch[I].StProbeUs := 0;
    WorkerScratch[I].StProbeBytes := 0; WorkerScratch[I].StProbeMsgs := 0;
    if WorkerScratch[I].StBusyUs > MaxBusy then MaxBusy := WorkerScratch[I].StBusyUs;
    WorkerScratch[I].StNewVis := 0; WorkerScratch[I].StLeaves := 0;
    WorkerScratch[I].StStates := 0; WorkerScratch[I].StMsgs := 0;
    WorkerScratch[I].StEagain := 0; WorkerScratch[I].StDropped := 0;
    WorkerScratch[I].StSendUs := 0; WorkerScratch[I].StBusyUs := 0;
  end;
  if PrMsgs > 0 then
  begin
    WriteLn('PROBE ', Tick, ' lo ', Msgs - PrMsgs, ' msgs ', SendBytes, ' B ', SendUs,
      ' us | nic ', PrMsgs, ' msgs ', PrBytes, ' B ', PrUs, ' us');
    Flush(Output);
  end;
  if (TDrain + TMove + TGrid + TVis >= TickLogUs) or (LateMs >= 5) then
  begin
    WriteLn('TICK ', Tick, ' phase ', Tick mod HOTSPOT_EVERY_TICKS, ' late ', LateMs,
      'ms | drain ', TDrain, ' move ', TMove, ' grid ', TGrid, ' vis ', TVis,
      ' total ', TDrain + TMove + TGrid + TVis, 'us | rx ', TickRxPkts,
      ' newvis ', NewVis, ' leaves ', Leaves, ' states ', States,
      ' | msgs ', Msgs, ' eagain ', Eagain, ' dropped ', Dropped,
      ' send ', SendUs, 'us busy ', BusyUs, 'us maxbusy ', MaxBusy, 'us');
    Flush(Output);
  end;
  TickRxPkts := 0;
end;

procedure RunServer(const Cfg: TServerConfig);
var
  I, RcvSz, SndSz, GotRcv, GotSnd: Integer;
  OptLen: LongWord;
{$IFDEF LINUX}
  MtuDisc: Integer;
{$ENDIF}
  StartMs, NextTickMs, Now, DueMs, LateMs: UInt64;
  T0, T1, T2, T3, T4: UInt64;
  Tmp: array[0..63] of Byte;
  FLen: Integer;
  Silent: Boolean;
begin
  InitServerState(Cfg);
  SkipAfterMs := UInt64(StrToIntDef(GetEnvironmentVariable('P3MMO_SKIP_LATE_MS'), 0));
  TickLogUs := UInt64(StrToIntDef(GetEnvironmentVariable('P3MMO_TICKLOG'), 0)) * 1000;
  ParseTxProbe(GetEnvironmentVariable('P3MMO_TXPROBE'));
  SurveyMode := GetEnvironmentVariable('P3MMO_SURVEY') <> '0';
  IoThreadsOn := GetEnvironmentVariable('P3MMO_IOTHREADS') = '1';
  UnitsByPort := GetEnvironmentVariable('P3MMO_UNITS') = 'port';
  if UnitsByPort then
    WriteLn('work units: port by port (P3MMO_UNITS=port)');
{$IFDEF LINUX}
  GsoMaxSegs := StrToIntDef(GetEnvironmentVariable('P3MMO_GSO_SEGS'), GSO_MAX_SEGS);
  if (GsoMaxSegs < 1) or (GsoMaxSegs > 64) then GsoMaxSegs := GSO_MAX_SEGS;
{$ENDIF}

  SetLength(Sockets, Cfg.NumPorts);
  { The kernel caps these at net.core.rmem_max / wmem_max (16 MB after
    ops/tune-linux.sh); setup.sh raises both caps so the 32 MB send buffer
    sticks. A deeper send buffer absorbs a tick's burst of sendmmsg calls. }
  RcvSz := 16 * 1024 * 1024;
  SndSz := 32 * 1024 * 1024;
  for I := 0 to Integer(Cfg.NumPorts) - 1 do
  begin
    Sockets[I] := BindUdpSocket(Cfg.BindAddr, Integer(Cfg.BasePort) + I);
    c_setsockopt(Sockets[I], SOL_SOCKET, SO_RCVBUF, @RcvSz, SizeOf(RcvSz));
    c_setsockopt(Sockets[I], SOL_SOCKET, SO_SNDBUF, @SndSz, SizeOf(SndSz));
{$IFDEF LINUX}
    MtuDisc := IP_PMTUDISC_DO;
    c_setsockopt(Sockets[I], IPPROTO_IP, IP_MTU_DISCOVER, @MtuDisc, SizeOf(MtuDisc));
{$ENDIF}
  end;

  InitIoThreads;
  InitWorkerPool;

  { What the kernel actually granted (Linux reports twice the usable size) }
  GotRcv := 0;
  GotSnd := 0;
  OptLen := SizeOf(GotRcv);
  c_getsockopt(Sockets[0], SOL_SOCKET, SO_RCVBUF, @GotRcv, @OptLen);
  OptLen := SizeOf(GotSnd);
  c_getsockopt(Sockets[0], SOL_SOCKET, SO_SNDBUF, @GotSnd, @OptLen);

  WriteLn('p3-mmo server listening on ', Cfg.BindAddr, ':', Cfg.BasePort, '-',
    Cfg.BasePort + Cfg.NumPorts - 1, ' (udp) | io threads ', Ord(IoThreadsOn) * Length(Sockets),
    ' | workers ', NumWorkers, ' | hotspot seed ', Cfg.HotspotSeed,
    ' | rcvbuf ', GotRcv div 1024, ' KB sndbuf ', GotSnd div 1024, ' KB');
  if Cfg.TerrainPath <> '' then
    WriteLn('terrain: ', Cfg.TerrainPath, ' (free ', IntToHex(TerrainFree, 1), ', hotspot ',
      IntToHex(TerrainHot, 1), ', hotspot on every cell: ', TerrainAllHot, ')');
  if SkipAfterMs > 0 then
    WriteLn('skip-late: on, ticks starting >= ', SkipAfterMs, ' ms late may go unsent (cap 0.3%)');
  Flush(Output);

  StartMs := NowMs;
  Tick := 0;

  while True do
  begin
    DueMs := StartMs + UInt64(Tick) * TICK_MS;
    NextTickMs := DueMs + TICK_MS;
    Now := NowMs;
    if Now > DueMs then LateMs := Now - DueMs else LateMs := 0;
    Silent := SkipThisTick(LateMs);

    { 1. Drain incoming UDP packets }
    T0 := NowUs;
    DrainSockets(Now);
    T1 := NowUs;

    { 2. Advance hotspot every 1200 ticks }
    if (Tick > 0) and ((Tick mod HOTSPOT_EVERY_TICKS) = 0) then
    begin
      HotspotAdvance(Hotspot);
      FLen := BuildHotspotFrame(@Tmp[0], Tick, Single(Hotspot.X), Single(Hotspot.Y), Single(HOTSPOT_RADIUS));
      for I := 0 to MaxSlotUsed do
      begin
        if Players[I].Active and Players[I].Welcomed then
          EnqueueReliable(I, @Tmp[0], FLen);
      end;
    end;

    { 3. Movement }
    if MaxSlotUsed >= 0 then
      StepMovement(MaxSlotUsed + 1);
    T2 := NowUs;

    { 4. Fused idle-drop, pulse-flash, leaderboard & spatial grid build }
    PrepareTickGrid(Now, (Tick > 0) and ((Tick mod 100) = 0));
    T3 := NowUs;

    { 5. Parallel visibility + send snapshots. A silent tick sends nothing:
      reliable frames stay in each player's resend queue, the leaderboard
      stays pending, and the visibility marks still hold what each player
      last received, so the next tick picks everything up. }
    if Silent then
    begin
      Inc(SilentTicks);
      WriteLn('skip-late: tick ', Tick, ' unsent (started ', LateMs, ' ms late, ', SilentTicks, ' so far)');
      Flush(Output);
    end
    else if MaxSlotUsed >= 0 then
    begin
      c_pthread_mutex_lock(@WorkMutex[0]);
      WorkPhase := 0;
      WorkNextUnit := 0;
      WorkersDone := 0;
{$IFDEF LINUX}
      ProbeUnit := -1;
      if (ProbeEvery > 0) and ((Tick mod ProbeEvery) = 0) then
        for I := 0 to WorkUnitCount - 1 do
          if (ProbeUnit < 0) and (WorkUnitPort[I] = 0) then
            ProbeUnit := I;
{$ENDIF}
      Inc(WorkGen);
      c_pthread_cond_broadcast(@WorkStartCond[0]);
      while WorkersDone < NumWorkers do
        c_pthread_cond_wait(@WorkDoneCond[0], @WorkMutex[0]);
      c_pthread_mutex_unlock(@WorkMutex[0]);
    end;
    if not Silent then
      LeaderboardPending := False;
    if TickLogUs > 0 then
    begin
      T4 := NowUs;
      LogTick(LateMs, T1 - T0, T2 - T1, T3 - T2, T4 - T3);
    end;

    Inc(Tick);
    SleepUntilMs(NextTickMs);
  end;
end;

end.
