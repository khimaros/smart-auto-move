# DESIGN

architecture notes for smart-auto-move. the core idea: resolve a window's
identity exactly once, while it is PENDING, and never move a window that
has already settled.

## components

- `extension.js` -- settings glue, D-Bus service, migration; owns a WindowManager and optional top bar indicator
- `lib/indicator.js` -- optional PanelMenu.Button top bar indicator (Preferences, Freeze Saves, cleanup)
- `lib/window-manager.js` -- composes the monitor, session, and executor for gnome-shell
- `lib/gnome-shell.js` -- ShellWindowMonitor (mutter signals to normalized events),
  ShellWindowExecutor (operations to mutter calls, including dynamic workspace creation), monitor/connector helpers
- `lib/state-session.js` -- StateSession (lifecycle + pluggable persistence),
  OperationHandler (executes operations, defers around workspace moves, respects activate-workspace)
- `lib/state-matcher.js` -- WindowStateMatcher: the state machine, identity
  matching (with regex overrides, per-app delays, and Hungarian batch assignment), and operation generation; pure logic, host-testable via gjs
- `lib/hungarian.js` -- pure Kuhn-Munkres minimum-cost bipartite assignment for multi-window matching
- `lib/window-state.js` -- property lists and window tracking policy helpers
- `prefs/dialogs.js` -- GTK4/Adw chooser, manual rule editor, title score tester, and saved window details dialogs

## window state machine

each window id has a WindowStateInfo in one of four states:

```
                            +------- drift detected -------+
                            v                              |
window event --> PENDING --decide--> RESTORING --ops--> SETTLING --ok--> TRACKING
                    |                                                       ^
                    +---------- added as new (no operations) ---------------+
```

### PENDING

the window exists but its identity is unresolved. no operations are ever
generated in this state. decision rules (`shouldDecideOnWindow`, evaluated
by `processPendingWindows` on a 200ms timer):

- exact match (non-empty title and wm_class equal to an unoccupied slot):
  decide immediately. this is the fast path for apps with stable generic
  titles like Calculator.
- specific title (length > MIN_SPECIFIC_TITLE_LENGTH): decide after
  SETTLE_IDLE_TIMEOUT of event silence, or after SETTLE_MAX_WAIT with a
  shorter idle requirement.
- generic title while unoccupied same-class slots exist: wait for the title
  to become specific or for GENERIC_TITLE_EXTENDED_WAIT to expire. deciding
  early on a weak identity is what previously forced corrective moves after
  windows had already settled.
- generic title with no candidate slots: decide after idle; there is
  nothing to mismatch against.
- multiple similar pending windows of one wm_class are ambiguous and defer
  until timeout, unless exactly matched.

decision outcome: best score >= the policy threshold occupies that slot and
generates restore operations (-> RESTORING); otherwise the window is added
as a new slot (-> TRACKING).

### RESTORING

operations are executing. events update the observed details only; saved
configs are never written here so intermediate states from our own
operations (e.g. the unmaximize before a move) cannot corrupt stored state.
OperationHandler reports completion via `onOperationsComplete` (-> SETTLING).

### SETTLING

a quiet period (DRIFT_DETECTION_WINDOW) after operations. any event resets
the timer. on timeout the final state is compared against targetConfig:
mismatch transitions back to RESTORING for correction (bounded by
MAX_DRIFT_RETRIES), match transitions to TRACKING.

### TRACKING

user changes update the occupied slot's per-connector config.

invariant: a window that occupies a slot is never re-matched or moved
because its title changed. title changes only update the slot's stored
identity. operations originate from exactly two sources in this state:

- monitors-changed relocation (`_handleMonitorsChanged`), which re-applies
  the best available config when displays appear or disappear
- a user-initiated monitor move (`_handleUserMonitorChange`), which records
  the connector preference and saves the new manual placement instead of
  overwriting it with an older saved config for that connector

corollary: a window is only ever demoted from TRACKING to PENDING if it is a
genuinely new window id; an already-tracked window that has lost its slot
occupancy out-of-band (see persistence) is re-bound to its slot by its PRIOR
identity (`_rebindKnownWindow`) and stays settled. it is never re-identified by
its current, possibly mid-navigation, title -- that would let several visually
identical windows (e.g. maximized firefox windows distinguished only by title)
be matched onto each other's slots and moved across workspaces.

## identity matching

- slots (`knownWindows`): `{ occupied: winid|null, props: { wm_class, title,
  configs[], connectorPreference[] }, seen }`. a slot is the remembered
  identity and layout of one logical window across sessions.
- scoring: wm_class must match exactly; titles are compared by normalized
  character histogram distance, penalized when the pending title is much
  shorter than the known title and boosted for specific-to-specific matches.
- confidence: the best score must beat the second best by MIN_SCORE_SPREAD
  unless the decision timed out or the match is exact.
- configs are stored per connector name (stable across monitor hotplug,
  unlike indices) with a monitor-relative rect; connectorPreference is a
  LIFO list of the user's explicit monitor choices.

## operation generation and execution

- `generateRestoreOperations` orders operations as: monitor, workspace,
  maximize, place, minimized/fullscreen. `expandOperations` inserts
  unmaximize preconditions where mutter requires them.
- OperationHandler executes operations immediately except those queued
  behind a MoveToWorkspace, which wait for the workspace change event (or
  WORKSPACE_SETTLE_TIMEOUT) plus OPERATION_SETTLE_DELAY_MS, because
  move_resize_frame is unreliable on non-visible workspaces.

## persistence

every state change serializes `knownWindows` through the onStateChange
callback; the extension writes it to the `saved-windows` gsettings key and
records the exact string written. `_handleSettingChanged` ignores a
`saved-windows` change whose value equals that last write -- the asynchronous
dconf echo of our own save -- so the extension never reloads its own state
(block_signal_handler is unreliable for dconf and isn't used). freeze-saves
flips the session read-only.

a `saved-windows` change from any other writer (the prefs dialog, an external
client) still fires the handler, which calls `restoreFromState` on the live
tracker. that rebuild carries the occupancy of currently-live windows across
the reload, keyed by identity, so a runtime reapply cannot strand a settled
window and trigger a spurious re-match. (at enable time the tracker is fresh
and empty, so occupancy is established by the constructor's actor query
instead.)
