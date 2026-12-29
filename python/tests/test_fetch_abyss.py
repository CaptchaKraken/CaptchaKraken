"""`captchakraken fetch abyss` installs Abyss V3 from its gated package on NVIDIA cards and Macs; and anyone the Hub will refuse a licensed model learns why before torch and vLLM download."""

import json
import os
import platform
import stat
import sys
import tarfile
import types
from pathlib import Path

import pytest
import requests

from captchakraken import cli, prompts, selfhost, updater

ABYSS_Q4 = "CaptchaKraken/AbyssV2-q4"
ABYSS = "CaptchaKraken/AbyssV2"
GPU = selfhost.Gpu(0, "RTX 5090", 32607, 30000, 12.0)


@pytest.fixture
def hub_home(tmp_path, monkeypatch):
    monkeypatch.setenv("HF_HOME", str(tmp_path / "hf"))
    for name in ("HF_TOKEN", "HUGGING_FACE_HUB_TOKEN", "HF_TOKEN_PATH"):
        monkeypatch.delenv(name, raising=False)
    return tmp_path / "hf"


def _hub(user="licensee", readable=True, status=None):
    """A fake huggingface.co: whoami answers for one token, the gated file answers by `readable`."""
    calls = []

    def request(method, url, headers=None, **kw):
        calls.append((method, url, (headers or {}).get("Authorization")))
        if status is not None:
            return types.SimpleNamespace(status_code=status, json=lambda: {})
        if url.endswith("/api/whoami-v2"):
            ok = headers.get("Authorization") == "Bearer hf_good"
            return types.SimpleNamespace(status_code=200 if ok else 401, json=lambda: {"name": user})
        return types.SimpleNamespace(status_code=200 if readable else 403, json=lambda: {})

    request.calls = calls
    return request


def test_abyss_v2_still_installs_by_name_and_is_not_offered():
    known = {m.repo: m for m in selfhost.MODELS}
    for repo in (ABYSS_Q4, ABYSS):
        assert known[repo].licensed and not known[repo].listed
        assert selfhost._from_flags([GPU], {}, repo.split("/")[-1], None, None).model.repo == repo
        assert selfhost._from_flags([GPU], {"model": repo}, None, None, None).model.repo == repo
        assert prompts.resolve(repo).pointer
    assert not [m for m in selfhost.MODELS if m.licensed and m.repo == prompts.latest_model()]


MAC = selfhost.Gpu(0, "Apple M5 Ultra", 228_000, 228_000, 0.0)
OLD = selfhost.Gpu(0, "GTX 1070", 8192, 8000, 6.1, "0000:01:00.0")
V3 = next(m for m in selfhost.MODELS if m.repo == selfhost.ABYSS_V3)


@pytest.mark.parametrize("name", ["abyss", "Abyss-V3", "CaptchaKraken/Abyss-V3"])
@pytest.mark.parametrize("gpu", [GPU, MAC, OLD], ids=lambda g: g.name)
def test_abyss_is_v3_on_llamacpp_on_nvidia_and_macs(name, gpu, monkeypatch):
    monkeypatch.setattr(sys, "platform", "darwin" if gpu is MAC else "linux")
    monkeypatch.setattr(selfhost, "_ram_gb", lambda: 62.0)
    choice = selfhost._from_flags([gpu], {}, name, None, None)
    assert (choice.model, choice.runs_on) == (V3, selfhost.LLAMACPP)
    with pytest.raises(RuntimeError, match="Docker package|NVIDIA GPU|compute capability"):
        selfhost._from_flags([gpu], {}, name, None, None, selfhost.VLLM)


def test_v3_is_kept_off_amd_until_it_passes_there_and_other_models_are_not(monkeypatch):
    monkeypatch.setattr(selfhost, "_ram_gb", lambda: 62.0)
    monkeypatch.setattr(sys, "platform", "linux")
    amd = selfhost.Gpu(1, "RX 7900 XTX", 24560, 24000, 0.0, "0000:70:00.0")
    with pytest.raises(RuntimeError, match="not cleared for AMD"):
        selfhost._from_flags([amd], {}, "abyss", None, None)
    for model in selfhost.listed_models():
        if model is not V3:
            assert selfhost._from_flags([amd], {}, model.repo, None, None).runs_on == selfhost.LLAMACPP


def test_the_list_says_v3_is_hosted_and_needs_a_licence_here(monkeypatch, capsys):
    monkeypatch.setattr(selfhost, "_ram_gb", lambda: 62.0)
    found = selfhost.choices([GPU], {})
    v3 = next(m for m in found["models"] if m["model"] == "Abyss-V3")
    assert v3["needs_licence"] and v3["download_gb"] is None
    selfhost._print_choices(found)
    line = next(l for l in capsys.readouterr().out.splitlines() if l.startswith("Abyss-V3"))
    assert line == ("Abyss-V3: our most accurate model, on the hosted API for every account; "
                    "running it here needs an Abyss Licence")


