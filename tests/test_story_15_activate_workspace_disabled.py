"""
Story 15 (#69): Windows must not be followed when activate-workspace is disabled.

When activate-workspace is false and a reopened window is restored to another
workspace (including a Place operation for saved geometry), the active workspace
must remain where the user is, while the restored window still lands on its
saved workspace and position.
"""

import subprocess
import time

from vmtest import (
    PositionAssertion, launch_app, place_and_settle, close_app,
    wait_for_settle, poll_until,
)

PROBE_TITLE = "SAM Active Workspace Probe"
PROBE_SCRIPT = """
import gi
gi.require_version('Gtk', '4.0')
from gi.repository import Gtk

class App(Gtk.Application):
    def do_activate(self):
        win = Gtk.ApplicationWindow(application=self, title="SAM Active Workspace Probe")
        win.set_default_size(300, 200)
        win.present()

App(application_id="com.example.WsProbe").run()
"""


def get_active_workspace_via_probe(wc_client):
    """Open an ignored GTK4 probe window to observe the currently active workspace."""
    proc = subprocess.Popen(
        ["python3", "-c", PROBE_SCRIPT],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        win = wc_client.wait_for_window(title=PROBE_TITLE, timeout=10.0)
        assert win is not None, "workspace probe window did not appear"
        return wc_client.get_details(win.id).workspace
    finally:
        try:
            for w in wc_client.list_windows():
                d = wc_client.get_details(w["id"])
                if d.title == PROBE_TITLE:
                    wc_client.close(w["id"], force=True)
        except Exception:
            pass
        proc.terminate()
        try:
            proc.wait(timeout=3.0)
        except subprocess.TimeoutExpired:
            proc.kill()
        time.sleep(0.5)


class TestStory15ActivateWorkspaceDisabled:
    """Story 15: activate-workspace=false must not switch the active workspace."""

    def test_restore_does_not_follow_when_activate_workspace_disabled(
        self, wc_client, ext_state
    ):
        ext_state.set_sync_mode("RESTORE")
        ext_state.set_override("com.example.WsProbe", "IGNORE")
        ext_state.set_bool_setting("activate-workspace", False)

        # 1. Open calculator, move it to workspace 2 with specific geometry, let settle.
        win, proc = launch_app(wc_client, ["gnome-calculator"], "org.gnome.Calculator")
        try:
            wc_client.move_to_workspace(win.id, 2)
            wait_for_settle(1.0)
            saved = place_and_settle(wc_client, win.id, 120, 120, 600, 450, settle_time=2.5)
            assert saved.workspace == 2, f"precondition: expected ws 2, got {saved.workspace}"
        finally:
            close_app(wc_client, win.id, proc)

        # 2. Switch user's active workspace back to workspace 0 using a temporary window.
        anchor, anchor_proc = launch_app(
            wc_client, ["python3", "-c", PROBE_SCRIPT], "com.example.WsProbe"
        )
        try:
            wc_client.move_to_workspace(anchor.id, 0)
            wait_for_settle(1.0)
        finally:
            close_app(wc_client, anchor.id, anchor_proc)

        assert get_active_workspace_via_probe(wc_client) == 0, (
            "precondition: active workspace should be 0 before relaunch"
        )

        # 3. Reopen calculator while user is on workspace 0.
        win2, proc2 = launch_app(wc_client, ["gnome-calculator"], "org.gnome.Calculator")
        try:
            restored = poll_until(
                lambda: (
                    d if (d := wc_client.get_details(win2.id)).workspace == 2 else None
                ),
                timeout=8.0,
                poll=0.3,
            )
            assert restored is not None, "calculator did not restore to workspace 2"
            wait_for_settle(2.0)

            final = wc_client.get_details(win2.id)
            PositionAssertion.assert_workspace(final, 2)
            PositionAssertion.assert_position(
                final, saved.x, saved.y, saved.width, saved.height
            )

            # Active workspace must still be 0 (not switched to workspace 2).
            active_ws = get_active_workspace_via_probe(wc_client)
            assert active_ws == 0, (
                f"active workspace switched to {active_ws} even though "
                "activate-workspace is disabled"
            )
        finally:
            close_app(wc_client, win2.id, proc2)
