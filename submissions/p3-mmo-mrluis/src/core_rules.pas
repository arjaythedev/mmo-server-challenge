unit core_rules;

{$H+}

interface

uses
  sysutils, math;

const
  WORLD_SIZE          = 10000.0;
  TICK_HZ             = 20;
  TICK_MS             = 50;
  MOVE_SPEED          = 5.0;      { 100 units/s at 20 Hz }
  AOI_RADIUS          = 150.0;
  AOI_KEEP            = 155.0;
  AOI_RADIUS_SQ       = AOI_RADIUS * AOI_RADIUS;
  AOI_KEEP_SQ         = AOI_KEEP * AOI_KEEP;
  NEAR_RADIUS         = 50.0;
  NEAR_RADIUS_SQ      = NEAR_RADIUS * NEAR_RADIUS;
  FAR_EVERY           = 4;

  HOTSPOT_EVERY_TICKS = 1200;
  HOTSPOT_RADIUS      = 200.0;
  HOTSPOT_MARGIN      = 500.0;
  HOTSPOT_SPAN        = 9000.0;
  HOTSPOT_JUMP        = 3000.0;

  USE_COOLDOWN_TICKS  = 20;
  NUM_OUTCOMES        = 6;

  OUTCOME_WEIGHTS: array[0..5] of Word = (600, 250, 100, 40, 9, 1);
  OUTCOME_REWARDS: array[0..5] of UInt64 = (1, 5, 25, 100, 1000, 10000);

  const PI_VAL = 3.14159265358979323846;

type
  TSplitMix64 = record
    State: UInt64;
  end;

  THotspotState = record
    Rng: TSplitMix64;
    X: Double;
    Y: Double;
    Period: Cardinal;
  end;

procedure SplitMixInit(var R: TSplitMix64; Seed: UInt64);
function SplitMixNext(var R: TSplitMix64): UInt64;
function SplitMixDraw(var R: TSplitMix64): Double;

procedure HotspotInit(var H: THotspotState; Seed: UInt64);
procedure HotspotAdvance(var H: THotspotState);

const
  TERRAIN_GRID  = 400;   { cells per side }
  TERRAIN_CELL  = 25.0;  { units per cell }
  TERRAIN_CELLS = TERRAIN_GRID * TERRAIN_GRID;
  HOTSPOT_TRIES = 1000;  { draws per period before snapping to the nearest hotspot cell }

var
  { The terrain map (docs/CORE.md, Terrain): per cell (r * 400 + c) a bitmask of
    the layers that may stand there. Without a map every cell is 1. }
  TerrainCells: array of Byte;
  TerrainFree: Byte = $F;     { layers every player has (header `free`) }
  TerrainHot: Byte = $F;      { layers the hotspot may land on (header `hotspot`) }
  TerrainLayer0All: Boolean = True; { every cell allows layer 0 }
  TerrainAllHot: Boolean = True;    { every cell allows a hotspot layer }

{ Load a terrain file; '' keeps the open map. Returns '' or an error message. }
function TerrainLoad(const Path: string): string;
function TerrainCellOf(X, Y: Single): Integer;
function TerrainAllowedAt(X, Y: Single; Layer: Byte): Boolean;
procedure StepTerrain(var X, Y: Single; Dx, Dy: Single; Layer: Byte);

procedure NormalizeDir(Dx, Dy: Single; out Nx, Ny: Single);
procedure StepOpenWorld(var X, Y: Single; Dx, Dy: Single);
function RollUseOutcome(var R: TSplitMix64; out Reward: UInt64): Word;

implementation

procedure SplitMixInit(var R: TSplitMix64; Seed: UInt64);
begin
  R.State := Seed;
end;

function SplitMixNext(var R: TSplitMix64): UInt64;
var
  Z: UInt64;
begin
  {$PUSH}
  {$Q-}{$R-}
  R.State := R.State + UInt64($9E3779B97F4A7C15);
  Z := R.State;
  Z := (Z xor (Z shr 30)) * UInt64($BF58476D1CE4E5B9);
  Z := (Z xor (Z shr 27)) * UInt64($94D049BB133111EB);
  Result := Z xor (Z shr 31);
  {$POP}
end;

function SplitMixDraw(var R: TSplitMix64): Double;
const
  INV_2_53 = 1.1102230246251565e-16; { 2^-53 }
begin
  Result := Double(SplitMixNext(R) shr 11) * INV_2_53;