def test_a_hub_that_does_not_answer_is_said_plainly(tmp_path, monkeypatch):
    (tmp_path / "package.json").write_text(json.dumps(
        {"base": {"repo": "a/b", "revision": "abc", "files": ["one.gguf"]}, "requires": []}))

    def down(*a, **k):
        raise requests.ConnectionError("no route")
    monkeypatch.setattr(selfhost, "_HUB_REQUEST", down)
    monkeypatch.setattr(selfhost.subprocess, "run", lambda *a, **k: None)
    with pytest.raises(RuntimeError, match="Hugging Face did not answer"):
        selfhost._package_base(Path("python"), tmp_path, GPU)


def test_a_machine_too_small_for_v3_is_told_what_is_missing(monkeypatch):
    monkeypatch.setattr(selfhost, "_ram_gb", lambda: 15.6)
    assert "needs 32 GB of RAM, this machine has 16 GB" in selfhost._unfit(V3, GPU)
    monkeypatch.setattr(selfhost, "_ram_gb", lambda: 31.2)
    assert not selfhost._unfit(V3, GPU, selfhost.LLAMACPP), "a machine sold with 32 GB reports a little less"
    monkeypatch.setattr(sys, "platform", "darwin")
    assert "Mac" in selfhost._unfit(V3, MAC._replace(total_mib=24_000))


@pytest.mark.parametrize("allowed", [True, False])
def test_v3_is_installed_only_once_the_hub_allows_the_account(hub_home, monkeypatch, capsys, allowed):
    hub, installed = _hub(readable=allowed), []
    monkeypatch.setenv("HF_TOKEN", "hf_good")
    monkeypatch.setattr(selfhost, "_HUB_REQUEST", hub)
    monkeypatch.setattr(selfhost, "_ram_gb", lambda: 62.0)
    monkeypatch.setattr(selfhost, "detect_devices", lambda: [GPU])
    monkeypatch.setitem(selfhost.POINTER_STATES, (sys.platform, platform.machine()), ("pointer_states", ""))
    monkeypatch.setattr(selfhost, "install", lambda choice, saved: installed.append(choice.model) or {})
    monkeypatch.setattr(selfhost, "_summary", lambda values: None)
    assert selfhost.fetch(yes=True, model="abyss") == (0 if allowed else 1)
    assert installed == ([V3] if allowed else [])
    assert hub.calls[-1][1].endswith(f"/{V3.repo}/resolve/main/{V3.package}")
    assert allowed or updater.PLANS_URL in capsys.readouterr().err


