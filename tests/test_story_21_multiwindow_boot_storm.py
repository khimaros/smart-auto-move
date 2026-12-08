"""
Story 21: Multi-window boot storm & disconnected-monitor match regressions.

Exercises three real-world reboot failures end-to-end using windowbot:
1. 15-character generic title ("Generic Browser", matching "Mozilla Firefox")
   held in PENDING when an exact-matching sibling arrives during launch burst.
2. >15-character intermediate loading title held in PENDING by the batch
   confidence gate when an exact-matching sibling arrives during launch burst.
3. Reopening a window whose only saved config belongs to a disconnected
   monitor transitions cleanly to TRACKING without duplicating the slot.
"""

from vmtest import (
    PositionAssertion, TilePosition, PRIMARY_CONNECTOR,
    wait_for_settle, wait_for_details, tile_window, terminate_process,
    get_primary_monitor_index, start_windowbot, kill_windowbot,
    find_windowbot_window, wait_for_monitor_count,
)


def _save_layout(wc_client, targets):
    """Move and tile each (title, workspace, tile_pos) on the primary monitor."""
    primary = get_primary_monitor_index()
    saved = {}
    for title, ws, tile_pos in targets:
        win = wc_client.wait_for_window(title=title, timeout=10.0)
        assert win is not None, f"window '{title}' did not appear"
        wc_client.move_to_monitor(win.id, primary)
        wait_for_settle(0.3)
        wc_client.move_to_workspace(win.id, ws)
        wait_for_settle(0.3)
        tile_window(wc_client, win.id, tile_pos, monitor=primary)
        wait_for_settle(1.0)
        d = wc_client.get_details(win.id)
        PositionAssertion.assert_tiled(d, tile_pos, monitor=primary)
        assert d.workspace == ws, f"setup workspace mismatch for '{title}': {d.workspace} != {ws}"
        saved[title] = d
    wait_for_settle(2.0)
    return saved


