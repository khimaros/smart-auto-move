// common.js unit tests, run on host or guest with: gjs -m tests/common_test.js
//
// covers parseOverrides normalization: the prefs dialog and the matcher both
// expect each override value to be an array of rules, but values may be stored
// as a single rule object (legacy/convenience form, as written by the test
// harness and by hand-edited dconf). a non-array value crashed the prefs
// dialog at `wshos.forEach is not a function`.

import * as Common from '../common.js'
const { parseOverrides } = Common

let failures = 0

function check(label, condition, detail = '') {
    if (condition) {
        console.log(`PASS: ${label}`)
    } else {
        failures++
        console.log(`FAIL: ${label}${detail ? ' -- ' + detail : ''}`)
    }
}

// every value must be an array so prefs.js `overrides[wsh].forEach` is safe
{
    const parsed = parseOverrides('{"firefox": {"action": "RESTORE"}}')
    check('single object value is normalized to an array',
        Array.isArray(parsed.firefox) && parsed.firefox.length === 1 &&
        parsed.firefox[0].action === 'RESTORE',
        JSON.stringify(parsed))
}

// array values are preserved unchanged
{
    const parsed = parseOverrides(
        '{"firefox": [{"title": "Choose Profile", "action": "IGNORE"}, {"action": "RESTORE"}]}')
    check('array value is preserved',
        Array.isArray(parsed.firefox) && parsed.firefox.length === 2 &&
        parsed.firefox[1].action === 'RESTORE',
        JSON.stringify(parsed))
}

// mixed object and array values across apps
{
    const parsed = parseOverrides(
        '{"a": {"action": "IGNORE"}, "b": [{"action": "RESTORE"}]}')
    check('mixed forms both normalize to arrays',
        Array.isArray(parsed.a) && Array.isArray(parsed.b))
}

// the exact prefs.js load pattern must not throw for any value form
{
    const parsed = parseOverrides('{"a": {"action": "IGNORE"}, "b": [{"action": "RESTORE"}]}')
    let threw = false
    try {
        Object.keys(parsed).forEach((wsh) => {
            parsed[wsh].forEach((o) => void o.action)
        })
    } catch (e) {
        threw = true
    }
    check('prefs loadOverridesSetting iteration does not throw', !threw)
}

// malformed and empty input degrade to an empty object
{
    check('invalid JSON returns empty object',
        Object.keys(parseOverrides('not json')).length === 0)
    check('empty string returns empty object',
        Object.keys(parseOverrides('')).length === 0)
    check('undefined returns empty object',
        Object.keys(parseOverrides(undefined)).length === 0)
}

// #8: reorderOverrideRule moves rules cleanly within an app section
{
    const ov = { code: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] }
    const ok = typeof Common.reorderOverrideRule === 'function' &&
        Common.reorderOverrideRule(ov, 'code', 2, 0) === true
    check('#8: reorderOverrideRule moves item to target index',
        ok && ov.code.map((r) => r.title).join(',') === 'C,A,B',
        JSON.stringify(ov.code))
    check('#8: reorderOverrideRule rejects out-of-bounds index',
        typeof Common.reorderOverrideRule === 'function' &&
        Common.reorderOverrideRule(ov, 'code', 0, 99) === false)

    const ovApps = { a: [{ action: 'IGNORE' }], b: [{ action: 'RESTORE' }], c: [{ action: 'IGNORE' }] }
    const reordered = typeof Common.reorderOverrideApp === 'function'
        ? Common.reorderOverrideApp(ovApps, 'c', 'a')
        : null
    check('#8: reorderOverrideApp reorders app keys cleanly',
        reordered && Object.keys(reordered).join(',') === 'c,a,b',
        JSON.stringify(reordered ? Object.keys(reordered) : null))
}

// #66: validateRegexPattern validates syntax safely
{
    const ok = typeof Common.validateRegexPattern === 'function'
    check('#66: valid regex accepted',
        ok && Common.validateRegexPattern('.* - Work - VS Code$').valid === true)
    check('#66: invalid regex rejected with error',
        ok && Common.validateRegexPattern('[unclosed').valid === false)
}

// #7/#23: formatOverrideOptionsSummary summarizes per-override options
{
    const ok = typeof Common.formatOverrideOptionsSummary === 'function'
    const summary = ok
        ? Common.formatOverrideOptionsSummary({
            match_properties: ['workspace', 'frame_rect'],
            settle_delay_ms: 1500,
        })
        : ''
    check('#7/#23: formatOverrideOptionsSummary lists attrs and delay',
        summary.includes('2/') && summary.includes('1500ms'),
        summary)
}

// #12: scoreTitleAgainstSaved evaluates arbitrary wm_class + title + threshold
{
    const ok = typeof Common.scoreTitleAgainstSaved === 'function'
    const saved = [
        { occupied: 1, props: { wm_class: 'code', title: 'main.ts - Work - VS Code', configs: [] } },
        { occupied: null, props: { wm_class: 'code', title: 'todo.md - Notes - VS Code', configs: [] } },
    ]
    const overrides = {
        code: [{ title: '.* - Work - VS Code$', match_type: 'regex', action: 'RESTORE', threshold: 0.5 }],
    }
    const res = ok
        ? Common.scoreTitleAgainstSaved('code', 'app.ts - Work - VS Code', saved, overrides, 'IGNORE', 0.6)
        : null
    check('#12: scoreTitleAgainstSaved matches regex override and ranks saved slots',
        res && res.matchedRule?.action === 'RESTORE' &&
        res.candidates.length === 2 &&
        res.candidates[0].title === 'main.ts - Work - VS Code' &&
        res.candidates[0].matches === true,
        JSON.stringify(res))

    // arbitrary wm_class with no saved windows still evaluates cleanly
    const resAny = ok
        ? Common.scoreTitleAgainstSaved('custom.App', 'Hello World', saved, overrides, 'IGNORE', 0.7)
        : null
    check('#12: scoreTitleAgainstSaved supports arbitrary wm_class',
        resAny && resAny.candidates.length === 0 && resAny.effectiveAction === 'IGNORE',
        JSON.stringify(resAny))
}

// #50: show-indicator setting key is configured for prefs binding
{
    check('#50: SETTINGS_CONFIG includes show-indicator',
        Common.SETTINGS_CONFIG.some((c) => c.key === 'show-indicator'))
}

if (failures > 0) {
    console.log(`${failures} check(s) failed`)
    imports.system.exit(1)
}
console.log('all checks passed')
