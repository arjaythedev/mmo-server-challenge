unit wire_proto;

{$H+}

interface

uses
  sysutils;

const
  K_HELLO     = 1;
  K_CHALLENGE = 2;
  K_CONNECT   = 3;
  K_ACCEPT    = 4;
  K_DATA      = 5;
  K_BYE       = 6;

  DGRAM_MAX = 1400;
  REL_MAX   = 1300;
  DATA_HDR  = 21;
  REL_HDR   = 6;
  HELLO_MIN = 32;

  { Client -> Server core opcodes }
  OP_HELLO  = $01;
  OP_MOVE   = $02;
  OP_USE    = $03;
  OP_LAYER  = $04;

  { Server -> Client core opcodes }
  OP_WELCOME  = $81;
  OP_STATE    = $82;
  OP_LEAVE    = $83;
  OP_INFO     = $84;
  OP_RESULT   = $85;
  OP_HOTSPOT  = $86;
  OP_TICK_END = $87;
  OP_REJECT   = $88;

  { Surge Arena extension opcodes (0xA0..0xFF) }
  OP_EXT_CHAT        = $A1;
  OP_EXT_PULSE       = $A2;
  OP_EXT_SCORE       = $A3;
  OP_EXT_LEADERBOARD = $A5;

  { Core reject reasons }
  REJ_USE_COOLDOWN = 15;
  REJ_LAYER_CELL   = 16;
  REJ_LAYER_LOCKED = 17;

  STATE_REC_SIZE = 13;

type
  PByte = ^Byte;
  UInt32 = Cardinal;

  TByteBuf = record
    Data: array[0..DGRAM_MAX - 1] of Byte;
    Len: Integer;
  end;

  TRelMsgBuf = record
    Data: array[0..REL_MAX - 1] of Byte;
    Len: Integer;
  end;

function ReadU8(P: PByte; Off: Integer): Byte; inline;
function ReadU16(P: PByte; Off: Integer): Word; inline;
function ReadU32(P: PByte; Off: Integer): UInt32; inline;
function ReadU64(P: PByte; Off: Integer): UInt64; inline;
function ReadF32(P: PByte; Off: Integer): Single; inline;

procedure WriteU8(P: PByte; var Pos: Integer; V: Byte); inline;
procedure WriteU16(P: PByte; var Pos: Integer; V: Word); inline;
procedure WriteU32(P: PByte; var Pos: Integer; V: UInt32); inline;
procedure WriteU64(P: PByte; var Pos: Integer; V: UInt64); inline;
procedure WriteF32(P: PByte; var Pos: Integer; V: Single); inline;
procedure WriteStr(P: PByte; var Pos: Integer; const S: string);

function SanitizeName(const Raw: string; PlayerId: UInt32): string;
function SanitizeNamePtr(P: PByte; Len: Integer; PlayerId: UInt32): string;

{ Frame builders: return total frame bytes written into Buf (u16 len + opcode + payload) }
function BuildWelcomeFrame(P: PByte; PlayerId, Tick: UInt32; X, Y: Single; const Name: string): Integer;
function BuildInfoFrame(P: PByte; PlayerId: UInt32; const Name: string): Integer;
function BuildHotspotFrame(P: PByte; Tick: UInt32; X, Y, Radius: Single): Integer;
function BuildResultFrame(P: PByte; Seq: UInt32; Outcome: Word; Balance: UInt64): Integer;
function BuildRejectFrame(P: PByte; Op, Reason: Byte): Integer;
function BuildTickEndFrame(P: PByte; Tick, LastMoveSeq: UInt32; X, Y: Single; Flags, Layer: Byte): Integer;

function BuildExtChatFrame(P: PByte; FromId: UInt32; const FromName, Text: string): Integer;
function BuildExtPulseFrame(P: PByte; CasterId: UInt32; X, Y: Single; Hits: Word): Integer;
function BuildExtScoreFrame(P: PByte; SurgeScore: UInt64; Charges: Byte): Integer;

implementation

function ReadU8(P: PByte; Off: Integer): Byte; inline;
begin
  Result := P[Off];
end;

function ReadU16(P: PByte; Off: Integer): Word; inline;
begin
  Result := Word(P[Off]) or (Word(P[Off + 1]) shl 8);
end;

