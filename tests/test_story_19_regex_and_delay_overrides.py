"""
Story 19 (#66 & #23): Regex title overrides and per-app startup/settle delay.
"""

import json

from vmtest import (
    PositionAssertion, launch_app, place_and_settle, close_app,
    wait_for_settle, poll_until, _dconf_write,
)


def test_regex_override_restores_matching_window_under_ignore_mode(
    wc_client, ext_state
):
    """Under default IGNORE mode, a regex override matching '^Calc.*' restores
    gnome-calculator to its saved position."""
    ext_state.set_sync_mode("IGNORE")
    overrides = {
        "org.gnome.Calculator": [
            {"title": "^Calc.*", "match_type": "regex", "action": "RESTORE"}
        ]
    }
    _dconf_write("overrides", f"'{json.dumps(overrides)}'")
    wait_for_settle(0.5)

    win, proc = launch_app(wc_client, ["gnome-calculator"], "org.gnome.Calculator")
    try:
        saved = place_and_settle(wc_client, win.id, 140, 140, 620, 460, settle_time=2.5)
    finally:
        close_app(wc_client, win.id, proc)

    win2, proc2 = launch_app(wc_client, ["gnome-calculator"], "org.gnome.Calculator")
    try:
        restored = poll_until(
            lambda: (
                d
                if abs((d := wc_client.get_details(win2.id)).x - saved.x) <= 5
                and abs(d.y - saved.y) <= 5
                else None
            ),
            timeout=8.0,
            poll=0.3,
        )
        assert restored is not None, (
            "regex override '^Calc.*' did not restore calculator under IGNORE mode"
        )
        PositionAssertion.assert_position(
            restored, saved.x, saved.y, saved.width, saved.height
        )
    finally:
        close_app(wc_client, win2.id, proc2)
