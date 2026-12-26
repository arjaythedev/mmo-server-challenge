program p3_mmo;

{$H+}

uses
  sysutils, core_rules, wire_proto, udp_server;

type
  TRLimit = record
    rlim_cur: UInt64;
    rlim_max: UInt64;
  end;
  PRLimit = ^TRLimit;

const
  RLIMIT_NOFILE = {$IFDEF DARWIN}8{$ELSE}7{$ENDIF};

function c_getrlimit(resource: LongInt; rlp: PRLimit): LongInt; cdecl; external 'c' name 'getrlimit';
function c_setrlimit(resource: LongInt; const rlp: PRLimit): LongInt; cdecl; external 'c' name 'setrlimit';

procedure RaiseFdLimit;
var
  R: TRLimit;
  Want: UInt64;
begin
  if c_getrlimit(RLIMIT_NOFILE, @R) = 0 then
  begin
    {$IFDEF DARWIN}
    Want := 24576;
    if R.rlim_max < Want then Want := R.rlim_max;
    {$ELSE}
    Want := R.rlim_max;
    {$ENDIF}
    if R.rlim_cur < Want then
    begin
      R.rlim_cur := Want;
      c_setrlimit(RLIMIT_NOFILE, @R);
    end;
    c_getrlimit(RLIMIT_NOFILE, @R);
    WriteLn('fd limit: ', R.rlim_cur);
  end;
end;

function GetArg(const Name: string; const DefaultVal: string): string;
var
  I: Integer;
begin
  for I := 1 to ParamCount - 1 do
  begin
    if ParamStr(I) = Name then
      Exit(ParamStr(I + 1));
  end;
  Result := DefaultVal;
end;

var
  Cfg: TServerConfig;
  SeedStr: string;
begin
  RaiseFdLimit;
  Cfg.BindAddr := GetArg('--bind', '0.0.0.0');
  Cfg.BasePort := Word(StrToIntDef(GetArg('--port', '7000'), 7000));
  Cfg.NumPorts := Word(StrToIntDef(GetArg('--ports', '16'), 16));
  Cfg.TerrainPath := GetArg('--terrain', '');
  SeedStr := GetEnvironmentVariable('HOTSPOT_SEED');
  if SeedStr = '' then SeedStr := '1';
  Cfg.HotspotSeed := StrToQWordDef(SeedStr, 1);
  RunServer(Cfg);
end.
