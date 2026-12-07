"""
Story 17 (#22): Improve behavior with dynamic workspaces.

With dynamic workspaces enabled, GNOME Shell starts with only 2 workspaces
(ws 0 and an empty trailing ws 1). When a window has a saved slot on a higher
workspace index (e.g. ws 2 or ws 3) that does not yet exist, moveToWorkspace
previously returned early with 'Workspace N not found', leaving the window
stranded on workspace 0.
"""

import json

from vmtest import (
    launch_app, close_app, wait_for_settle, poll_until, set_workspace_mode,
    _dconf_write,
)


def test_dynamic_workspaces_restore_creates_missing_workspace(wc_client, ext_state):
    """When dynamic workspaces are enabled and only workspaces 0..1 exist,
    reopening a window saved on workspace 2 creates the workspace and moves the
    window off workspace 0 without drift-bouncing back."""
    set_workspace_mode(dynamic=True)
    ext_state.set_sync_mode("RESTORE")
    ext_state.set_override("org.gnome.Calculator", "RESTORE")

    # Keep workspace 0 occupied so GNOME Shell keeps workspace 0 alive and
    # only maintains 2 workspaces (ws 0 + empty trailing ws 1).
    anchor, anchor_proc = launch_app(wc_client, ["nautilus"], "org.gnome.Nautilus")
    try:
        wc_client.move_to_workspace(anchor.id, 0)
        wait_for_settle(1.5)

        # Seed a saved slot for Calculator on workspace 2 (index 2 does NOT exist yet).
        saved_state = [
            {
                "occupied": None,
                "props": {
                    "wm_class": "org.gnome.Calculator",
                    "title": "Calculator",
                    "configs": [
                        {
                            "connector": "Virtual-1",
                            "workspace": 2,
                            "minimized": False,
                            "maximized": 0,
                            "relative_rect": {
                                "x": 100,
                                "y": 100,
                                "width": 500,
                                "height": 500,
                            },
                        }
                    ],
                    "connectorPreference": ["Virtual-1"],
                },
                "seen": 9999999999999,
            }
        ]
        ext_state.disable_extension()
        _dconf_write("saved-windows", f"'{json.dumps(saved_state)}'")
        ext_state.enable_extension()
        ext_state.enable_debug_logging(True)

        calc, calc_proc = launch_app(
            wc_client, ["gnome-calculator"], "org.gnome.Calculator"
        )
        try:
            moved = poll_until(
                lambda: (
                    d if (d := wc_client.get_details(calc.id)).workspace >= 1 else None
                ),
                timeout=8.0,
                poll=0.3,
            )
            assert moved is not None, (
                "calculator stayed stranded on workspace 0 under dynamic workspaces "
                "because target workspace 2 did not exist yet"
            )
            wait_for_settle(2.0)
            final = wc_client.get_details(calc.id)
            assert final.workspace >= 1, (
                f"calculator bounced back to workspace {final.workspace}"
            )
        finally:
            close_app(wc_client, calc.id, calc_proc)
    finally:
        close_app(wc_client, anchor.id, anchor_proc)
