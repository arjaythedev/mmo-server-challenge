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

  @impl true
  def run(_args) do
    priv = Path.join(Mix.Project.app_path(), "priv")

    for {name, files} <- @sources do
      src = "c_src/#{name}.c"
      out = Path.join(priv, "#{name}.so")

      if stale?(Enum.map(files, &Path.join("c_src", &1)), out) do
        cc = System.find_executable("cc") || System.find_executable("gcc") || Mix.raise("no C compiler (cc or gcc) found: install gcc and libc6-dev")
        include = Path.join([:code.root_dir(), "erts-#{:erlang.system_info(:version)}", "include"])
        File.mkdir_p!(priv)
        args = ~w(-O2 -fPIC -shared -Wall -Wextra -std=c11 -D_GNU_SOURCE) ++ ["-I", include, "-o", out, src]

        case System.cmd(cc, args, stderr_to_stdout: true) do
          {_, 0} -> :ok
          {log, _} -> Mix.raise("compiling #{src} failed:\n#{log}")
        end
      end
    end

    {:ok, []}
  end

  @impl true
  def clean do
    for name <- Map.keys(@sources), do: File.rm(Path.join([Mix.Project.app_path(), "priv", "#{name}.so"]))
    :ok
  end

  defp stale?(srcs, out) do
    case File.stat(out, time: :posix) do
      {:ok, o} -> Enum.any?(srcs, fn src -> match?({:ok, s} when s.mtime > o.mtime, File.stat(src, time: :posix)) end)
      _ -> true
    end
  end
end
