"""
Story 20 (#50, #7, #8, #11, #12, #19, #37): Top bar indicator toggle and
preferences window launch cleanly without errors.
"""

import subprocess
import time

from vmtest import wait_for_settle, poll_until


def _journal_errors_since(since_ts: str) -> list:
    out = subprocess.run(
        ["journalctl", "--user", "-b", "--no-pager", "--since", since_ts],
        capture_output=True, text=True, timeout=10,
    ).stdout
    bad = []
    for line in out.splitlines():
        low = line.lower()
        if "smart-auto-move" in low and ("error" in low or "exception" in low or "typeerror" in low):
            bad.append(line)
    return bad


def test_top_bar_indicator_and_prefs_dialog(wc_client, ext_state):
    """Enabling show-indicator creates the top bar indicator cleanly, and opening
    the preferences window displays without crashing or throwing GJS errors."""
    since = time.strftime("%Y-%m-%d %H:%M:%S")
    time.sleep(1.1)

    # 1. Enable top bar indicator via GSettings (must exist in compiled schema)
    ext_state.set_bool_setting("show-indicator", True)
    wait_for_settle(1.0)
    assert ext_state.get_bool_setting("show-indicator") is True

    # 2. Launch preferences dialog and confirm its window opens cleanly
    proc = subprocess.Popen(
        ["gnome-extensions", "prefs", "smart-auto-move@khimaros.com"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        prefs_win = poll_until(
            lambda: next(
                (
                    wc_client.get_details(w["id"])
                    for w in wc_client.list_windows()
                    if "Smart Auto Move" in wc_client.get_details(w["id"]).title
                ),
                None,
            ),
            timeout=10.0,
            poll=0.3,
        )
        assert prefs_win is not None, "preferences window did not open"
        wait_for_settle(1.0)
        wc_client.close(prefs_win.id, force=True)
        wait_for_settle(0.5)
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=3.0)
        except subprocess.TimeoutExpired:
            proc.kill()

    # 3. Disable top bar indicator cleanly
    ext_state.set_bool_setting("show-indicator", False)
    wait_for_settle(0.5)

    errors = _journal_errors_since(since)
    assert not errors, f"extension logged errors during indicator/prefs test:\n" + "\n".join(errors)