end;

function ReflectCoord(C: Double): Double;
var
  T: Double;
begin
  T := C - HOTSPOT_MARGIN;
  { Modulo 18000.0, always >= 0 }
  T := T - 18000.0 * Floor(T / 18000.0);
  if T > 9000.0 then
    T := 18000.0 - T;
  Result := HOTSPOT_MARGIN + T;
end;

{ Cell index in f64, for the hotspot (core.rs HotspotPath / map.rs hot_at) }
{ floor(v / 25) clamped to 0..399; on a non-negative value Trunc is floor,
  and a NaN goes to 0 }
function HotCellOf(V: Double): Integer;
  modifies nothing;
  ensures (Result >= 0) and (Result < TERRAIN_GRID);
var
  C: Double;
begin
  C := V / TERRAIN_CELL;
  if not (C >= 0.0) then Exit(0);
  if C >= TERRAIN_GRID - 1 then Exit(TERRAIN_GRID - 1);
  Result := Trunc(C);
end;

function HotAt(X, Y: Double): Boolean;
  requires TerrainAllHot or (Length(TerrainCells) = TERRAIN_CELLS);
begin
  if TerrainAllHot then Exit(True);
  Result := (TerrainCells[HotCellOf(Y) * TERRAIN_GRID + HotCellOf(X)] and TerrainHot) <> 0;
end;

{ After HOTSPOT_TRIES misses: the point itself if its cell allows a hotspot
  layer, else the centre of the nearest such cell (f64 distance; ties to the
  lower cell index). map.rs snap_hotspot. }
procedure SnapHotspot(var X, Y: Double);
  requires Length(TerrainCells) = TERRAIN_CELLS;
var
  R0, C0, Ring, R, C, BestI, I: Integer;
  BestD, D, Cx, Cy: Double;
begin
  C0 := HotCellOf(X);
  R0 := HotCellOf(Y);
  if (TerrainCells[R0 * TERRAIN_GRID + C0] and TerrainHot) <> 0 then Exit;
  BestI := -1;
  BestD := 0.0;
  for Ring := 1 to TERRAIN_GRID - 1 do
  begin
    { every cell of this ring is at least (Ring - 0.5) cells from the point }
    if (BestI >= 0) and ((Ring - 0.5) * TERRAIN_CELL > BestD) then Break;
    for R := R0 - Ring to R0 + Ring do
    begin
      if (R < 0) or (R >= TERRAIN_GRID) then Continue;
      for C := C0 - Ring to C0 + Ring do
      begin
        if (C < 0) or (C >= TERRAIN_GRID) then Continue;
        if (Abs(R - R0) <> Ring) and (Abs(C - C0) <> Ring) then Continue;
        I := R * TERRAIN_GRID + C;
        if (TerrainCells[I] and TerrainHot) = 0 then Continue;
        Cx := (C + 0.5) * TERRAIN_CELL;
        Cy := (R + 0.5) * TERRAIN_CELL;
        D := Sqrt(Sqr(Cx - X) + Sqr(Cy - Y));
        if (BestI < 0) or (D < BestD) or ((D = BestD) and (I < BestI)) then
        begin
          BestD := D;
          BestI := I;
        end;
      end;
    end;
  end;
  if BestI >= 0 then
  begin
    X := ((BestI mod TERRAIN_GRID) + 0.5) * TERRAIN_CELL;
    Y := ((BestI div TERRAIN_GRID) + 0.5) * TERRAIN_CELL;
  end;
end;

function HexDigit(Ch: Char): Integer;
begin
  case Ch of
    '0'..'9': Result := Ord(Ch) - Ord('0');
    'a'..'f': Result := Ord(Ch) - Ord('a') + 10;
    'A'..'F': Result := Ord(Ch) - Ord('A') + 10;
  else
    Result := -1;
  end;
end;

function TerrainLoad(const Path: string): string;
var
  F: Text;
  Line: string;
  R, C, D, I: Integer;
  HotSet: Boolean;
  Hot: Byte;
