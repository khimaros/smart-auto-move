"""
Story 18 (#72): Always-on-top (above) window state is saved and restored across
window restarts, and can also be enforced via an override rule.
"""

from vmtest import (
    launch_app, close_app, wait_for_settle, poll_until,
)


def test_always_on_top_saved_and_restored(wc_client, ext_state):
    """Marking a window always-on-top persists its above state and restores it on reopen."""
    ext_state.set_sync_mode("RESTORE")

    win, proc = launch_app(wc_client, ["gnome-calculator"], "org.gnome.Calculator")
    try:
        wait_for_settle(2.0)
        wc_client.set_above(win.id, True)
        wait_for_settle(2.0)
        assert wc_client.get_details(win.id).above is True, "precondition: set_above failed"
    finally:
        close_app(wc_client, win.id, proc)

    win2, proc2 = launch_app(wc_client, ["gnome-calculator"], "org.gnome.Calculator")
    try:
        restored = poll_until(
            lambda: d if (d := wc_client.get_details(win2.id)).above else None,
            timeout=8.0,
            poll=0.3,
        )
        assert restored is not None and restored.above is True, (
            "reopened calculator was not restored with always-on-top (above=True)"
        )
    finally:
        close_app(wc_client, win2.id, proc2)
