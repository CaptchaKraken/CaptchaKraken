"""Always on, on a Mac: launchd runs what systemd runs on Linux, and a server that cannot load is not restarted for ever."""

import plistlib
import sys
import types

import pytest

from captchakraken import config, selfhost, server_manager


@pytest.fixture
def mac(tmp_path, monkeypatch):
    monkeypatch.setenv("CAPTCHA_KRAKEN_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.delenv("VLLM_BASE_URL", raising=False)
    monkeypatch.setattr(sys, "platform", "darwin")
    for name in ("STATE_DIR", "PID_FILE", "LOG_FILE", "STOPPED_FILE"):
        file = {"STATE_DIR": "", "PID_FILE": "pid", "LOG_FILE": "log", "STOPPED_FILE": "stopped"}[name]
        monkeypatch.setattr(server_manager, name, tmp_path / "state" / file)
    gpu = selfhost.Gpu(0, "Apple M5", 24576, 24000, 0.0)
    selfhost.write_settings(selfhost.settings(selfhost.Choice(selfhost.MODELS[0], gpu, selfhost.ALWAYS_ON), "/w", {"port": 8123}))
    config.selfhost.cache_clear()
    state = types.SimpleNamespace(calls=[], runs=0, runs_when_loaded=1, looks_until_gone=0, looks=0)

    def run(cmd, **k):
        state.calls.append(cmd)
        if cmd[:2] == ["launchctl", "bootstrap"]:
            state.runs = state.runs_when_loaded
        if cmd[:2] == ["launchctl", "bootout"]:
            state.looks = state.looks_until_gone
            state.runs = 0 if not state.looks else state.runs
        if cmd[:2] == ["launchctl", "print"] and state.looks:
            state.looks -= 1
            state.runs = state.runs if state.looks else 0
        return types.SimpleNamespace(returncode=0, stdout=f"runs = {state.runs}\n" if state.runs else "", stderr="")
    monkeypatch.setattr(server_manager.subprocess, "run", run)
    monkeypatch.setattr(server_manager.time, "sleep", lambda s: None)
    return state


def test_start_loads_an_agent_that_starts_at_login_and_after_a_crash(mac, monkeypatch):
    healthy = iter([False, True])
    monkeypatch.setattr(server_manager, "is_healthy", lambda *a, **k: next(healthy))
    assert server_manager.start()["status"] == "running"
    agent = plistlib.loads(server_manager._agent_path().read_bytes())
    assert agent["ProgramArguments"][1:] == ["-m", "captchakraken.cli", "server", "run"]
    assert agent["RunAtLoad"] and agent["KeepAlive"] == {"SuccessfulExit": False}
    assert not any(c[0] == "systemctl" for c in mac.calls)


def test_a_server_that_dies_while_loading_is_taken_out_again(mac, monkeypatch):
    mac.runs_when_loaded = 2
    monkeypatch.setattr(server_manager, "is_healthy", lambda *a, **k: False)
    monkeypatch.setattr(server_manager, "_agent_off", lambda off=server_manager._agent_off: mac.calls.append("off") or off())
    assert server_manager.start()["status"] in ("crashed", "timeout")
    assert mac.calls.count("off") == 2, "once before loading, once after the crash"
    assert not server_manager._agent_path().exists()


def test_stop_takes_it_out_so_a_login_does_not_start_it(mac, monkeypatch):
    healthy = iter([False, True])
    monkeypatch.setattr(server_manager, "is_healthy", lambda *a, **k: next(healthy))
    server_manager.start()
    assert server_manager.stop()["status"] == "stopped"
    assert not server_manager._agent_path().exists() and mac.runs == 0


@pytest.mark.parametrize("looks, stops", [(5, True), (10_000, False)])
def test_stop_waits_until_launchd_has_let_go(mac, monkeypatch, looks, stops):
    healthy = iter([False, True])
    monkeypatch.setattr(server_manager, "is_healthy", lambda *a, **k: next(healthy))
    server_manager.start()
    mac.looks_until_gone = looks
    if stops:
        assert server_manager.stop()["status"] == "stopped" and mac.runs == 0
    else:
        with pytest.raises(RuntimeError, match="did not stop"):
            server_manager.stop()


def test_a_stop_after_one_that_timed_out_still_stops_it(mac, monkeypatch):
    healthy = iter([False, True])
    monkeypatch.setattr(server_manager, "is_healthy", lambda *a, **k: next(healthy))
    server_manager.start()
    mac.looks_until_gone = 10_000
    with pytest.raises(RuntimeError, match="did not stop"):
        server_manager.stop()
    mac.looks_until_gone = 0
    assert server_manager.stop()["status"] == "stopped" and mac.runs == 0