function ReadU32(P: PByte; Off: Integer): UInt32; inline;
begin
  Result := UInt32(P[Off])
    or (UInt32(P[Off + 1]) shl 8)
    or (UInt32(P[Off + 2]) shl 16)
    or (UInt32(P[Off + 3]) shl 24);
end;

function ReadU64(P: PByte; Off: Integer): UInt64; inline;
begin
  Result := UInt64(ReadU32(P, Off)) or (UInt64(ReadU32(P, Off + 4)) shl 32);
end;

function ReadF32(P: PByte; Off: Integer): Single; inline;
var
  U: UInt32;
begin
  Result := 0.0;
  U := ReadU32(P, Off);
  Move(U, Result, 4);
end;

procedure WriteU8(P: PByte; var Pos: Integer; V: Byte); inline;
begin
  P[Pos] := V;
  Inc(Pos);
end;

procedure WriteU16(P: PByte; var Pos: Integer; V: Word); inline;
begin
  P[Pos] := Byte(V and $FF);
  P[Pos + 1] := Byte((V shr 8) and $FF);
  Inc(Pos, 2);
end;

procedure WriteU32(P: PByte; var Pos: Integer; V: UInt32); inline;
begin
  P[Pos] := Byte(V and $FF);
  P[Pos + 1] := Byte((V shr 8) and $FF);
  P[Pos + 2] := Byte((V shr 16) and $FF);
  P[Pos + 3] := Byte((V shr 24) and $FF);
  Inc(Pos, 4);
end;

procedure WriteU64(P: PByte; var Pos: Integer; V: UInt64); inline;
begin
  WriteU32(P, Pos, UInt32(V and $FFFFFFFF));
  WriteU32(P, Pos, UInt32((V shr 32) and $FFFFFFFF));
end;

procedure WriteF32(P: PByte; var Pos: Integer; V: Single); inline;
var
  U: UInt32;
begin
  Move(V, U, 4);
  WriteU32(P, Pos, U);
end;

procedure WriteStr(P: PByte; var Pos: Integer; const S: string);
var
  N, I: Integer;
begin
  N := Length(S);
  if N > 255 then N := 255;
  WriteU8(P, Pos, Byte(N));
  for I := 1 to N do
  begin
    P[Pos] := Byte(Ord(S[I]));
    Inc(Pos);
  end;
end;

function SanitizeNamePtr(P: PByte; Len: Integer; PlayerId: UInt32): string;
var
  I, OutLen: Integer;
  B: Byte;
  Buf: string;
begin
  SetLengthRaw(Buf, Len);
  OutLen := 0;
  for I := 0 to Len - 1 do
  begin
    B := P[I];
    if ((B >= Ord('A')) and (B <= Ord('Z'))) or
       ((B >= Ord('a')) and (B <= Ord('z'))) or
       ((B >= Ord('0')) and (B <= Ord('9'))) or
       (B = Ord(' ')) or (B = Ord('_')) or (B = Ord('-')) or (B = Ord('.')) then
    begin
      Inc(OutLen);
      Buf[OutLen] := Chr(B);
    end;
  end;
  if (OutLen = 0) or (OutLen > 16) then
    Result := 'Player' + IntToStr(PlayerId)
  else
  begin
    SetLength(Buf, OutLen);
    Result := Buf;
  end;
end;

function SanitizeName(const Raw: string; PlayerId: UInt32): string;
var
  I: Integer;
  C: Char;
  Clean: string;
begin
  Clean := '';
  for I := 1 to Length(Raw) do
  begin
    C := Raw[I];
    if ((C >= 'A') and (C <= 'Z')) or
       ((C >= 'a') and (C <= 'z')) or
       ((C >= '0') and (C <= '9')) or
       (C = ' ') or (C = '_') or (C = '-') or (C = '.') then
      Clean := Clean + C;
  end;
  if (Length(Clean) = 0) or (Length(Clean) > 16) then
    Result := 'Player' + IntToStr(PlayerId)
  else
    Result := Clean;
end;

function BuildWelcomeFrame(P: PByte; PlayerId, Tick: UInt32; X, Y: Single; const Name: string): Integer;
var
  Pos, BodyLen: Integer;
begin
  Pos := 2;
  WriteU8(P, Pos, OP_WELCOME);
  WriteU32(P, Pos, PlayerId);
  WriteU32(P, Pos, Tick);
  WriteF32(P, Pos, X);
  WriteF32(P, Pos, Y);
  WriteStr(P, Pos, Name);
  BodyLen := Pos - 2;
  P[0] := Byte(BodyLen and $FF);
  P[1] := Byte((BodyLen shr 8) and $FF);
  Result := Pos;
