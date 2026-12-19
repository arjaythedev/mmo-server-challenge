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
  end;

procedure RunServer(const Cfg: TServerConfig);

implementation

const
  GRID_CELL  = 50;
  GRID_DIM   = 200; { 10000 / 50 }
  GRID_CELLS = GRID_DIM * GRID_DIM;

  MAX_PLAYERS_CAP = 32768;
  MAX_WORKERS     = 16;
  MAX_PORTS       = 16;
  TX_BATCH        = 64;
  WORK_UNIT_SIZE  = TX_BATCH; { players of one port per work unit: one full sendmmsg }
  RESEND_TICKS    = 5;
  IDLE_TIMEOUT_MS = 5000;
  HELLO_TIMEOUT_MS = 5000;        { CONNECTed but no HELLO: drop (PROTOCOL.md) }
  MAX_RX_PKTS_PER_TICK = 256;     { per session, per tick (PROTOCOL.md) }
  MAX_RX_BYTES_PER_TICK = 262144; { 256 KB per session, per tick }
  MAX_INQ_PER_PORT = 16384;       { receive queue cap per port; excess is dropped }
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
    { Per observed slot, for the player being processed: CurStamp = was in
      view last tick, CurStamp + 1 = in view this tick. One array, so each
      neighbour costs one cache line instead of two. CurStamp steps by 2. }
    Mark: array of UInt32;
    CurStamp: UInt32;
    { This tick's STATE records, already in wire format (13 bytes each) }
    StateBytes: array of Byte;
    LeaveScratch: array of UInt32;
    OutDgrams: array of TByteBuf;
{$IFDEF LINUX}
    TxCounts: array[0..MAX_PORTS - 1] of Integer;
    TxBufs: array[0..MAX_PORTS - 1, 0..TX_BATCH - 1] of array of Byte;
    TxPeers: array[0..MAX_PORTS - 1, 0..TX_BATCH - 1] of TSockAddrIn;
    TxIovs: array[0..MAX_PORTS - 1, 0..TX_BATCH - 1] of TIovec;
    TxMsgs: array[0..MAX_PORTS - 1, 0..TX_BATCH - 1] of TMmsghdr;
    TxCmsgs: array[0..MAX_PORTS - 1, 0..TX_BATCH - 1] of TCmsgUdpSeg;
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
  SessMapMask: Integer = 65535;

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
  { Set once by a worker if the kernel rejects UDP_SEGMENT; never cleared }
  GsoDisabled: Boolean = False;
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
    A compact copy (128 KB, stays in cache) of what the visibility pass checks
    for every visible neighbour, instead of reading the large TPlayer record. }
  LiveId: array[0..MAX_PLAYERS_CAP - 1] of UInt32;

  CellCounts: array[0..GRID_CELLS - 1] of Integer;
  CellStart: array[0..GRID_CELLS - 1] of Integer;
  CellCursor: array[0..GRID_CELLS - 1] of Integer;
  GridX: array[0..MAX_PLAYERS_CAP - 1] of Single;
  GridY: array[0..MAX_PLAYERS_CAP - 1] of Single;
  GridSlot: array[0..MAX_PLAYERS_CAP - 1] of Integer;
  GridId: array[0..MAX_PLAYERS_CAP - 1] of UInt32;
  GridFlags: array[0..MAX_PLAYERS_CAP - 1] of Byte;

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

  CookieSecret: UInt64;
  NextSessionId: UInt32 = 1;
  NextPlayerId: UInt32 = 1;
  Hotspot: THotspotState;
  Tick: UInt32 = 0;
  SpawnRng: TSplitMix64;

function NowMs: UInt64;
var
  Ts: TTimeSpec;
begin
  c_clock_gettime(CLOCK_MONOTONIC, @Ts);
  Result := UInt64(Ts.tv_sec) * 1000 + UInt64(Ts.tv_nsec div 1000000);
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
    SetLength(WorkerScratch[I].LeaveScratch, 1024);
    SetLength(WorkerScratch[I].OutDgrams, 64);
  end;

  Sz := 65536;
  SessMapMask := Sz - 1;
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
var
  Idx: Integer;
begin
  if SessId = 0 then Exit(-1);
  Idx := Integer(SessId) and SessMapMask;
  while SessMapKeys[Idx] <> 0 do
  begin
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

