"use strict";

import { WindowStateMatcher } from "./lib/state-matcher.js";

export const SECONDS_PER_HOUR = 3600;

export const RESTORE_ATTRIBUTES = [
  { id: "monitor", label: "Monitor" },
  { id: "workspace", label: "Workspace" },
  { id: "frame_rect", label: "Position & Size" },
  { id: "maximized", label: "Maximized" },
  { id: "minimized", label: "Minimized" },
  { id: "fullscreen", label: "Fullscreen" },
  { id: "above", label: "Always on Top" },
];

// D-Bus constants
export const DBUS_NAME = "org.gnome.shell.extensions.SmartAutoMove";
export const DBUS_PATH = "/org/gnome/shell/extensions/SmartAutoMove";
export const DBUS_INTERFACE = `
<node>
  <interface name="org.gnome.shell.extensions.SmartAutoMove">
    <method name="ListWindows">
      <arg type="s" direction="out" name="windows_json"/>
    </method>
    <method name="RefreshFromCurrentActors">
    </method>
  </interface>
</node>
`;

// Settings constants for prefs.js
export const SETTINGS_KEY_DEBUG_LOGGING = "debug-logging";
export const SETTINGS_KEY_CONFIG_VERSION = "config-version";
export const SETTINGS_KEY_SAVED_WINDOWS = "saved-windows";
export const SETTINGS_KEY_OVERRIDES = "overrides";
export const SETTINGS_KEY_MATCH_THRESHOLD = "match-threshold";
export const SETTINGS_KEY_SHOW_INDICATOR = "show-indicator";
export const SETTINGS_KEY_FREEZE_SAVES = "freeze-saves";
export const SETTINGS_KEY_SYNC_MODE = "sync-mode";

// Sync mode constants
export const SYNC_MODE_IGNORE = 0;
export const SYNC_MODE_RESTORE = 1;
export const SYNC_MODE_DEFAULT = "DEFAULT";

// Settings configuration for prefs.js binding
export const SETTINGS_CONFIG = [
  {
    key: "debug-logging",
    property: "active",
    widgetId: "debug-logging-switch",
  },
  {
    key: "new-window-max-wait-ms",
    property: "value",
    widgetId: "new-window-max-wait-spin",
  },
  {
    key: "new-window-title-stability-ms",
    property: "value",
    widgetId: "new-window-title-stability-spin",
  },
  {
    key: "generic-title-max-length",
    property: "value",
    widgetId: "generic-title-max-length-spin",
  },
  {
    key: "ambiguity-threshold",
    property: "value",
    widgetId: "ambiguity-threshold-generic-spin",
  },
  {
    key: "min-score-spread",
    property: "value",
    widgetId: "min-score-spread-spin",
  },
  {
    key: "generic-title-extended-wait",
    property: "value",
    widgetId: "generic-title-extended-wait-spin",
  },
  {
    key: "max-unseen-age",
    property: "value",
    widgetId: "max-unseen-age-spin",
  },
  {
    key: "match-threshold",
    property: "value",
    widgetId: "match-threshold-spin",
  },
  {
    key: "sync-mode",
    property: "active-id",
    widgetId: "sync-mode-combo",
  },
  {
    key: "freeze-saves",
    property: "active",
    widgetId: "freeze-saves-switch",
  },
  {
    key: "activate-workspace",
    property: "active",
    widgetId: "activate-workspace-switch",
  },
  {
    key: "ignore-position",
    property: "active",
    widgetId: "ignore-position-switch",
  },
  {
    key: "ignore-workspace",
    property: "active",
    widgetId: "ignore-workspace-switch",
  },
  {
    key: "ignore-monitor",
    property: "active",
    widgetId: "ignore-monitor-switch",
  },
  {
    key: "show-indicator",
    property: "active",
    widgetId: "show-indicator-switch",
  },
];

export function getActionId(action) {
  if (action === SYNC_MODE_IGNORE || action === "IGNORE") return "IGNORE";
  if (action === SYNC_MODE_RESTORE || action === "RESTORE") return "RESTORE";
  return "DEFAULT";
}

export function parseOverrides(overridesStr) {
  let parsed;
  try {
    parsed = JSON.parse(overridesStr || "{}");
  } catch (e) {
    return {};
  }
  // normalize every value to an array of rules: prefs.js and the matcher both
  // expect arrays, but a value may be a single rule object (legacy/convenience
  // form written by the test harness or hand-edited dconf).
  for (const wsh of Object.keys(parsed)) {
    if (!Array.isArray(parsed[wsh])) {
      parsed[wsh] = parsed[wsh] ? [parsed[wsh]] : [];
    }
  }
  return parsed;
}