begin
  Result := '';
  SetLength(TerrainCells, TERRAIN_CELLS);
  for I := 0 to TERRAIN_CELLS - 1 do
    TerrainCells[I] := 1;
  TerrainFree := $F;
  TerrainHot := $F;
  TerrainLayer0All := True;
  TerrainAllHot := True;
  if Path = '' then Exit;
  if not FileExists(Path) then Exit('terrain map ' + Path + ': no such file');
  Assign(F, Path);
  Reset(F);
  HotSet := False;
  Hot := $F;
  R := 0;
  while not Eof(F) do
  begin
    ReadLn(F, Line);
    while (Length(Line) > 0) and (Line[Length(Line)] = #13) do
      SetLength(Line, Length(Line) - 1);
    if (R = 0) and ((Copy(Line, 1, 5) = 'free ') or (Copy(Line, 1, 8) = 'hotspot ')) then
    begin
      D := HexDigit(Line[Length(Line)]);
      if D <= 0 then
      begin
        Close(F);
        Exit('terrain map ' + Path + ': bad header line ' + Line);
      end;
      if Line[1] = 'f' then TerrainFree := Byte(D)
      else
      begin
        Hot := Byte(D);
        HotSet := True;
      end;
      Continue;
    end;
    if Line = '' then Continue;
    if (R >= TERRAIN_GRID) or (Length(Line) <> TERRAIN_GRID) then
    begin
      Close(F);
      Exit('terrain map ' + Path + ': expected 400 lines of 400 hex digits');
    end;
    for C := 0 to TERRAIN_GRID - 1 do
    begin
      D := HexDigit(Line[C + 1]);
      if D < 0 then
      begin
        Close(F);
        Exit('terrain map ' + Path + ': not a hex digit in line ' + IntToStr(R + 1));
      end;
      TerrainCells[R * TERRAIN_GRID + C] := Byte(D);
    end;
    Inc(R);
  end;
  Close(F);
  if R <> TERRAIN_GRID then Exit('terrain map ' + Path + ': expected 400 lines, found ' + IntToStr(R));
  if HotSet then TerrainHot := Hot else TerrainHot := TerrainFree;
  for I := 0 to TERRAIN_CELLS - 1 do
  begin
    if (TerrainCells[I] and 1) = 0 then TerrainLayer0All := False;
    if (TerrainCells[I] and TerrainHot) = 0 then TerrainAllHot := False;
  end;
end;

{ Cell of a position in f32, as the movement code (map.rs cell_of) }
function CellCoord(V: Single): Integer; inline;
  modifies nothing;
  ensures (Result >= 0) and (Result < TERRAIN_GRID);
var
  Q: Single;
begin
  Q := V / Single(TERRAIN_CELL);
  if not (Q >= 0.0) then Exit(0);
  if Q >= TERRAIN_GRID - 1 then Exit(TERRAIN_GRID - 1);
  Result := Trunc(Q);
end;

function TerrainCellOf(X, Y: Single): Integer;
  modifies nothing;
  ensures (Result >= 0) and (Result < TERRAIN_CELLS);
begin
  Result := CellCoord(Y) * TERRAIN_GRID + CellCoord(X);
end;

function TerrainAllowedAt(X, Y: Single; Layer: Byte): Boolean;
  requires Length(TerrainCells) = TERRAIN_CELLS;
begin
  if Layer >= 4 then Exit(False);
  Result := ((TerrainCells[TerrainCellOf(X, Y)] shr Layer) and 1) = 1;
end;

function ClampWorld(V: Single): Single; inline;
begin
  if V < 0.0 then Result := 0.0
  else if V > Single(WORLD_SIZE) then Result := Single(WORLD_SIZE)
  else Result := V;
end;

{ One tick of movement on the terrain map (core.rs step_terrain): the full
  step if its cell allows the layer, else slide along x, then along y, else stay }
procedure StepTerrain(var X, Y: Single; Dx, Dy: Single; Layer: Byte);
var
  Tx, Ty, Sx, Sy: Single;
begin
  Tx := ClampWorld(X + Single(MOVE_SPEED) * Dx);
  Ty := ClampWorld(Y + Single(MOVE_SPEED) * Dy);
  if TerrainAllowedAt(Tx, Ty, Layer) then
  begin
    X := Tx;
    Y := Ty;
    Exit;
  end;
  if Dx <> 0.0 then
  begin
    Sx := ClampWorld(X + Dx * Single(MOVE_SPEED));
    if TerrainAllowedAt(Sx, Y, Layer) then
    begin
      X := Sx;
      Exit;
    end;
  end;
  if Dy <> 0.0 then
  begin
    Sy := ClampWorld(Y + Dy * Single(MOVE_SPEED));
    if TerrainAllowedAt(X, Sy, Layer) then
      Y := Sy;
  end;
end;

{ Period 0: draw (u, v); on a map where some cells don't allow a hotspot
  layer, a miss is drawn again, up to HOTSPOT_TRIES, then snapped. }
procedure HotspotInit(var H: THotspotState; Seed: UInt64);
var
  U, V: Double;
  T: Integer;
begin
  SplitMixInit(H.Rng, Seed);
  for T := 1 to HOTSPOT_TRIES do
  begin
    U := SplitMixDraw(H.Rng);
    V := SplitMixDraw(H.Rng);
    H.X := HOTSPOT_MARGIN + HOTSPOT_SPAN * U;
    H.Y := HOTSPOT_MARGIN + HOTSPOT_SPAN * V;
    if HotAt(H.X, H.Y) then Break;
    if T = HOTSPOT_TRIES then SnapHotspot(H.X, H.Y);
  end;
  H.Period := 0;
end;

procedure HotspotAdvance(var H: THotspotState);
var
  U, Angle, Nx, Ny, X0, Y0: Double;
  T: Integer;
begin
  X0 := H.X;
  Y0 := H.Y;
  for T := 1 to HOTSPOT_TRIES do
  begin
    U := SplitMixDraw(H.Rng);
    Angle := 2.0 * PI_VAL * U;
    Nx := X0 + Cos(Angle) * HOTSPOT_JUMP;
    Ny := Y0 + Sin(Angle) * HOTSPOT_JUMP;
    H.X := ReflectCoord(Nx);
    H.Y := ReflectCoord(Ny);
    if HotAt(H.X, H.Y) then Break;
    if T = HOTSPOT_TRIES then SnapHotspot(H.X, H.Y);
  end;
  Inc(H.Period);
end;

function IsFiniteSingle(V: Single): Boolean; inline;
var
  U: Cardinal;
begin
  U := 0;
  Move(V, U, 4);
  Result := (U and $7F800000) <> $7F800000;
end;

procedure NormalizeDir(Dx, Dy: Single; out Nx, Ny: Single);
var
  LenSq, Len: Single;
begin
  Nx := 0.0;
  Ny := 0.0;
  if (not IsFiniteSingle(Dx)) or (not IsFiniteSingle(Dy)) then
    Exit;
  LenSq := Dx * Dx + Dy * Dy;
  if LenSq <= 1e-12 then
    Exit;
  Len := Sqrt(LenSq);
  if Len <= 1e-6 then
    Exit;
  Nx := Dx / Len;
  Ny := Dy / Len;
end;

procedure StepOpenWorld(var X, Y: Single; Dx, Dy: Single);
var
  LenSq, Len, Nx, Ny, Tx, Ty: Single;
begin
  if (not IsFiniteSingle(Dx)) or (not IsFiniteSingle(Dy)) then
    Exit;
  LenSq := Dx * Dx + Dy * Dy;
  if LenSq <= 1e-12 then
    Exit;
  Len := Sqrt(LenSq);
  if Len <= 1e-6 then
    Exit;
  Nx := Dx / Len;
  Ny := Dy / Len;
  Tx := X + Single(MOVE_SPEED) * Nx;
  Ty := Y + Single(MOVE_SPEED) * Ny;
  if Tx < 0.0 then Tx := 0.0
  else if Tx > Single(WORLD_SIZE) then Tx := Single(WORLD_SIZE);
  if Ty < 0.0 then Ty := 0.0
  else if Ty > Single(WORLD_SIZE) then Ty := Single(WORLD_SIZE);
  X := Tx;
  Y := Ty;
end;

function RollUseOutcome(var R: TSplitMix64; out Reward: UInt64): Word;
  ensures Result < NUM_OUTCOMES;
  ensures Reward = OUTCOME_REWARDS[Result];
var
  Roll, Acc: UInt64;
  I: Integer;
begin
  Roll := SplitMixNext(R) mod 1000;
  Acc := 0;
  for I := 0 to NUM_OUTCOMES - 1 do
  begin
    { Every outcome so far was below the roll, so Acc stays under 1000 }
    invariant Acc <= Roll;
    Acc := Acc + OUTCOME_WEIGHTS[I];
    if Roll < Acc then
    begin
      Reward := OUTCOME_REWARDS[I];
      Exit(Word(I));
    end;
  end;
  Reward := OUTCOME_REWARDS[0];
  Result := 0;
end;

end.
