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

procedure HotspotInit(var H: THotspotState; Seed: UInt64);
var
  U, V: Double;
begin
  SplitMixInit(H.Rng, Seed);
  U := SplitMixDraw(H.Rng);
  V := SplitMixDraw(H.Rng);
  H.X := HOTSPOT_MARGIN + HOTSPOT_SPAN * U;
  H.Y := HOTSPOT_MARGIN + HOTSPOT_SPAN * V;
  H.Period := 0;
end;

procedure HotspotAdvance(var H: THotspotState);
var
  U, Angle, Nx, Ny: Double;
begin
  U := SplitMixDraw(H.Rng);
  Angle := 2.0 * PI_VAL * U;
  Nx := H.X + Cos(Angle) * HOTSPOT_JUMP;
  Ny := H.Y + Sin(Angle) * HOTSPOT_JUMP;
  H.X := ReflectCoord(Nx);
  H.Y := ReflectCoord(Ny);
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
var
  Roll, Acc: UInt64;
  I: Integer;
begin
  Roll := SplitMixNext(R) mod 1000;
  Acc := 0;
  for I := 0 to NUM_OUTCOMES - 1 do
  begin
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