export function deleteNonOccupiedWindows(savedWindows) {
  Object.keys(savedWindows).forEach((wsh) => {
    savedWindows[wsh] = savedWindows[wsh].filter((sw) => sw.occupied);
    if (savedWindows[wsh].length === 0) {
      delete savedWindows[wsh];
    }
  });
}

export function ignoreSavedWindow(
  savedWindows,
  overrides,
  wsh,
  swi,
  threshold,
  ignoreAny,
) {
  if (!savedWindows[wsh] || !savedWindows[wsh][swi]) return;

  const sw = savedWindows[wsh][swi];

  if (!overrides[wsh]) {
    overrides[wsh] = [];
  }

  if (ignoreAny) {
    overrides[wsh].push({
      action: "IGNORE",
      threshold: threshold,
    });
  } else {
    overrides[wsh].unshift({
      title: sw.title,
      action: "IGNORE",
    });
  }
}

export function reorderOverrideRule(overrides, wsh, fromIndex, toIndex) {
  const rules = overrides?.[wsh];
  if (!Array.isArray(rules)) return false;
  if (fromIndex < 0 || fromIndex >= rules.length) return false;
  if (toIndex < 0 || toIndex >= rules.length) return false;
  if (fromIndex === toIndex) return true;
  const [moved] = rules.splice(fromIndex, 1);
  rules.splice(toIndex, 0, moved);
  return true;
}

export function reorderOverrideApp(overrides, srcWsh, targetWsh) {
  const keys = Object.keys(overrides || {});
  const fromIdx = keys.indexOf(srcWsh);
  const toIdx = keys.indexOf(targetWsh);
  if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return null;
  const [moved] = keys.splice(fromIdx, 1);
  keys.splice(toIdx, 0, moved);
  const reordered = {};
  for (const k of keys) reordered[k] = overrides[k];
  return reordered;
}

export function validateRegexPattern(pattern) {
  if (!pattern) return { valid: true, error: "" };
  try {
    new RegExp(pattern);
    return { valid: true, error: "" };
  } catch (e) {
    return { valid: false, error: e.message };
  }
}

export function formatOverrideOptionsSummary(rule) {
  if (!rule) return "default";
  const parts = [];
  if (Array.isArray(rule.match_properties) && rule.match_properties.length < RESTORE_ATTRIBUTES.length) {
    parts.push(`${rule.match_properties.length}/${RESTORE_ATTRIBUTES.length} attrs`);
  }
  if (rule.settle_delay_ms > 0) parts.push(`+${rule.settle_delay_ms}ms`);
  if (rule.max_wait_ms > 0) parts.push(`max ${rule.max_wait_ms}ms`);
  return parts.length > 0 ? parts.join(", ") : "default";
}

/**
 * Evaluate a candidate (wmClass, title, threshold) against saved windows and
 * override rules using the real WindowStateMatcher scoring logic.
 */
export function scoreTitleAgainstSaved(
  wmClass,
  title,
  savedWindows,
  overrides,
  defaultSyncMode = "RESTORE",
  threshold = 0.7,
) {
  const cleanClass = (wmClass || "").trim();
  const cleanTitle = title || "";
  const slots = Array.isArray(savedWindows) ? savedWindows : [];
  const matcher = new WindowStateMatcher({
    initialState: slots,
    config: {
      DEFAULT_SYNC_MODE: getActionId(defaultSyncMode),
      DEFAULT_MATCH_THRESHOLD: threshold,
      OVERRIDES: overrides || {},
    },
  });

  try {
    const details = { wm_class: cleanClass, title: cleanTitle };
    const matchedRule = cleanClass && overrides?.[cleanClass]
      ? matcher._findMatchingOverride(overrides[cleanClass], cleanTitle)
      : null;
    const policy = matcher.getPolicyForWindow(details);
    const effectiveThreshold = threshold;
    const candidates = slots
      .filter((s) => s.props?.wm_class === cleanClass)
      .map((s) => {
        const rawScore = matcher.calculateWindowScore(details, s);
        const score = Math.min(1.0, rawScore);
        return {
          title: s.props?.title || "",
          occupied: Boolean(s.occupied),
          score,
          matches: score >= effectiveThreshold,
        };
      })
      .sort((a, b) => b.score - a.score);

    return {
      wmClass: cleanClass,
      title: cleanTitle,
      matchedRule,
      effectiveAction: policy.action,
      ruleThreshold: matchedRule?.threshold,
      candidates,
    };
  } finally {
    matcher.destroy();
  }
}
