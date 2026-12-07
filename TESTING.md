# TESTING

## unit tests

the matcher state machine and override parsing are host-testable without a VM:

```
$ make test
```

## VM test infrastructure (Incus, multi-GNOME)

end-to-end tests run inside declarative Incus VMs (Fedora 43/44/45 for GNOME
49/50/51) with headless 3-monitor support (`Virtual-1`, `Virtual-2`,
`Virtual-3`) via `virtio-gpu` `max_outputs=3` and `virtual-monitors.service`.

provision one or all GNOME versions:

```
$ scripts/vm-test.sh --gnome 50 provision
$ scripts/vm-test.sh provision all
$ scripts/vm-test.sh list
```

watch tests run live via SPICE/VGA console (attaches only to an already-running
VM; auto-detects whichever `sam-gnome-*` VM is running if `--gnome` is omitted):

```
$ scripts/vm-test.sh attach
$ scripts/vm-test.sh --gnome 50 attach
```

## preflight

before committing to a full suite, run the fast environment check:

```
$ scripts/vm-test.sh --gnome 50 preflight
```

it verifies the window-control instrument responds, the test monitors are
settable to the single-monitor baseline at a real advertised mode, and the
extension comes up. the same check runs automatically as a session-scoped
fixture (`verify_environment`), so a broken environment aborts the run in
seconds with an unmistakable `ENVIRONMENT NOT READY` message instead of
surfacing minutes later as a cluster of failures that look like regressions.

## reliability

the harness separates environment/harness breakage from product regressions
so an environment glitch never stalls development:

- monitor/display and extension-readiness operations raise `HarnessError`;
  pytest labels these `HARNESS/ENVIRONMENT PROBLEM`, distinct from an assertion
  (a real regression). `scripts/vm-test.sh preflight` diagnoses them.
- `enable_extension` retries once on a transient enable miss before raising
  `HarnessError`.
- `set_monitors` selects a real advertised mode per connector (refresh rates
  differ between the virtual outputs) rather than assuming one global mode.
- `clean_state` resets dconf, closes leftover test windows, restores static
  workspace defaults, and restores the single-monitor baseline before each test
  so no test can leak state into the next.
- `verify_extension_installed` verifies file hashes and checks that
  `metadata.json`'s `shell-version` includes the running GNOME Shell version.

## deploying extension changes to a VM

after editing extension code:

```
$ scripts/vm-test.sh --gnome 50 install
$ scripts/vm-test.sh --gnome 50 logout   # fast GDM restart (~3-4s)
```

test-only changes need no reload: `/srv/smart-auto-move` is mounted directly
into the guest via Incus disk device.

## running stories

```
$ make test-e2e                                                       # default GNOME 50
$ make test-e2e-all                                                   # all provisioned GNOME VMs
$ scripts/vm-test.sh --gnome 51 full                                  # build, install, reload, pytest
$ scripts/vm-test.sh --gnome 50 pytest test_story_6_user_monitor_move.py
```

## orchestration

window orchestration is done by `/srv/window-control/windowbot.py` with configs
in `/srv/window-control/testdata/`.