function AllocPlayerSlot: Integer;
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

function AllocReliableBuf(Slot: Integer; Len: Integer): PByte;
var
  Tail, LastTail, OldCap, NewCap, I, Idx, OldLen: Integer;
  NewArr: array of TRelOut;
begin
  if (Len <= 0) or (Len > REL_MAX) then Exit(nil);
  OldCap := Length(Players[Slot].RelOut);
  if (OldCap > 0) and (Players[Slot].RelCount > 0) then
  begin
    LastTail := (Players[Slot].RelHead + Players[Slot].RelCount - 1) mod OldCap;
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
    NewCap := OldCap * 2;
    SetLength(NewArr, NewCap);
    for I := 0 to Players[Slot].RelCount - 1 do
    begin
      Idx := (Players[Slot].RelHead + I) mod OldCap;
      NewArr[I] := Players[Slot].RelOut[Idx];
    end;
    Players[Slot].RelOut := NewArr;
    Players[Slot].RelHead := 0;
    OldCap := NewCap;
  end;
  Tail := (Players[Slot].RelHead + Players[Slot].RelCount) mod OldCap;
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
      Players[Slot].RelHead := (Players[Slot].RelHead + 1) mod Cap;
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
var
  O: Integer;
begin
  O := GridSlot[K];
  Result := Players[O].Active and Players[O].Welcomed and (Players[O].PlayerId = GridId[K]);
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
          PosX[Slot] := Single(500.0 + 9000.0 * SplitMixDraw(SpawnRng));
          PosY[Slot] := Single(500.0 + 9000.0 * SplitMixDraw(SpawnRng));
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
          Players[Slot].Welcomed := True;
          LiveId[Slot] := Players[Slot].PlayerId;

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
        if Layer <> 0 then
        begin
          FLen := BuildRejectFrame(@Tmp[0], OP_LAYER, REJ_LAYER_CELL);
          EnqueueReliable(Slot, @Tmp[0], FLen);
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
    c_pthread_create(IoThreads[I], nil, @IoThreadLoop, @IoThreadIds[I]);
  end;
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
  for SockIdx := 0 to High(Sockets) do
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
  I, J, Limit, Cx, Cy, Cell, Acc, K, TopCount, Pos, BodyLen, P: Integer;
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
      P := Players[I].SockIdx;
      WorkSlots[PortCursor[P]] := I;
      Inc(PortCursor[P]);
    end;
  end;

  { Cut each port's run of players into work units }
  WorkUnitCount := 0;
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
end;

{$IFDEF LINUX}
{ Send one GSO message as individual datagrams (fallback when the kernel
  refuses UDP_SEGMENT). Segments are DGRAM_MAX bytes, the last one shorter. }
procedure SendMsgUnsegmented(SIdx, C: Integer; var W: TWorkerScratch);
var
  Off, Total, Len: Integer;
begin
  Total := Integer(W.TxIovs[SIdx, C].iov_len);
  Off := 0;
  while Off < Total do
  begin
    Len := Total - Off;
    if Len > DGRAM_MAX then Len := DGRAM_MAX;
    c_sendto(Sockets[SIdx], @W.TxBufs[SIdx, C][Off], Len, 0,
      @W.TxPeers[SIdx, C], SizeOf(TSockAddrIn));
    Inc(Off, Len);
  end;
end;

procedure FlushTxBatch(SIdx: Integer; var W: TWorkerScratch);
var
  Done, Total, R, Err, Retries: Integer;
  Pfd: TPollFd;
begin
  Total := W.TxCounts[SIdx];
  Done := 0;
  Retries := 0;
  while Done < Total do
  begin
    R := c_sendmmsg(Sockets[SIdx], @W.TxMsgs[SIdx, Done], LongWord(Total - Done), 0);
    if R > 0 then
    begin
      Inc(Done, R);
      Retries := 0;
      Continue;
    end;
    Err := c_errno_location^;
    if Err = EINTR then
      Continue;
    if Err = EAGAIN then
    begin
      { Send buffer full: wait briefly for room, then give up on the rest }
      if Retries >= 4 then Break;
      Inc(Retries);
      Pfd.fd := Sockets[SIdx];
      Pfd.events := POLLOUT;
      Pfd.revents := 0;
      c_poll(@Pfd, 1, 2);
      Continue;
    end;
    { The kernel refused message Done (sendmmsg fails only on the first one).
      If it was a GSO message, stop using GSO and send it datagram by datagram;
      otherwise skip it. Either way, keep going with the rest of the batch. }
    if W.TxMsgs[SIdx, Done].msg_hdr.msg_controllen <> 0 then
    begin
      GsoDisabled := True;
      SendMsgUnsegmented(SIdx, Done, W);
    end;
    Inc(Done);
    Retries := 0;
  end;
  W.TxCounts[SIdx] := 0;
end;
{$ENDIF}

procedure SendTickForPlayer(Slot: Integer; StateCount: Integer; var W: TWorkerScratch);
var
  NumDgrams, Cap, I, Idx, Pos, NRelHere, Avail, RecsHere, StatePos, MaxRecs: Integer;
  DgramIdx: Integer;
  NeedSend: Boolean;
  P: PByte;
  MsgLen: Word;
{$IFDEF LINUX}
  SIdx, C, SliceStart, SliceN, TotalBytes, DLen: Integer;
{$ENDIF}

  procedure StartDgram;
  var
    Pos0: Integer;
  begin
    if Length(W.OutDgrams) <= NumDgrams then
      SetLength(W.OutDgrams, Length(W.OutDgrams) * 2);
    P := @W.OutDgrams[NumDgrams].Data[0];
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
      W.OutDgrams[NumDgrams - 1].Len := Pos;
      W.OutDgrams[NumDgrams - 1].Data[19] := Byte(NRelHere and $FF);
      W.OutDgrams[NumDgrams - 1].Data[20] := Byte((NRelHere shr 8) and $FF);
    end;
  end;

begin
  NumDgrams := 0;
  StartDgram;

  { 1. Pack reliable messages (new or due for resend) }
  Cap := Length(Players[Slot].RelOut);
  if (Cap > 0) and (Players[Slot].RelCount > 0) then
  begin
    for I := 0 to Players[Slot].RelCount - 1 do
    begin
      Idx := (Players[Slot].RelHead + I) mod Cap;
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

  { 4. Patch seg/nseg and send }
{$IFDEF LINUX}
  SIdx := Players[Slot].SockIdx;
  if SIdx >= MAX_PORTS then
  begin
    for DgramIdx := 0 to NumDgrams - 1 do
    begin
      W.OutDgrams[DgramIdx].Data[17] := Byte(DgramIdx);
      W.OutDgrams[DgramIdx].Data[18] := Byte(NumDgrams);
      c_sendto(Sockets[SIdx], @W.OutDgrams[DgramIdx].Data[0],
        W.OutDgrams[DgramIdx].Len, 0, @Players[Slot].Peer, SizeOf(TSockAddrIn));
    end;
    Exit;
  end;
  for DgramIdx := 0 to NumDgrams - 1 do
  begin
    W.OutDgrams[DgramIdx].Data[17] := Byte(DgramIdx);
    W.OutDgrams[DgramIdx].Data[18] := Byte(NumDgrams);
  end;
  SliceStart := 0;
  while SliceStart < NumDgrams do
  begin
    SliceN := NumDgrams - SliceStart;
    if SliceN > 64 then SliceN := 64;
    if GsoDisabled then SliceN := 1;
    TotalBytes := (SliceN - 1) * DGRAM_MAX + W.OutDgrams[SliceStart + SliceN - 1].Len;
    if W.TxCounts[SIdx] >= TX_BATCH then
      FlushTxBatch(SIdx, W);
    C := W.TxCounts[SIdx];
    if Length(W.TxBufs[SIdx, C]) < TotalBytes then
      SetLength(W.TxBufs[SIdx, C], TotalBytes);
    for DgramIdx := 0 to SliceN - 1 do
    begin
      DLen := W.OutDgrams[SliceStart + DgramIdx].Len;
      Move(W.OutDgrams[SliceStart + DgramIdx].Data[0], W.TxBufs[SIdx, C][DgramIdx * DGRAM_MAX], DLen);
      if (DgramIdx < SliceN - 1) and (DLen < DGRAM_MAX) then
        FillChar(W.TxBufs[SIdx, C][DgramIdx * DGRAM_MAX + DLen], DGRAM_MAX - DLen, 0);
    end;
    W.TxPeers[SIdx, C] := Players[Slot].Peer;
    W.TxIovs[SIdx, C].iov_base := @W.TxBufs[SIdx, C][0];
    W.TxIovs[SIdx, C].iov_len := UInt64(TotalBytes);
    FillChar(W.TxMsgs[SIdx, C], SizeOf(TMmsghdr), 0);
    W.TxMsgs[SIdx, C].msg_hdr.msg_name := @W.TxPeers[SIdx, C];
    W.TxMsgs[SIdx, C].msg_hdr.msg_namelen := SizeOf(TSockAddrIn);
    W.TxMsgs[SIdx, C].msg_hdr.msg_iov := @W.TxIovs[SIdx, C];
    W.TxMsgs[SIdx, C].msg_hdr.msg_iovlen := 1;
    if SliceN > 1 then
    begin
      W.TxCmsgs[SIdx, C].cmsg_len := 18;
      W.TxCmsgs[SIdx, C].cmsg_level := SOL_UDP;
      W.TxCmsgs[SIdx, C].cmsg_type := UDP_SEGMENT;
      W.TxCmsgs[SIdx, C].seg_size := DGRAM_MAX;
      W.TxMsgs[SIdx, C].msg_hdr.msg_control := @W.TxCmsgs[SIdx, C];
      W.TxMsgs[SIdx, C].msg_hdr.msg_controllen := 24;
    end;
    Inc(W.TxCounts[SIdx]);
    Inc(SliceStart, SliceN);
  end;
{$ELSE}
  for DgramIdx := 0 to NumDgrams - 1 do
  begin
    W.OutDgrams[DgramIdx].Data[17] := Byte(DgramIdx);
    W.OutDgrams[DgramIdx].Data[18] := Byte(NumDgrams);
    c_sendto(Sockets[Players[Slot].SockIdx], @W.OutDgrams[DgramIdx].Data[0],
      W.OutDgrams[DgramIdx].Len, 0, @Players[Slot].Peer, SizeOf(TSockAddrIn));
  end;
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

procedure AddVisibleNeighbor(Slot, Other: Integer; Ox, Oy: Single; OId: UInt32; OFlags: Byte;
  DistSq: Single; TickPhase: Cardinal; var W: TWorkerScratch; var StateCount: Integer); inline;
var
  I, NewCap, FLen: Integer;
  RelPtr: PByte;
begin
  if Other = Slot then Exit;
  if W.Mark[Other] = W.CurStamp then
  begin
    W.Mark[Other] := W.CurStamp + 1;
    { Far records (50-155 units) go out every 4th tick, phased by the observed
      player's id so each tick carries a quarter of them instead of all on one }
    if (DistSq <= Single(NEAR_RADIUS_SQ)) or (((TickPhase + (OId and 3)) and 3) = 0) then
    begin
      PutStateRec(W, StateCount, OId, Ox, Oy, OFlags);
      Inc(StateCount);
    end;
  end
  else if DistSq <= Single(AOI_RADIUS_SQ) then
  begin
    W.Mark[Other] := W.CurStamp + 1;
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

    FLen := 8 + Length(Players[Other].Name);
    RelPtr := AllocReliableBuf(Slot, FLen);
    if RelPtr <> nil then
      BuildInfoFrame(RelPtr, OId, Players[Other].Name);

    PutStateRec(W, StateCount, OId, Ox, Oy, OFlags);
    Inc(StateCount);
  end;
end;

procedure FinishVisibilityAndSend(Slot: Integer; StateCount: Integer; var W: TWorkerScratch);
var
  I, Other, LeaveCount, WriteIdx, FLen, LPos, LChunk, LIdx: Integer;
  RelPtr: PByte;
begin
  LeaveCount := 0;
  WriteIdx := 0;
  for I := 0 to Players[Slot].VisCount - 1 do
  begin
    Other := Players[Slot].VisSlots[I];
    { The id check drops an entry whose slot was reused by another player:
      the new occupant marks the slot, not the old id. }
    if (W.Mark[Other] = W.CurStamp + 1) and
       (LiveId[Other] = Players[Slot].VisIds[I]) then
    begin
      Players[Slot].VisSlots[WriteIdx] := Other;
      Players[Slot].VisIds[WriteIdx] := Players[Slot].VisIds[I];
      Inc(WriteIdx);
    end
    else
    begin
      if LeaveCount >= Length(W.LeaveScratch) then
        SetLength(W.LeaveScratch, Length(W.LeaveScratch) * 2);
      W.LeaveScratch[LeaveCount] := Players[Slot].VisIds[I];
      Inc(LeaveCount);
    end;
  end;
  Players[Slot].VisCount := WriteIdx;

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

procedure ProcessVisibilityAndSend4(Slot: Integer; var W: TWorkerScratch);
var
  I, Cx0, Cx1, Cy0, Cy1, Gy, Cell, K, KEnd, Lane, Other, StateCount: Integer;
  Px, Py, Ox, Oy, Dx, Dy, DistSq, Half, Ey, EySq: Single;
  Px4, Py4, Keep4: array[0..3] of Single;
  Vpx, Vpy, VKeepSq, Vdx, Vdy, Vd2: TS4;
  Mask: Cardinal;
  TickPhase: Cardinal;
begin
  { Reset before the counter would wrap: overflow checks are on by default in p3 }
  if W.CurStamp >= $FFFFFFF0 then
  begin
    FillChar(W.Mark[0], Length(W.Mark) * SizeOf(UInt32), 0);
    W.CurStamp := 2;
  end
  else
    Inc(W.CurStamp, 2);

  for I := 0 to Players[Slot].VisCount - 1 do
  begin
    Other := Players[Slot].VisSlots[I];
    if LiveId[Other] = Players[Slot].VisIds[I] then
      W.Mark[Other] := W.CurStamp;
  end;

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
        AddVisibleNeighbor(Slot, GridSlot[K + Lane], GridX[K + Lane], GridY[K + Lane],
          GridId[K + Lane], GridFlags[K + Lane], Vd2[Lane + 1], TickPhase, W, StateCount);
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
        AddVisibleNeighbor(Slot, GridSlot[K], Ox, Oy, GridId[K], GridFlags[K], DistSq, TickPhase, W, StateCount);
      Inc(K);
    end;
  end;

  FinishVisibilityAndSend(Slot, StateCount, W);
end;

[Target('avx2')]
procedure ProcessVisibilityAndSend8(Slot: Integer; var W: TWorkerScratch);
var
  I, Cx0, Cx1, Cy0, Cy1, Gy, Cell, K, KEnd, Lane, Other, StateCount: Integer;
  Px, Py, Ox, Oy, Dx, Dy, DistSq, Half, Ey, EySq: Single;
  Px8, Py8, Keep8: array[0..7] of Single;
  Vpx, Vpy, VKeepSq, Vdx, Vdy, Vd2: TS8;
  Mask: Cardinal;
  TickPhase: Cardinal;
begin
  { Reset before the counter would wrap: overflow checks are on by default in p3 }
  if W.CurStamp >= $FFFFFFF0 then
  begin
    FillChar(W.Mark[0], Length(W.Mark) * SizeOf(UInt32), 0);
    W.CurStamp := 2;
  end
  else
    Inc(W.CurStamp, 2);

  for I := 0 to Players[Slot].VisCount - 1 do
  begin
    Other := Players[Slot].VisSlots[I];
    if LiveId[Other] = Players[Slot].VisIds[I] then
      W.Mark[Other] := W.CurStamp;
  end;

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
        AddVisibleNeighbor(Slot, GridSlot[K + Lane], GridX[K + Lane], GridY[K + Lane],
          GridId[K + Lane], GridFlags[K + Lane], Vd2[Lane + 1], TickPhase, W, StateCount);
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
        AddVisibleNeighbor(Slot, GridSlot[K], Ox, Oy, GridId[K], GridFlags[K], DistSq, TickPhase, W, StateCount);
      Inc(K);
    end;
  end;

  FinishVisibilityAndSend(Slot, StateCount, W);
end;

function WorkerLoop(Arg: Pointer): Pointer; cdecl;
var
  WId: Integer;
  MyGen: UInt32;
  U, K: Integer;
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
    c_pthread_mutex_unlock(@WorkMutex[0]);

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
          ProcessVisibilityAndSend8(WorkSlots[K], WorkerScratch[WId]);
      end
      else
      begin
        for K := WorkUnitStart[U] to WorkUnitEnd[U] do
          ProcessVisibilityAndSend4(WorkSlots[K], WorkerScratch[WId]);
      end;
{$IFDEF LINUX}
      { Send the unit now instead of holding it until the worker runs dry }
      P := WorkUnitPort[U];
      if (P < MAX_PORTS) and (WorkerScratch[WId].TxCounts[P] > 0) then
        FlushTxBatch(P, WorkerScratch[WId]);
{$ENDIF}
    end;

{$IFDEF LINUX}
    { Safety net: normally empty, every unit flushes its own port }
    for I := 0 to High(Sockets) do
    begin
      if (I < MAX_PORTS) and (WorkerScratch[WId].TxCounts[I] > 0) then
        FlushTxBatch(I, WorkerScratch[WId]);
    end;
{$ENDIF}

    c_pthread_mutex_lock(@WorkMutex[0]);
    Inc(WorkersDone);
    if WorkersDone = NumWorkers then
      c_pthread_cond_signal(@WorkDoneCond[0]);
    c_pthread_mutex_unlock(@WorkMutex[0]);
  end;
  Result := nil;
end;

procedure InitWorkerPool;
var
  I: Integer;
begin
  c_pthread_mutex_init(@WorkMutex[0], nil);
  c_pthread_cond_init(@WorkStartCond[0], nil);
  c_pthread_cond_init(@WorkDoneCond[0], nil);
  SetLength(PortCounts, Length(Sockets));
  SetLength(PortCursor, Length(Sockets));
  I := MAX_PLAYERS_CAP div WORK_UNIT_SIZE + Length(Sockets) + 1;
  SetLength(WorkUnitStart, I);
  SetLength(WorkUnitEnd, I);
  SetLength(WorkUnitPort, I);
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

procedure RunServer(const Cfg: TServerConfig);
var
  I, RcvSz, SndSz, GotRcv, GotSnd: Integer;
  OptLen: LongWord;
{$IFDEF LINUX}
  MtuDisc: Integer;
{$ENDIF}
  StartMs, NextTickMs, Now: UInt64;
  Tmp: array[0..63] of Byte;
  FLen: Integer;
begin
  InitServerState(Cfg);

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
    Cfg.BasePort + Cfg.NumPorts - 1, ' (udp) | io threads ', Length(Sockets),
    ' | workers ', NumWorkers, ' | hotspot seed ', Cfg.HotspotSeed,
    ' | rcvbuf ', GotRcv div 1024, ' KB sndbuf ', GotSnd div 1024, ' KB');
  Flush(Output);

  StartMs := NowMs;
  Tick := 0;

  while True do
  begin
    NextTickMs := StartMs + UInt64(Tick + 1) * TICK_MS;
    Now := NowMs;

    { 1. Drain incoming UDP packets }
    DrainSockets(Now);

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

    { 3. Vectorized movement }
    if MaxSlotUsed >= 0 then
    begin
      if UseAvx2 then
        StepMovementVec8(MaxSlotUsed + 1)
      else
        StepMovementVec4(MaxSlotUsed + 1);
    end;

    { 4. Fused idle-drop, pulse-flash, leaderboard & spatial grid build }
    PrepareTickGrid(Now, (Tick > 0) and ((Tick mod 100) = 0));

    { 5. Parallel visibility + send snapshots }
    if MaxSlotUsed >= 0 then
    begin
      c_pthread_mutex_lock(@WorkMutex[0]);
      WorkNextUnit := 0;
      WorkersDone := 0;
      Inc(WorkGen);
      c_pthread_cond_broadcast(@WorkStartCond[0]);
      while WorkersDone < NumWorkers do
        c_pthread_cond_wait(@WorkDoneCond[0], @WorkMutex[0]);
      c_pthread_mutex_unlock(@WorkMutex[0]);
    end;
    LeaderboardPending := False;

    Inc(Tick);
    SleepUntilMs(NextTickMs);
  end;
end;

end.
