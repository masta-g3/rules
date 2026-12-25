import subprocess
from pathlib import Path

HELPER = Path(__file__).parents[1] / "skills/_lib/wait_for.sh"


def wait_for(*args):
    return subprocess.run([HELPER, *map(str, args)], text=True, capture_output=True, timeout=20)


def test_returns_when_the_process_exits():
    # The shell exits at once, so the sleep is not left as an unreaped child of this test.
    pid = subprocess.run(["sh", "-c", "sleep 2 >/dev/null 2>&1 & echo $!"], text=True, capture_output=True).stdout.strip()
    assert wait_for(10, "--pid", pid).returncode == 0
    assert subprocess.run(["ps", "-p", pid], capture_output=True).returncode != 0


def test_returns_when_the_command_succeeds(tmp_path):
    log = tmp_path / "run.log"
    subprocess.Popen(["sh", "-c", f"sleep 1; echo exit=0 > '{log}'"])
    assert wait_for(10, "grep", "-q", "^exit=", log).returncode == 0


def test_times_out_and_rejects_bad_usage():
    assert wait_for(1, "false").returncode == 124
    assert wait_for("soon", "true").returncode == 2
    assert wait_for(1, "--pid", "abc").returncode == 2
