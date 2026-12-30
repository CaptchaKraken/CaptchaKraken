"""`fetch` offers every GPU the machine has, and an AI agent can read the same choices the menu shows."""

import json
import sys
import types
from pathlib import Path

import pytest

from captchakraken import cli, selfhost

RTX = "0, NVIDIA GeForce RTX 5080, 16303, 9000, 12.0, 00000000:01:00.0\n"
RTX_SEEN = {"name": "NVIDIA GeForce RTX 5080", "pci": "0000:01:00.0", "total_mib": 16303, "free_mib": 9000}
RADEON = {"name": "AMD Radeon RX 7900 XTX", "pci": "0000:70:00.0", "total_mib": 24560, "free_mib": 23000}
BUILT_IN = {"name": "AMD Ryzen 7", "pci": "0000:71:00.0", "total_mib": 32463, "free_mib": 31000, "integrated": True}
MAC = {"name": "Apple M5", "pci": "", "total_mib": 24576, "free_mib": 24000, "integrated": True}


@pytest.fixture
def machine(monkeypatch, tmp_path):
    monkeypatch.setenv("CAPTCHA_KRAKEN_STATE_DIR", str(tmp_path))
    monkeypatch.setattr(selfhost, "fetch_pointer_states", lambda: Path("/b"))

    def be(system, arch, nvidia, seen, stderr=""):
        monkeypatch.setattr(sys, "platform", system)
        monkeypatch.setattr("platform.machine", lambda: arch)

        def run(cmd, **k):
            if cmd[0] == "nvidia-smi":
                return types.SimpleNamespace(returncode=0 if nvidia else 1, stdout=nvidia, stderr="")
            return types.SimpleNamespace(returncode=127 if stderr else 0, stdout=json.dumps({"gpus": seen}) + "\n", stderr=stderr)
        monkeypatch.setattr(selfhost.detect_devices, "__defaults__", (run,))
        return selfhost.detect_devices()
    return be


def test_an_nvidia_card_is_listed_once_and_a_radeon_beside_it(machine):
    gpus = machine("linux", "x86_64", RTX, [BUILT_IN, RTX_SEEN, RADEON])
    assert [(g.index, g.name, g.engine) for g in gpus] == [
        (0, "NVIDIA GeForce RTX 5080", "vllm"), (1, "AMD Radeon RX 7900 XTX", "llamacpp")]


def test_built_in_graphics_are_offered_only_where_there_is_nothing_else(machine):
    assert [g.name for g in machine("linux", "x86_64", "", [BUILT_IN, RADEON])] == [RADEON["name"]]
    assert [g.name for g in machine("linux", "x86_64", "", [BUILT_IN])] == [BUILT_IN["name"]]


def test_a_mac_runs_llamacpp_and_never_asks_nvidia_smi(machine):
    gpus = machine("darwin", "arm64", RTX, [MAC])
    assert [(g.name, g.engine) for g in gpus] == [("Apple M5", "llamacpp")]
    assert "NVIDIA GPU on Linux" in selfhost._unfit(selfhost.MODELS[0], gpus[0], "vllm")


def test_without_vulkan_an_nvidia_card_still_installs_and_a_radeon_says_what_to_install(machine, capsys):
    missing = "error while loading shared libraries: libvulkan.so.1"
    assert [g.index for g in machine("linux", "x86_64", RTX, [], missing)] == [0]
    assert "libvulkan1" in capsys.readouterr().err
    with pytest.raises(RuntimeError, match="libvulkan1"):
        machine("linux", "x86_64", "", [], missing)


def test_an_agent_reads_the_choices_and_the_command_it_is_given_runs(machine, capsys, monkeypatch):
    machine("linux", "x86_64", RTX, [RTX_SEEN, RADEON])
    monkeypatch.setattr(selfhost, "install", lambda *a: pytest.fail("listing installed something"))
    with pytest.raises(SystemExit) as done:
        cli._fetch(["--list", "--json"])
    assert done.value.code == 0
    found = json.loads(capsys.readouterr().out)
    assert [g["name"] for g in found["gpus"]] == ["NVIDIA GeForce RTX 5080", "AMD Radeon RX 7900 XTX"]
    refused = [o for m in found["models"] for o in m["options"] if not o["runs"]]
    assert refused and all(o["why_not"] for o in refused)
    chosen = {}
    monkeypatch.setattr(selfhost, "install", lambda choice, saved: chosen.update(choice=choice) or {})
    monkeypatch.setattr(selfhost, "_summary", lambda values: None)
    with pytest.raises(SystemExit) as done:
        cli._fetch(found["recommended"]["command"].split()[2:])
    assert done.value.code == 0
    assert chosen["choice"].model.repo.endswith(found["recommended"]["model"])


def test_an_unsupported_system_is_named(machine, capsys):
    machine("linux", "x86_64", RTX, [])
    import platform
    sys.platform, platform.machine = "win32", lambda: "AMD64"
    assert selfhost.fetch(yes=True) == 1
    assert "Macs with Apple silicon" in capsys.readouterr().err
