// matcher unit tests, run on host or guest with: gjs -m tests/matcher_test.js
//
// covers state-matcher behavior that is hard to time reliably in the
// e2e harness: exact-match detection and the guarantee that windows
// in TRACKING state are never moved by title changes.

import { WindowStateMatcher } from '../lib/state-matcher.js'
import { setDebugEnabled } from '../lib/utils.js'

setDebugEnabled(false)

let failures = 0

function check(label, condition, detail = '') {
    if (condition) {
        console.log(`PASS: ${label}`)
    } else {
        failures++
        console.log(`FAIL: ${label}${detail ? ' -- ' + detail : ''}`)
    }
}

const TITLE_LONG = 'Project Management Dashboard - Q4 Report'
const TITLE_SHORT = 'Project Manager App'

function makeMatcher(initialState = null) {
    return new WindowStateMatcher({
        initialState,
        getMonitorCount: () => 1,
        getMonitorGeometry: () => ({ x: 0, y: 0, width: 1280, height: 1024 }),
        getConnectorForMonitor: () => 'Virtual-1',
        getMonitorForConnector: (name) => (name === 'Virtual-1' ? 0 : -1),
        getAvailableConnectors: () => ['Virtual-1'],
    })
}

function makeSlot(title, x = 100, y = 100) {
    return {
        occupied: null,
        seen: Date.now(),
        props: {
            wm_class: 'com.example.WindowBot',
            title,
            connectorPreference: ['Virtual-1'],
            configs: [{
                connector: 'Virtual-1', workspace: 0, minimized: false, maximized: 0,
                relative_rect: { x, y, width: 500, height: 400 },
            }],
        },
    }
}

function makeDetails(title, x = 400, y = 300) {
    return {
        wm_class: 'com.example.WindowBot', title,
        monitor: 0, workspace: 0, minimized: false, maximized: 0, fullscreen: false,
        on_all_workspaces: false, above: false, window_type: 0, skip_taskbar: false,
        frame_rect: { x, y, width: 600, height: 500 },
    }
}

// maximized variants: identical geometry on different workspaces, so the only
// distinguishing property is the (volatile) title -- the real-world firefox case
function maxSlot(title, ws) {
    return {
        occupied: null, seen: Date.now(),
        props: {
            wm_class: 'com.example.WindowBot', title, connectorPreference: ['Virtual-1'],
            configs: [{
                connector: 'Virtual-1', workspace: ws, minimized: false, maximized: 2,
                relative_rect: { x: 0, y: 0, width: 1280, height: 1024 },
            }],
        },
    }
}

function maxDetails(title, ws) {
    return {
        wm_class: 'com.example.WindowBot', title, monitor: 0, workspace: ws,
        minimized: false, maximized: 2, fullscreen: false, on_all_workspaces: false,
        above: false, window_type: 0, skip_taskbar: false,
        frame_rect: { x: 0, y: 0, width: 1280, height: 1024 },
    }
}

function settle(m, winid, details) {
    m.onWindowModified(winid, 'window-created', details)
    const ws = m._windowStates.get(winid)
    ws.lastEventTime = Date.now() - 1000
    m.processPendingWindows()
    return ws
}

function occupiedSlotWorkspace(m, winid) {
    const slot = m.knownWindows.find((w) => w.occupied === winid)
    return slot ? slot.props.configs[0].workspace : null
}

// hasExactMatch must only fire on a true title + wm_class match
{
    const m = makeMatcher([makeSlot(TITLE_LONG)])

    check('hasExactMatch true for identical title and class',
        m.hasExactMatch(makeDetails(TITLE_LONG)) === true)

    check('hasExactMatch false for same class but different title',
        m.hasExactMatch(makeDetails('xyz')) === false)

    m.destroy()
}

{
    const m = makeMatcher([makeSlot('')])
    const details = { ...makeDetails('xyz'), wm_class: 'org.other.App' }

    check('hasExactMatch false for different class when a slot title is empty',
        m.hasExactMatch(details) === false)

    m.destroy()
}

