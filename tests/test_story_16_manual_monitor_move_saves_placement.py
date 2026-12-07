"""
Story 16 (#73): Manual monitor moves must save the new placement instead of
restoring an older workspace and window state from the destination monitor.
"""

from vmtest import (
    wait_for_settle, wait_for_monitor_count, place_and_settle,
    start_windowbot, kill_windowbot, find_windowbot_window,
    get_monitor_geometry,
)


def test_manual_monitor_move_saves_new_workspace_and_state(wc_client, ext_state):
    """Moving a window manually to another monitor keeps its current workspace
    and state instead of restoring an older saved config for that monitor."""
    wc_client.set_monitor_enabled("Virtual-2", True)
    wait_for_monitor_count(2)

    ext_state.set_sync_mode("RESTORE")
    ext_state.set_override("com.example.WindowBot", "RESTORE")

    pid = start_windowbot("single.conf")
    try:
        win = find_windowbot_window(wc_client)
        assert win is not None
        wait_for_settle(2.0)

        # 1. Establish an old saved config on Virtual-2 (monitor 1): ws 0, maximized.
        wc_client.move_to_monitor(win.id, 1)
        wait_for_settle(0.5)
        wc_client.move_to_workspace(win.id, 0)
        wait_for_settle(0.5)
        wc_client.maximize(win.id, 3)
        wait_for_settle(2.5)

        d_mon1_old = wc_client.get_details(win.id)
        assert wc_client.get_window_connector(d_mon1_old) == "Virtual-2"
        assert d_mon1_old.workspace == 0
        assert d_mon1_old.maximized == 3

        # 2. Move window to Virtual-1 (monitor 0), workspace 1, unmaximized.
        wc_client.unmaximize(win.id)
        wait_for_settle(0.5)
        wc_client.move_to_monitor(win.id, 0)
        wait_for_settle(0.5)
        wc_client.move_to_workspace(win.id, 1)
        wait_for_settle(0.5)
        place_and_settle(wc_client, win.id, 100, 100, 500, 400, settle_time=2.5, monitor=0)

        d_mon0 = wc_client.get_details(win.id)
        assert wc_client.get_window_connector(d_mon0) == "Virtual-1"
        assert d_mon0.workspace == 1
        assert d_mon0.maximized == 0

        # 3. User manually drags/moves window to Virtual-2 on workspace 1 (unmaximized).
        mon1_geom = get_monitor_geometry(1, refresh=True)
        target_x = mon1_geom.x + 120
        target_y = mon1_geom.y + 120
        wc_client.move_to_monitor(win.id, 1)
        wait_for_settle(0.3)
        wc_client.place(win.id, target_x, target_y, 500, 400)
        wait_for_settle(3.0)

        # ASSERT: window stays on Virtual-2, workspace 1, unmaximized (NOT yanked
        # back to old Virtual-2 config ws 0 / maximized).
        after = wc_client.get_details(win.id)
        assert wc_client.get_window_connector(after) == "Virtual-2", (
            f"expected Virtual-2, got {wc_client.get_window_connector(after)}"
        )
        assert after.workspace == 1, (
            f"manual monitor move restored old workspace {after.workspace} instead of staying on 1"
        )
        assert after.maximized == 0, (
            f"manual monitor move restored old maximized={after.maximized} instead of staying unmaximized"
        )

        # 4. Restart windowbot: saved placement should now restore to Virtual-2, ws 1, unmaximized.
        kill_windowbot(pid)
        pid = start_windowbot("single.conf")
        win2 = find_windowbot_window(wc_client)
        assert win2 is not None
        wait_for_settle(3.5)

        restored = wc_client.get_details(win2.id)
        assert wc_client.get_window_connector(restored) == "Virtual-2"
        assert restored.workspace == 1, (
            f"reopened window expected on saved workspace 1, got {restored.workspace}"
        )
        assert restored.maximized == 0, (
            f"reopened window expected unmaximized, got maximized={restored.maximized}"
        )
    finally:
        kill_windowbot(pid)
