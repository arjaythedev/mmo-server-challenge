defmodule NetherFarm.MixProject do
  use Mix.Project

  def project do
    [
      app: :nether_farm,
      version: "0.1.0",
      elixir: "~> 1.20",
      start_permanent: Mix.env() == :prod,
      deps: [],
      compilers: [:view_nif | Mix.compilers()],
      # unit tests must not bind the game's UDP ports
      aliases: [test: "test --no-start"],
      releases: [
        nether_farm: [include_executables_for: [:unix], strip_beams: false]
      ]
    ]
  end

  def application do
    [extra_applications: [:logger, :crypto], mod: {NetherFarm.Application, []}]
  end
end

defmodule Mix.Tasks.Compile.ViewNif do
  @moduledoc false
  # Builds the NIFs in c_src/ (view_nif.c, send_nif.c) into the app's priv/ (which `mix release`
  # ships) with the system C compiler. No Hex deps, no Makefile. Each one is rebuilt only when its
  # C file is newer than the .so.
  use Mix.Task.Compiler

  # each shared object and the files it is built from
  @sources %{"view_nif" => ["view_nif.c", "sess_core.c", "p1_core.c", "rx_core.c", "batch_core.h"], "send_nif" => ["send_nif.c", "batch_core.h"]}

  @plain_opt ~w(-O2)
  @base ~w(-fPIC -shared -Wall -Wextra -std=c11 -D_GNU_SOURCE)

  # NF_COPT: the optimisation flags (default -O3 with a profile, -O2 without: measured); NF_PGO=gen|use (build.sh's profile-guided steps, the profile in NF_PGO_DIR)
  # adds the instrumentation or the profile to them
  defp opt_flags, do: (System.get_env("NF_COPT") || if(System.get_env("NF_PGO") in ["gen", "use"], do: "-O3", else: "-O2")) |> String.split()

  defp pgo_flags do
    dir = System.get_env("NF_PGO_DIR") || ""

    case System.get_env("NF_PGO") do
      "gen" -> ["-fprofile-generate=#{dir}", "-fprofile-update=prefer-atomic"]
      "use" -> ["-fprofile-use=#{dir}", "-fprofile-correction", "-Wno-missing-profile", "-Wno-coverage-mismatch"]
      _ -> []
    end
  end

  defp flags_id, do: Enum.join(opt_flags() ++ pgo_flags(), " ")

  defp flags_changed?(priv), do: System.get_env("NF_PGO") != nil and File.read(Path.join(priv, ".nif_flags")) != {:ok, flags_id()}

  @impl true
  def run(_args) do
    priv = Path.join(Mix.Project.app_path(), "priv")

    for {name, files} <- @sources do
      src = "c_src/#{name}.c"
      out = Path.join(priv, "#{name}.so")

      if stale?(Enum.map(files, &Path.join("c_src", &1)), out, flags_changed?(priv)) do
        cc = System.find_executable("cc") || System.find_executable("gcc") || Mix.raise("no C compiler (cc or gcc) found: install gcc and libc6-dev")
        include = Path.join([:code.root_dir(), "erts-#{:erlang.system_info(:version)}", "include"])
        File.mkdir_p!(priv)
        tail = ["-I", include, "-o", out, src]

        # the tuned flags first; a compiler that refuses any of them gets today's flags, so the build never fails on them
        case System.cmd(cc, @base ++ opt_flags() ++ pgo_flags() ++ tail, stderr_to_stdout: true) do
          {_, 0} ->
            :ok

          {log, code} ->
            if opt_flags() == @plain_opt and pgo_flags() == [] do
              Mix.raise("compiling #{src} failed (#{code}):\n#{log}")
            else
              IO.puts("view_nif compiler: the tuned flags were refused for #{src}, building it with -O2")

              case System.cmd(cc, @base ++ @plain_opt ++ tail, stderr_to_stdout: true) do
                {_, 0} -> :ok
                {log2, _} -> Mix.raise("compiling #{src} failed:\n#{log2}")
              end
            end
        end
      end
    end

    # the flags this build used, so build.sh's switch of NF_PGO rebuilds (and nothing else does)
    if System.get_env("NF_PGO"), do: File.write(Path.join(priv, ".nif_flags"), flags_id())

    {:ok, []}
  end

  @impl true
  def clean do
    for name <- Map.keys(@sources), do: File.rm(Path.join([Mix.Project.app_path(), "priv", "#{name}.so"]))
    :ok
  end

  defp stale?(_srcs, _out, true), do: true

  defp stale?(srcs, out, false) do
    case File.stat(out, time: :posix) do
      {:ok, o} -> Enum.any?(srcs, fn src -> match?({:ok, s} when s.mtime > o.mtime, File.stat(src, time: :posix)) end)
      _ -> true
    end
  end
end