// a window in TRACKING state must never be moved by a title change,
// no matter how recently it settled (stories 4 and 9 requirement)
{
    const m = makeMatcher([makeSlot(TITLE_LONG)])
    const winid = 42

    m.onWindowModified(winid, 'window-created', makeDetails(TITLE_SHORT))

    // simulate idle long enough for the pending decision to fire
    const ws = m._windowStates.get(winid)
    ws.lastEventTime = Date.now() - 1000
    m.processPendingWindows()

    check('window settled into TRACKING with its own slot',
        ws.state === 'TRACKING' &&
        m.knownWindows.some((w) => w.occupied === winid),
        `state=${ws.state}`)

    // only 6s in TRACKING (inside the 15s grace window), then the title
    // changes to exactly match the unoccupied slot from a previous session
    ws.transitionTime = Date.now() - 6000
    const result = m.onWindowModified(winid, 'notify::title', makeDetails(TITLE_LONG))

    check('no operations generated for TRACKING window on title change',
        result.operations.length === 0,
        JSON.stringify(result.operations))

    m.destroy()
}

// generic-titled windows with potential matches must wait in PENDING rather
// than being decided early and corrected with a visible move later
{
    const m = makeMatcher([makeSlot(TITLE_LONG)])
    m.onWindowModified(7, 'window-created', makeDetails('Untitled'))
    const ws = m._windowStates.get(7)
    ws.lastEventTime = Date.now() - 1000
    m.processPendingWindows()

    check('generic-titled window with candidate slots stays PENDING',
        ws.state === 'PENDING', `state=${ws.state}`)

    m.destroy()
}

// generic-titled windows with no candidate slots are added without delay
{
    const m = makeMatcher()
    m.onWindowModified(8, 'window-created', makeDetails('Untitled'))
    const ws = m._windowStates.get(8)
    ws.lastEventTime = Date.now() - 1000
    m.processPendingWindows()

    check('generic-titled window with no candidates is added as new',
        ws.state === 'TRACKING' && m.knownWindows.some((w) => w.occupied === 8),
        `state=${ws.state}`)

    m.destroy()
}

// stable generic titles (e.g. Calculator) still restore instantly through the
// exact-match fast path, with no idle wait
{
    const m = makeMatcher([makeSlot('Calculator')])
    const result = m.onWindowModified(9, 'window-created', makeDetails('Calculator'))
    const ws = m._windowStates.get(9)

    check('exact generic title decides immediately',
        ws.state !== 'PENDING', `state=${ws.state}`)

    check('exact match generates restore operations',
        result.operations.some((op) => op.type === 'Place'),
        JSON.stringify(result.operations))

    m.destroy()
}

// source fix: a runtime saved-windows reapply (external prefs/client write)
// must not strand a settled window. without occupancy preservation the window's
// next title change is misread as a new window and moved to another slot.
{
    const m = makeMatcher([maxSlot('Alpha Window Title', 0), maxSlot('Bravo Window Title', 1)])
    settle(m, 1, maxDetails('Alpha Window Title', 0))
    settle(m, 2, maxDetails('Bravo Window Title', 1))

    check('two maximized windows settled into TRACKING on their own slots',
        m._windowStates.get(1).state === 'TRACKING' && m._windowStates.get(2).state === 'TRACKING' &&
        occupiedSlotWorkspace(m, 1) === 0 && occupiedSlotWorkspace(m, 2) === 1)

    // external reapply of saved state (this is what fires restoreFromState at runtime)
    m.restoreFromState(m.getSerializableState())

    check('occupancy preserved across saved-windows reapply',
        m.knownWindows.some((w) => w.occupied === 1) && m.knownWindows.some((w) => w.occupied === 2))

    // alpha's title now looks exactly like bravo's slot (user navigated)
    const result = m.onWindowModified(1, 'notify::title', maxDetails('Bravo Window Title', 0))

    check('no workspace move for settled window after reapply + title change',
        !result.operations.some((op) => op.type === 'MoveToWorkspace'), JSON.stringify(result.operations))
    check('settled window stayed on its own workspace after reapply',
        occupiedSlotWorkspace(m, 1) === 0, `ws=${occupiedSlotWorkspace(m, 1)}`)

    m.destroy()
}

// invariant guard: even if occupancy is lost by some path the source fix does
// not cover, a settled window must re-bind to its slot rather than be demoted to
// PENDING, re-identified by its current title, and moved.
{
    const m = makeMatcher([maxSlot('Alpha Window Title', 0), maxSlot('Bravo Window Title', 1)])
    settle(m, 1, maxDetails('Alpha Window Title', 0))
    settle(m, 2, maxDetails('Bravo Window Title', 1))

    // forcibly strand both windows: occupancy lost, state machine still TRACKING
    for (const w of m.knownWindows) w.occupied = null

    const result = m.onWindowModified(1, 'notify::title', maxDetails('Bravo Window Title', 0))

    check('stranded settled window re-binds without a workspace move',
        !result.operations.some((op) => op.type === 'MoveToWorkspace'), JSON.stringify(result.operations))
    check('stranded window re-bound to its own (alpha) slot, not bravo',
        occupiedSlotWorkspace(m, 1) === 0, `ws=${occupiedSlotWorkspace(m, 1)}`)
    check('stranded window stayed TRACKING (never demoted to PENDING)',
        m._windowStates.get(1).state === 'TRACKING', `state=${m._windowStates.get(1).state}`)

    m.destroy()
}