end;

function BuildInfoFrame(P: PByte; PlayerId: UInt32; const Name: string): Integer;
var
  Pos, BodyLen: Integer;
begin
  Pos := 2;
  WriteU8(P, Pos, OP_INFO);
  WriteU32(P, Pos, PlayerId);
  WriteStr(P, Pos, Name);
  BodyLen := Pos - 2;
  P[0] := Byte(BodyLen and $FF);
  P[1] := Byte((BodyLen shr 8) and $FF);
  Result := Pos;
end;

function BuildHotspotFrame(P: PByte; Tick: UInt32; X, Y, Radius: Single): Integer;
var
  Pos, BodyLen: Integer;
begin
  Pos := 2;
  WriteU8(P, Pos, OP_HOTSPOT);
  WriteU32(P, Pos, Tick);
  WriteF32(P, Pos, X);
  WriteF32(P, Pos, Y);
  WriteF32(P, Pos, Radius);
  BodyLen := Pos - 2;
  P[0] := Byte(BodyLen and $FF);
  P[1] := Byte((BodyLen shr 8) and $FF);
  Result := Pos;
end;

function BuildResultFrame(P: PByte; Seq: UInt32; Outcome: Word; Balance: UInt64): Integer;
var
  Pos, BodyLen: Integer;
begin
  Pos := 2;
  WriteU8(P, Pos, OP_RESULT);
  WriteU32(P, Pos, Seq);
  WriteU16(P, Pos, Outcome);
  WriteU64(P, Pos, Balance);
  BodyLen := Pos - 2;
  P[0] := Byte(BodyLen and $FF);
  P[1] := Byte((BodyLen shr 8) and $FF);
  Result := Pos;
end;

function BuildRejectFrame(P: PByte; Op, Reason: Byte): Integer;
var
  Pos: Integer;
begin
  Pos := 0;
  WriteU16(P, Pos, 3);
  WriteU8(P, Pos, OP_REJECT);
  WriteU8(P, Pos, Op);
  WriteU8(P, Pos, Reason);
  Result := Pos;
end;

function BuildTickEndFrame(P: PByte; Tick, LastMoveSeq: UInt32; X, Y: Single; Flags, Layer: Byte): Integer;
var
  Pos: Integer;
begin
  Pos := 0;
  WriteU16(P, Pos, 19);
  WriteU8(P, Pos, OP_TICK_END);
  WriteU32(P, Pos, Tick);
  WriteU32(P, Pos, LastMoveSeq);
  WriteF32(P, Pos, X);
  WriteF32(P, Pos, Y);
  WriteU8(P, Pos, Flags);
  WriteU8(P, Pos, Layer);
  Result := Pos;
end;

function BuildExtChatFrame(P: PByte; FromId: UInt32; const FromName, Text: string): Integer;
var
  Pos, BodyLen: Integer;
begin
  Pos := 2;
  WriteU8(P, Pos, OP_EXT_CHAT);
  WriteU32(P, Pos, FromId);
  WriteStr(P, Pos, FromName);
  WriteStr(P, Pos, Text);
  BodyLen := Pos - 2;
  P[0] := Byte(BodyLen and $FF);
  P[1] := Byte((BodyLen shr 8) and $FF);
  Result := Pos;
end;

function BuildExtPulseFrame(P: PByte; CasterId: UInt32; X, Y: Single; Hits: Word): Integer;
var
  Pos: Integer;
begin
  Pos := 0;
  WriteU16(P, Pos, 15);
  WriteU8(P, Pos, OP_EXT_PULSE);
  WriteU32(P, Pos, CasterId);
  WriteF32(P, Pos, X);
  WriteF32(P, Pos, Y);
  WriteU16(P, Pos, Hits);
  Result := Pos;
end;

function BuildExtScoreFrame(P: PByte; SurgeScore: UInt64; Charges: Byte): Integer;
var
  Pos: Integer;
begin
  Pos := 0;
  WriteU16(P, Pos, 10);
  WriteU8(P, Pos, OP_EXT_SCORE);
  WriteU64(P, Pos, SurgeScore);
  WriteU8(P, Pos, Charges);
  Result := Pos;
end;

end.