@pytest.mark.parametrize("total_mib, in_ram", [(16_303, True), (48_000, False)])
def test_v3_installs_its_package_and_the_weights_it_names(tmp_path, monkeypatch, total_mib, in_ram):
    snapshot, base, ran = tmp_path / "snapshot", tmp_path / "base", []
    snapshot.mkdir()
    (tmp_path / "package.json").write_text(json.dumps(
        {"base": {"repo": "a/b", "revision": "abc", "files": ["q4/one.gguf", "q4/two.gguf"]}, "requires": ["some==1"]}))
    with tarfile.open(snapshot / V3.package, "w") as tar:
        tar.add(tmp_path / "package.json", "package.json")

    def download(python, repo, subfolder="", patterns=()):
        ran.append((repo, subfolder, list(patterns)))
        return str(snapshot if repo == V3.repo else base)
    monkeypatch.setenv("CAPTCHA_KRAKEN_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.setattr(selfhost, "download", download)
    monkeypatch.setattr(selfhost.subprocess, "run", lambda cmd, **k: ran.append(cmd[-1]))
    sizes = [{"path": "q4/one.gguf", "size": 2e9}, {"path": "q4/two.gguf", "size": 1e9}, {"path": "other", "size": 9e9}]
    monkeypatch.setattr(selfhost, "_HUB_REQUEST", lambda *a, **k: types.SimpleNamespace(
        raise_for_status=lambda: None, json=lambda: sizes))
    room = []
    monkeypatch.setattr(selfhost, "_disk_check", room.append)
    for name in ("check_reachable", "install_client"):
        monkeypatch.setattr(selfhost, name, lambda *a: None)
    monkeypatch.setattr(selfhost, "fetch_pointer_states", lambda: Path("/bin/pointer_states"))
    monkeypatch.setattr(selfhost, "make_venv", lambda where: Path("/env/bin/python"))
    monkeypatch.setattr(selfhost.server_manager, "stop", lambda: None)
    monkeypatch.setattr(selfhost.server_manager, "start", lambda **k: {"status": "running"})
    monkeypatch.setitem(sys.modules, "captchakraken.demo", types.SimpleNamespace(prepare=lambda: None))
    monkeypatch.setattr("captchakraken.demo", sys.modules["captchakraken.demo"], raising=False)
    gpu = GPU._replace(total_mib=total_mib, pci="0000:01:00.0")
    selfhost.install(selfhost.Choice(V3, gpu, selfhost.ALWAYS_ON, selfhost.LLAMACPP), {})
    assert room == [selfhost.RUNTIME_GB[selfhost.LLAMACPP], 3.0]
    assert ran == [(V3.repo, "", [V3.package]), "some==1", ("a/b@abc", "", ["q4/one.gguf", "q4/two.gguf"])]
    command = selfhost.server_manager.build_serve_command()
    assert command[command.index("--base") + 1] == str(base / "q4/one.gguf")
    assert command[command.index("--model") + 1] == str(tmp_path / "state/packages/abyss-v3-llamacpp")
    assert ("--part-in-ram" in command) is in_ram
    selfhost.config.selfhost.cache_clear()


def test_the_cli_takes_the_model_as_a_word(monkeypatch):
    seen = {}
    monkeypatch.setattr(selfhost, "fetch", lambda **kw: seen.update(kw) or 0)
    monkeypatch.setattr(sys, "argv", ["captchakraken", "fetch", "abyss"])
    with pytest.raises(SystemExit) as exc:
        cli.main()
    assert exc.value.code == 0
    assert seen["model"] == "abyss" and seen["yes"] is True


def test_no_token_without_a_terminal_says_how_to_sign_in(hub_home):
    with pytest.raises(RuntimeError) as exc:
        selfhost.ensure_access(ABYSS_Q4, interactive=False, http=_hub())
    message = str(exc.value)
    assert "HF_TOKEN" in message and "hf auth login" in message
    assert updater.PLANS_URL in message


def test_a_pasted_token_is_checked_then_saved_for_the_download(hub_home):
    hub = _hub()
    user = selfhost.ensure_access(ABYSS_Q4, interactive=True, http=hub, read_secret=lambda prompt: " hf_good\n")
    assert user == "licensee"
    saved = hub_home / "token"
    assert saved.read_text() == "hf_good"
    assert stat.S_IMODE(os.stat(saved).st_mode) == 0o600
    assert any(url.endswith(f"/{ABYSS_Q4}/resolve/main/config.json") for _, url, _ in hub.calls)


def test_a_saved_login_is_used_without_asking(hub_home):
    hub_home.mkdir(parents=True)
    (hub_home / "token").write_text("hf_good\n")

    def never(prompt):
        raise AssertionError("asked for a token it already had")

    assert selfhost.ensure_access(ABYSS_Q4, interactive=True, http=_hub(), read_secret=never) == "licensee"


def test_an_account_without_access_is_named_and_sent_to_the_plans_page(hub_home, monkeypatch):
    monkeypatch.setenv("HF_TOKEN", "hf_good")
    with pytest.raises(RuntimeError) as exc:
        selfhost.ensure_access(ABYSS_Q4, interactive=False, http=_hub(user="someone", readable=False))
    message = str(exc.value)
    assert "someone" in message
    assert updater.PLANS_URL in message
    assert not (hub_home / "token").exists()


def test_a_rejected_token_is_not_saved(hub_home):
    with pytest.raises(RuntimeError) as exc:
        selfhost.ensure_access(ABYSS_Q4, interactive=True, http=_hub(), read_secret=lambda prompt: "hf_typo")
    assert "did not accept" in str(exc.value)
    assert not (hub_home / "token").exists()


def test_a_hub_outage_is_not_blamed_on_the_licence(hub_home, monkeypatch):
    monkeypatch.setenv("HF_TOKEN", "hf_good")
    with pytest.raises(RuntimeError) as exc:
        selfhost.ensure_access(ABYSS_Q4, interactive=False, http=_hub(status=503))
    assert "503" in str(exc.value)
    assert updater.PLANS_URL not in str(exc.value)


def test_an_unreachable_hub_is_a_plain_error(hub_home, monkeypatch):
    monkeypatch.setenv("HF_TOKEN", "hf_good")

    def offline(*a, **k):
        raise requests.ConnectionError("no route")

    with pytest.raises(RuntimeError) as exc:
        selfhost.ensure_access(ABYSS_Q4, interactive=False, http=offline)
    assert "reach Hugging Face" in str(exc.value)


def test_a_refused_licence_installs_nothing(hub_home, monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux"), monkeypatch.setattr("platform.machine", lambda: "x86_64")
    monkeypatch.setattr(selfhost, "detect_devices", lambda: [GPU])
    monkeypatch.setattr(selfhost.config, "selfhost", lambda: {})
    monkeypatch.setattr(selfhost, "_HUB_REQUEST", _hub(readable=False))
    monkeypatch.setenv("HF_TOKEN", "hf_good")
    monkeypatch.setattr(selfhost, "install", lambda *a: pytest.fail("installed without access"))
    assert selfhost.fetch(yes=True, model="AbyssV2-q4") == 1


def test_a_free_model_never_asks_the_hub(hub_home, monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux"), monkeypatch.setattr("platform.machine", lambda: "x86_64")
    monkeypatch.setattr(selfhost, "detect_devices", lambda: [GPU])
    monkeypatch.setattr(selfhost.config, "selfhost", lambda: {})
    monkeypatch.setattr(selfhost, "_HUB_REQUEST", lambda *a, **k: pytest.fail("asked the Hub"))
    monkeypatch.setattr(selfhost, "install", lambda choice, saved: {"model": choice.model.repo})
    monkeypatch.setattr(selfhost, "_summary", lambda values: None)
    assert selfhost.fetch(yes=True, model="MidnightV2-4B-q4") == 0


YIDUN = "CaptchaKraken/CaptchaKraken-Custom-Yidun-Commision"


def test_the_yidun_model_is_fetched_by_name_and_never_offered_in_the_menu():
    assert selfhost._from_flags([GPU], {}, "custom-yidun", None, None).model.repo == YIDUN
    assert prompts.resolve(YIDUN).pointer and prompts.is_licensed(YIDUN)
    assert YIDUN not in {m.repo for m in selfhost.listed_models()}
    with pytest.raises(RuntimeError) as exc:
        selfhost._from_flags([GPU], {}, "nonsense", None, None)
    assert "Yidun" not in str(exc.value)


def test_the_yidun_model_sends_a_refused_account_to_the_team_not_the_plans_page(hub_home, monkeypatch):
    monkeypatch.setenv("HF_TOKEN", "hf_good")
    model = next(m for m in selfhost.MODELS if m.repo == YIDUN)
    with pytest.raises(RuntimeError) as exc:
        selfhost.ensure_access(YIDUN, interactive=False, http=_hub(user="someone", readable=False), access=model.access)
    message = str(exc.value)
    assert "someone" in message and "access token the CaptchaKraken team sent" in message
    assert updater.PLANS_URL not in message


def test_a_refused_yidun_account_installs_nothing(hub_home, monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux"), monkeypatch.setattr("platform.machine", lambda: "x86_64")
    monkeypatch.setattr(selfhost, "detect_devices", lambda: [GPU])
    monkeypatch.setattr(selfhost.config, "selfhost", lambda: {})
    monkeypatch.setattr(selfhost, "_HUB_REQUEST", _hub(readable=False))
    monkeypatch.setenv("HF_TOKEN", "hf_good")
    monkeypatch.setattr(selfhost, "install", lambda *a: pytest.fail("installed without access"))
    assert selfhost.fetch(yes=True, model="custom-yidun") == 1


def test_the_yidun_repo_is_probed_and_downloaded_from_its_q4_folder_only(hub_home, monkeypatch, tmp_path):
    """The repo also holds bf16/ and lora/: a fetch that took the whole repo would pull 13 GB, and a probe of the root config would read as no access."""
    monkeypatch.setenv("HF_TOKEN", "hf_good")
    model = next(m for m in selfhost.MODELS if m.repo == YIDUN)
    assert model.subfolder == "q4"
    hub = _hub()
    selfhost.ensure_access(YIDUN, interactive=False, http=hub, access=model.access, subfolder=model.subfolder)
    assert any(url.endswith(f"/{YIDUN}/resolve/main/q4/config.json") for _, url, _ in hub.calls)

    fake = tmp_path / "huggingface_hub"
    fake.mkdir()
    (fake / "__init__.py").write_text(
        "def snapshot_download(repo, revision=None, allow_patterns=None):\n"
        "    assert '@' not in repo\n"
        "    return '/snap/' + repo + ('/at/' + revision if revision else '')\n")
    monkeypatch.setenv("PYTHONPATH", str(tmp_path))
    assert selfhost.download(Path(sys.executable), YIDUN, "q4") == f"/snap/{YIDUN}/q4"
    assert selfhost.download(Path(sys.executable), "CaptchaKraken/AbyssV2-q4") == "/snap/CaptchaKraken/AbyssV2-q4"
    assert selfhost.download(Path(sys.executable), "a/b@abc", patterns=["x"]) == "/snap/a/b/at/abc"