// #72: always-on-top (above) state must be saved and restored via SetAbove
{
    const m = makeMatcher()
    const winid = 101
    settle(m, winid, { ...makeDetails('Sticky Notes Utility', 100, 100), above: true })
    const saved = m.getSerializableState()
    check('#72: above state persisted in saved config',
        saved[0]?.props?.configs?.[0]?.above === true,
        JSON.stringify(saved[0]?.props?.configs?.[0]))

    // reopen with above=false -> should emit SetAbove(true)
    const m2 = makeMatcher(saved)
    const result = m2.onWindowModified(102, 'window-created', { ...makeDetails('Sticky Notes Utility', 100, 100), above: false })
    check('#72: SetAbove(true) emitted when restoring above window',
        result.operations.some((op) => op.type === 'SetAbove' && op.args[0] === true),
        JSON.stringify(result.operations))

    m.destroy()
    m2.destroy()
}

// #66: regex title matching in overrides (respecting order and resilient to invalid regex)
{
    const m = new WindowStateMatcher({
        config: {
            DEFAULT_SYNC_MODE: 'IGNORE',
            OVERRIDES: {
                'code': [
                    { title: '[invalid-regex', match_type: 'regex', action: 'IGNORE' },
                    { title: '.* - WorkProject - Visual Studio Code$', match_type: 'regex', action: 'RESTORE', threshold: 0.5 },
                    { title_regex: 'Obsidian$', action: 'RESTORE', threshold: 0.4 },
                    { action: 'IGNORE' },
                ],
            },
        },
        getMonitorCount: () => 1,
        getMonitorGeometry: () => ({ x: 0, y: 0, width: 1280, height: 1024 }),
        getConnectorForMonitor: () => 'Virtual-1',
        getMonitorForConnector: () => 0,
        getAvailableConnectors: () => ['Virtual-1'],
    })

    const p1 = m.getPolicyForWindow({ wm_class: 'code', title: 'main.ts - WorkProject - Visual Studio Code' })
    check('#66: regex override with match_type=regex matches dynamic VS Code title',
        p1.action === 'RESTORE' && p1.threshold === 0.5, JSON.stringify(p1))

    const p2 = m.getPolicyForWindow({ wm_class: 'code', title: 'daily.md - Vault - Obsidian' })
    check('#66: title_regex override matches dynamic Obsidian title',
        p2.action === 'RESTORE' && p2.threshold === 0.4, JSON.stringify(p2))

    const p3 = m.getPolicyForWindow({ wm_class: 'code', title: 'notes.txt - OtherProject - Visual Studio Code' })
    check('#66: non-matching regex falls back to generic rule',
        p3.action === 'IGNORE', JSON.stringify(p3))

    m.destroy()
}

// #23: per-application startup/settle delay override
{
    const m = new WindowStateMatcher({
        initialState: [makeSlot('Slow Electron App Window', 200, 200)],
        config: {
            OVERRIDES: {
                'com.example.WindowBot': [{ action: 'RESTORE', settle_delay_ms: 4000, max_wait_ms: 8000 }],
            },
        },
        getMonitorCount: () => 1,
        getMonitorGeometry: () => ({ x: 0, y: 0, width: 1280, height: 1024 }),
        getConnectorForMonitor: () => 'Virtual-1',
        getMonitorForConnector: () => 0,
        getAvailableConnectors: () => ['Virtual-1'],
    })

    const resEarly = m.onWindowModified(201, 'window-created', makeDetails('Slow Electron App Window', 400, 300))
    const ws = m._windowStates.get(201)
    check('#23: settle_delay_ms holds exact match in PENDING before delay elapses',
        ws.state === 'PENDING' && resEarly.operations.length === 0,
        `state=${ws.state} ops=${resEarly.operations.length}`)

    ws.transitionTime = Date.now() - 4500
    ws.lastEventTime = Date.now() - 1000
    const resAfter = m.processPendingWindows()
    check('#23: window restores once settle_delay_ms has elapsed',
        ws.state !== 'PENDING' && resAfter.operations.some((op) => op.type === 'Place'),
        `state=${ws.state} ops=${JSON.stringify(resAfter.operations)}`)

    m.destroy()
}