class TestStory21:
    """Story 21: Multi-window boot storm and disconnected-monitor matching."""

    def test_boot_storm_15char_generic_titles(self, wc_client, ext_state, windowbot_process):
        ext_state.set_sync_mode("IGNORE")
        ext_state.set_override("com.example.WindowBot", "RESTORE")

        targets = [
            ("Project Alpha Repo -- Generic Browser", 1, TilePosition.LEFT),
            ("Project Beta Notes -- Generic Browser", 2, TilePosition.RIGHT),
            ("Discord Channel Chat -- Generic Browser", 3, TilePosition.LEFT),
        ]

        # Phase 1: establish saved layout across 3 workspaces
        proc_setup = windowbot_process("boot_storm_setup.conf", timeout=30)
        wait_for_settle(3.0)
        saved = _save_layout(wc_client, targets)
        terminate_process(proc_setup)

        # Phase 2: launch boot storm (two 15-char generic siblings + early exact sibling)
        proc_boot = windowbot_process("boot_storm_15char.conf", timeout=30)
        try:
            for title, expected in saved.items():
                win = wc_client.wait_for_window(title=title, timeout=10.0)
                assert win is not None, f"window '{title}' did not appear during boot storm"
                d = wait_for_details(wc_client, win.id, expected, timeout=10.0)
                PositionAssertion.assert_details(d, expected)

            wb_slots = [
                sw for sw in ext_state.get_saved_windows()
                if sw.get("props", {}).get("wm_class") == "com.example.WindowBot"
            ]
            assert len(wb_slots) == 3, (
                f"expected 3 saved slots (no duplicates), got {len(wb_slots)}: "
                f"{[s.get('props', {}).get('title') for s in wb_slots]}"
            )
        finally:
            terminate_process(proc_boot)

    def test_batch_confidence_gate_with_loading_title(self, wc_client, ext_state, windowbot_process):
        ext_state.set_sync_mode("IGNORE")
        ext_state.set_override("com.example.WindowBot", "RESTORE")

        targets = [
            ("Alpha Dashboard Metrics - App", 1, TilePosition.LEFT),
            ("Bravo Analytics Panel - App", 2, TilePosition.RIGHT),
            ("Charlie Report Viewer - App", 3, TilePosition.LEFT),
        ]

        proc_setup = windowbot_process("boot_storm_loading_setup.conf", timeout=30)
        wait_for_settle(3.0)
        saved = _save_layout(wc_client, targets)
        terminate_process(proc_setup)

        proc_boot = windowbot_process("boot_storm_loading.conf", timeout=30)
        try:
            for title in ("Alpha Dashboard Metrics - App", "Bravo Analytics Panel - App"):
                expected = saved[title]
                win = wc_client.wait_for_window(title=title, timeout=10.0)
                assert win is not None, f"window '{title}' did not appear"
                d = wait_for_details(wc_client, win.id, expected, timeout=10.0)
                PositionAssertion.assert_details(d, expected)

            wb_slots = [
                sw for sw in ext_state.get_saved_windows()
                if sw.get("props", {}).get("wm_class") == "com.example.WindowBot"
            ]
            assert len(wb_slots) == 3, (
                f"expected 3 saved slots (no duplicates), got {len(wb_slots)}: "
                f"{[s.get('props', {}).get('title') for s in wb_slots]}"
            )
        finally:
            terminate_process(proc_boot)

    def test_disconnected_monitor_match_no_duplicate(self, wc_client, ext_state):
        ext_state.set_sync_mode("IGNORE")

        # 1. Save a window ONLY on Virtual-2 (clamshell / single-monitor session on Virtual-2)
        wc_client.set_monitors(["Virtual-2"], primary="Virtual-2")
        wait_for_monitor_count(1)
        wait_for_settle(1.0)

        pid1 = start_windowbot("single.conf")
        try:
            win1 = find_windowbot_window(wc_client, timeout=10.0)
            assert win1 is not None, "windowbot did not appear on Virtual-2"
            wait_for_settle(2.5)
        finally:
            kill_windowbot(pid1)

        # Ensure saved slot only has Virtual-2 before disconnecting it
        slots_before = [
            sw for sw in ext_state.get_saved_windows()
            if sw.get("props", {}).get("wm_class") == "com.example.WindowBot"
        ]
        assert len(slots_before) == 1, f"expected 1 saved slot, got {len(slots_before)}"
        connectors_before = [c.get("connector") for c in slots_before[0]["props"]["configs"]]
        assert connectors_before == ["Virtual-2"], (
            f"expected saved config only on Virtual-2, got {connectors_before}"
        )

        # 2. Disconnect Virtual-2, leaving only Virtual-1
        wc_client.set_monitors([PRIMARY_CONNECTOR], primary=PRIMARY_CONNECTOR)
        wait_for_monitor_count(1)
        wait_for_settle(1.0)

        # 3. Reopen windowbot on Virtual-1 and wait past the 10s max-wait timeout
        pid2 = start_windowbot("single.conf")
        try:
            win2 = find_windowbot_window(wc_client, timeout=10.0)
            assert win2 is not None, "windowbot did not appear on Virtual-1"
            wait_for_settle(12.0)

            slots_after = [
                sw for sw in ext_state.get_saved_windows()
                if sw.get("props", {}).get("wm_class") == "com.example.WindowBot"
            ]
            assert len(slots_after) == 1, (
                f"disconnected-monitor match duplicated slot: got {len(slots_after)}"
            )
            assert slots_after[0].get("occupied") == win2.id, (
                f"expected slot occupied by {win2.id}, got {slots_after[0].get('occupied')}"
            )
            connectors_after = {c.get("connector") for c in slots_after[0]["props"]["configs"]}
            assert {"Virtual-2", PRIMARY_CONNECTOR}.issubset(connectors_after), (
                f"expected both connectors saved, got {connectors_after}"
            )
        finally:
            kill_windowbot(pid2)