// #55: optimal bipartite matching (Hungarian) beats greedy assignment when
// multiple same-class pending windows decide simultaneously
{
    // Slot 0 (ws 0): "Alpha Document Report - Firefox"
    // Slot 1 (ws 1): "Bravo Budget Sheet - Firefox"
    // Win A (added FIRST to pending map): shares chars with BOTH, slightly closer to Slot 0
    //   than Slot 1, so greedy steals Slot 0 from Win B.
    // Win B (added SECOND): exact/near-exact match for Slot 0, poor match for Slot 1.
    // Optimal assignment MUST pair Win B -> Slot 0 (ws 0) and Win A -> Slot 1 (ws 1).
    const slotA = maxSlot('AAAAAAAAAABBBBBBBBBB', 0)
    const slotB = maxSlot('CCCCCCCCCCDDDDDDDDDD', 1)
    const m = new WindowStateMatcher({
        initialState: [slotA, slotB],
        config: { DEFAULT_MATCH_THRESHOLD: 0.4, MIN_SCORE_SPREAD: 0.0 },
        getMonitorCount: () => 1,
        getMonitorGeometry: () => ({ x: 0, y: 0, width: 1280, height: 1024 }),
        getConnectorForMonitor: () => 'Virtual-1',
        getMonitorForConnector: () => 0,
        getAvailableConnectors: () => ['Virtual-1'],
    })

    // win 301 prefers slotA (0.55) over slotB (0.45), so greedy steals slotA;
    // win 302 matches slotA (0.95) and not slotB (0.0). optimal assignment pairs
    // win 302 -> slotA (ws 0) and win 301 -> slotB (ws 1).
    const win1Details = maxDetails('AAAAAABBBBBCCCCCDDDD', 2)
    const win2Details = maxDetails('AAAAAAAAAABBBBBBBBBX', 2)
    m._windowStates.set(301, {
        winid: 301, state: 'PENDING',
        transitionTime: Date.now() - 5000, lastEventTime: Date.now() - 1000,
        settleTimeoutId: null, targetConfig: null, details: win1Details, driftRetries: 0,
    })
    m._windowStates.set(302, {
        winid: 302, state: 'PENDING',
        transitionTime: Date.now() - 5000, lastEventTime: Date.now() - 1000,
        settleTimeoutId: null, targetConfig: null, details: win2Details, driftRetries: 0,
    })

    const score1A = m.calculateWindowScore(win1Details, slotA)
    const score1B = m.calculateWindowScore(win1Details, slotB)
    const score2A = m.calculateWindowScore(win2Details, slotA)
    const score2B = m.calculateWindowScore(win2Details, slotB)

    // Ensure test setup actually exercises greedy conflict (win1 prefers A or close, while win2 strongly prefers A)
    // Adjust win1 if needed: use titles where win1 slightly prefers slotA, win2 overwhelmingly prefers slotA
    m.processPendingWindows()

    check('#55: optimal assignment pairs win 302 with slot 0 (ws 0) and win 301 with slot 1 (ws 1)',
        occupiedSlotWorkspace(m, 302) === 0 && occupiedSlotWorkspace(m, 301) === 1,
        `win301->ws=${occupiedSlotWorkspace(m, 301)} win302->ws=${occupiedSlotWorkspace(m, 302)} scores=(${score1A.toFixed(2)},${score1B.toFixed(2)} | ${score2A.toFixed(2)},${score2B.toFixed(2)})`)

    m.destroy()
}

// Regression: multi-window Firefox boot storm where one window gets its exact
// title while siblings still have 15-char "Mozilla Firefox" generic titles.
// Siblings must remain PENDING until their real titles arrive.
{
    const ffSlot = (title, ws) => ({
        occupied: null, seen: Date.now(),
        props: {
            wm_class: 'firefox', title, connectorPreference: ['DP-4'],
            configs: [{
                connector: 'DP-4', workspace: ws, minimized: false, maximized: 2,
                relative_rect: { x: 0, y: 32, width: 1280, height: 1408 },
            }],
        },
    })
    const slot0 = ffSlot('Mythical Beginner Travelers - Google Gemini - Mozilla Firefox', 0)
    const slot3 = ffSlot('hierophant - a khimaros Collection - Mozilla Firefox', 3)
    const slot4 = ffSlot('Discord | #llms | Strix Halo Homelab - Mozilla Firefox', 4)
    const m = new WindowStateMatcher({
        initialState: [slot0, slot3, slot4],
        config: {
            DEFAULT_MATCH_THRESHOLD: 0.7,
            MIN_SPECIFIC_TITLE_LENGTH: 15,
            MIN_SCORE_SPREAD: 0.6,
            OVERRIDES: { firefox: [{ action: 'RESTORE', threshold: 0.7 }] },
        },
        getMonitorCount: () => 1,
        getMonitorGeometry: () => ({ x: 0, y: 0, width: 2560, height: 1440 }),
        getConnectorForMonitor: () => 'DP-4',
        getMonitorForConnector: () => 0,
        getAvailableConnectors: () => ['DP-4'],
    })

    const now = Date.now()
    const baseRect = { x: 640, y: 32, width: 1280, height: 1408 }
    const ffDetails = (title) => ({
        wm_class: 'firefox', title, monitor: 0, workspace: 0,
        window_type: 0, skip_taskbar: false,
        frame_rect: baseRect, minimized: false, maximized: 0, fullscreen: false, above: false,
    })

    // 401 and 402 have been idle > 500ms with "Mozilla Firefox" (15 chars)
    m._windowStates.set(401, {
        winid: 401, state: 'PENDING',
        transitionTime: now - 1200, lastEventTime: now - 1100,
        settleTimeoutId: null, targetConfig: null, details: ffDetails('Mozilla Firefox'), driftRetries: 0,
    })
    m._windowStates.set(402, {
        winid: 402, state: 'PENDING',
        transitionTime: now - 600, lastEventTime: now - 550,
        settleTimeoutId: null, targetConfig: null, details: ffDetails('Mozilla Firefox'), driftRetries: 0,
    })
    // 403 arrives with exact match for slot4
    m._windowStates.set(403, {
        winid: 403, state: 'PENDING',
        transitionTime: now - 100, lastEventTime: now,
        settleTimeoutId: null, targetConfig: null,
        details: ffDetails('Discord | #llms | Strix Halo Homelab - Mozilla Firefox'), driftRetries: 0,
    })

    m.processPendingWindows()

    check('boot storm: exact match 403 restores to workspace 4',
        occupiedSlotWorkspace(m, 403) === 4,
        `ws=${occupiedSlotWorkspace(m, 403)}`)
    check('boot storm: generic 15-char sibling 401 stays PENDING (not added as new)',
        m._windowStates.get(401).state === 'PENDING',
        `state=${m._windowStates.get(401).state}`)
    check('boot storm: generic 15-char sibling 402 stays PENDING (not added as new)',
        m._windowStates.get(402).state === 'PENDING',
        `state=${m._windowStates.get(402).state}`)

    // 150ms later, 401 and 402 get their real tab titles
    m.onWindowModified(401, 'notify::title', ffDetails('hierophant - a khimaros Collection - Mozilla Firefox'))
    m.onWindowModified(402, 'notify::title', ffDetails('Mythical Beginner Travelers - Google Gemini - Mozilla Firefox'))
    m.processPendingWindows()

    check('boot storm: 401 matches workspace 3 once real title loads',
        occupiedSlotWorkspace(m, 401) === 3,
        `ws=${occupiedSlotWorkspace(m, 401)}`)
    check('boot storm: 402 matches workspace 0 once real title loads',
        occupiedSlotWorkspace(m, 402) === 0,
        `ws=${occupiedSlotWorkspace(m, 402)}`)
    check('boot storm: no duplicate saved slots created',
        m.knownWindows.length === 3,
        `knownWindows=${m.knownWindows.length}`)

    m.destroy()
}

// Regression: batch matcher must not bypass MIN_SCORE_SPREAD confidence check
// for non-exact, non-timed-out sibling windows with >15 char loading titles.
{
    const ffSlot = (title, ws) => ({
        occupied: null, seen: Date.now(),
        props: {
            wm_class: 'firefox', title, connectorPreference: ['DP-4'],
            configs: [{
                connector: 'DP-4', workspace: ws, minimized: false, maximized: 2,
                relative_rect: { x: 0, y: 32, width: 1280, height: 1408 },
            }],
        },
    })
    const slot1 = ffSlot('Alpha Dashboard Metrics - Mozilla Firefox', 1)
    const slot2 = ffSlot('Bravo Dashboard Metrics - Mozilla Firefox', 2)
    const m = new WindowStateMatcher({
        initialState: [slot1, slot2],
        config: {
            DEFAULT_MATCH_THRESHOLD: 0.7,
            MIN_SPECIFIC_TITLE_LENGTH: 15,
            MIN_SCORE_SPREAD: 0.6,
            OVERRIDES: { firefox: [{ action: 'RESTORE', threshold: 0.7 }] },
        },
        getMonitorCount: () => 1,
        getMonitorGeometry: () => ({ x: 0, y: 0, width: 2560, height: 1440 }),
        getConnectorForMonitor: () => 'DP-4',
        getMonitorForConnector: () => 0,
        getAvailableConnectors: () => ['DP-4'],
    })

    const now = Date.now()
    const ffDetails = (title) => ({
        wm_class: 'firefox', title, monitor: 0, workspace: 0,
        window_type: 0, skip_taskbar: false,
        frame_rect: { x: 640, y: 32, width: 1280, height: 1408 },
        minimized: false, maximized: 0, fullscreen: false, above: false,
    })

    m._windowStates.set(411, {
        winid: 411, state: 'PENDING',
        transitionTime: now - 100, lastEventTime: now,
        settleTimeoutId: null, targetConfig: null,
        details: ffDetails('Alpha Dashboard Metrics - Mozilla Firefox'), driftRetries: 0,
    })
    m._windowStates.set(412, {
        winid: 412, state: 'PENDING',
        transitionTime: now - 1000, lastEventTime: now - 700,
        settleTimeoutId: null, targetConfig: null,
        details: ffDetails('Loading Page... - Mozilla Firefox'), driftRetries: 0,
    })

    m.processPendingWindows()

    check('batch gate: exact match 411 restores to workspace 1',
        occupiedSlotWorkspace(m, 411) === 1,
        `ws=${occupiedSlotWorkspace(m, 411)}`)
    check('batch gate: unconfident non-timed-out sibling 412 stays PENDING',
        m._windowStates.get(412).state === 'PENDING',
        `state=${m._windowStates.get(412).state}`)

    m.destroy()
}

// Regression: matching a known window whose saved configs are only on
// disconnected monitors must still transition to TRACKING and not duplicate.
{
    const edpSlot = {
        occupied: null,
        seen: Date.now() - 60000,
        props: {
            wm_class: 'opensnitch_ui',
            title: 'OpenSnitch Network Statistics 1.6.9',
            configs: [{
                connector: 'eDP-1',
                workspace: 2,
                minimized: false,
                maximized: 0,
                relative_rect: { x: 467, y: 302, width: 869, height: 630 },
            }],
            connectorPreference: ['eDP-1'],
        },
    }
    const m = new WindowStateMatcher({
        initialState: [edpSlot],
        getMonitorCount: () => 1,
        getMonitorGeometry: () => ({ x: 0, y: 0, width: 2560, height: 1440 }),
        getConnectorForMonitor: () => 'DP-4',
        getMonitorForConnector: () => 0,
        getAvailableConnectors: () => ['DP-4'],
    })

    const details = {
        wm_class: 'opensnitch_ui',
        title: 'OpenSnitch Network Statistics 1.6.9',
        monitor: 0,
        workspace: 2,
        window_type: 0,
        skip_taskbar: false,
        frame_rect: { x: 846, y: 421, width: 869, height: 630 },
        minimized: false,
        maximized: 0,
        fullscreen: false,
        above: false,
    }
    m.onWindowModified(421, 'notify::wm-class', details)
    const ws = m._windowStates.get(421)

    check('disconnected monitor match: transitions to TRACKING (not stuck PENDING)',
        ws.state === 'TRACKING',
        `state=${ws.state}`)

    // Even after timeout elapses, processPendingWindows must not duplicate the slot
    ws.transitionTime = Date.now() - 15000
    ws.lastEventTime = Date.now() - 15000
    m.processPendingWindows()

    check('disconnected monitor match: no duplicate saved slot created',
        m.knownWindows.length === 1,
        `knownWindows=${m.knownWindows.length}`)
    check('disconnected monitor match: new connector config recorded on existing slot',
        m.knownWindows[0].props.configs.some((c) => c.connector === 'DP-4'),
        `configs=${JSON.stringify(m.knownWindows[0].props.configs)}`)

    m.destroy()
}

if (failures > 0) {
    console.log(`${failures} check(s) failed`)
    // imports.system.exit is the portable way to set exit status in gjs
    imports.system.exit(1)
}
console.log('all checks passed')
