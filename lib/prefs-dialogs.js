"use strict";

import GObject from "gi://GObject";
import Adw from "gi://Adw";
import Gtk from "gi://Gtk";
import Gio from "gi://Gio";
import GLib from "gi://GLib";
import Pango from "gi://Pango";
import * as Common from "../common.js";
import { debug } from "./utils.js";

const SmartAutoMoveProxy = Gio.DBusProxy.makeProxyWrapper(Common.DBUS_INTERFACE);

export function createDbusProxy() {
  return new SmartAutoMoveProxy(
    Gio.DBus.session,
    Common.DBUS_NAME,
    Common.DBUS_PATH,
  );
}

/**
 * Base class for searchable list chooser dialogs.
 */
const BaseChooserDialog = GObject.registerClass(
  {
    GTypeName: "SAMBaseChooserDialog",
    Properties: {
      "dialog-title": GObject.ParamSpec.string(
        "dialog-title",
        "Dialog Title",
        "The title of the dialog",
        GObject.ParamFlags.READWRITE | GObject.ParamFlags.CONSTRUCT_ONLY,
        "",
      ),
    },
  },
  class BaseChooserDialog extends Adw.Window {
    _init(props = {}) {
      super._init({
        modal: true,
        title: props.dialogTitle || "",
        width_request: 480,
        height_request: 560,
        destroy_with_parent: true,
        ...props,
      });

      const box = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 6,
      });
      this.set_content(box);

      const headerBar = new Adw.HeaderBar({});
      box.append(headerBar);

      this._searchEntry = new Gtk.SearchEntry({
        placeholder_text: "Search...",
        hexpand: true,
      });
      headerBar.set_title_widget(this._searchEntry);

      const scrolledWindow = new Gtk.ScrolledWindow({
        hscrollbar_policy: Gtk.PolicyType.NEVER,
        vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
        hexpand: true,
        vexpand: true,
      });
      box.append(scrolledWindow);

      this._listBox = new Gtk.ListBox({
        selection_mode: Gtk.SelectionMode.SINGLE,
      });
      scrolledWindow.set_child(this._listBox);

      this._listBox.set_filter_func((row) => {
        const filterText = this._searchEntry.get_text().toLowerCase();
        if (!filterText) return true;
        return row._searchableText?.includes(filterText) ?? true;
      });
      this._searchEntry.connect("search-changed", () => {
        this._listBox.invalidate_filter();
      });

      const addButton = new Gtk.Button({
        label: "Add",
        css_classes: ["suggested-action"],
      });
      addButton.set_sensitive(false);
      headerBar.pack_end(addButton);

      const cancelButton = new Gtk.Button({ label: "Cancel" });
      headerBar.pack_start(cancelButton);

      this._listBox.connect("row-selected", () => {
        addButton.set_sensitive(this._listBox.get_selected_row() !== null);
      });
      this._listBox.connect("row-activated", (_list, row) => {
        if (row) {
          this._emitResponse(row);
          this.close();
        }
      });
      addButton.connect("clicked", () => {
        const selectedRow = this._listBox.get_selected_row();
        if (selectedRow) this._emitResponse(selectedRow);
        this.close();
      });
      cancelButton.connect("clicked", () => this.close());

      this._loadItems();
    }

    _loadItems() {}
    _emitResponse(_row) {}
  },
);

export const ApplicationChooserDialog = GObject.registerClass(
  {
    GTypeName: "SAMApplicationChooserDialog",
    Signals: { response: { param_types: [GObject.TYPE_STRING] } },
  },
  class ApplicationChooserDialog extends BaseChooserDialog {
    _init(props = {}) {
      super._init({ dialogTitle: "Add Application Override", ...props });
    }

    _loadItems() {
      const apps = Gio.AppInfo.get_all().sort((a, b) =>
        (a.get_name()?.toLowerCase() || "").localeCompare(
          b.get_name()?.toLowerCase() || "",
        ),
      );
      for (const app of apps) {
        if (!app.get_name()) continue;
        const row = new Adw.ActionRow({
          title: GLib.markup_escape_text(app.get_name(), -1),
          activatable: true,
        });
        row._appId = app.get_id();
        row._searchableText = app.get_name().toLowerCase();
        row.add_prefix(new Gtk.Image({
          gicon: app.get_icon(),
          pixel_size: 32,
          margin_end: 12,
        }));
        this._listBox.append(row);
      }
    }

    _emitResponse(row) {
      this.emit("response", row._appId);
    }
  },
);

export const WindowChooserDialog = GObject.registerClass(
  {
    GTypeName: "SAMWindowChooserDialog",
    Signals: {
      response: { param_types: [GObject.TYPE_STRING, GObject.TYPE_STRING] },
    },
  },
  class WindowChooserDialog extends BaseChooserDialog {
    _init(props = {}) {
      this._dbus = createDbusProxy();
      super._init({ dialogTitle: "Choose Open Window", ...props });
    }

    _loadItems() {
      this._dbus.ListWindowsRemote((result, err) => {
        if (err) {
          debug("prefs", `ListWindows error: ${err}`, true);
          return;
        }
        const [windowsJson] = result;
        const windows = JSON.parse(windowsJson || "[]");
        windows.sort((a, b) =>
          (a.title?.toLowerCase() || "").localeCompare(
            b.title?.toLowerCase() || "",
          ),
        );
        for (const win of windows) {
          const row = new Adw.ActionRow({
            title: GLib.markup_escape_text(win.title, -1),
            subtitle: GLib.markup_escape_text(win.wsh, -1),
            activatable: true,
          });
          row._wsh = win.wsh;
          row._title = win.title;
          row._searchableText = `${win.title} ${win.wsh}`.toLowerCase();
          if (win.app_icon) {
            row.add_prefix(new Gtk.Image({
              gicon: Gio.icon_new_for_string(win.app_icon),
              pixel_size: 32,
              margin_end: 12,
            }));
          }
          this._listBox.append(row);
        }
      });
    }

    _emitResponse(row) {
      this.emit("response", row._wsh, row._title);
    }
  },
);

/**
 * Dialog to create or edit an override rule (#7, #11, #23, #66, #72).
 */
export const RuleEditorDialog = GObject.registerClass(
  {
    GTypeName: "SAMRuleEditorDialog",
    Signals: {
      saved: { param_types: [GObject.TYPE_STRING, GObject.TYPE_STRING] },
    },
  },
  class RuleEditorDialog extends Adw.Window {
    _init({ transient_for, appClass = "", rule = null, lockApp = false } = {}) {
      super._init({
        modal: true,
        transient_for,
        title: rule ? `Edit Override (${appClass})` : "Add Manual Override Rule",
        default_width: 566,
        default_height: 696,
        destroy_with_parent: true,
      });

      const root = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
      this.set_content(root);

      const header = new Adw.HeaderBar({ show_end_title_buttons: false });
      const cancelBtn = new Gtk.Button({ label: "Cancel" });
      this._saveBtn = new Gtk.Button({
        label: "Save",
        css_classes: ["suggested-action"],
      });
      header.pack_start(cancelBtn);
      header.pack_end(this._saveBtn);
      root.append(header);

      const scroll = new Gtk.ScrolledWindow({
        hscrollbar_policy: Gtk.PolicyType.NEVER,
        vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
        hexpand: true,
        vexpand: true,
      });
      root.append(scroll);

      const form = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 12,
        margin_top: 16,
        margin_bottom: 16,
        margin_start: 16,
        margin_end: 16,
      });
      scroll.set_child(form);

      this._appEntry = new Gtk.Entry({
        text: appClass,
        placeholder_text: "e.g. code, google-chrome, org.gnome.Calculator",
        sensitive: !lockApp,
        hexpand: true,
      });
      form.append(this._makeField("Application (wm_class)", this._appEntry));

      this._matchCombo = new Gtk.ComboBoxText();
      this._matchCombo.append("any", "Any window of this app");
      this._matchCombo.append("exact", "Exact title");
      this._matchCombo.append("regex", "Regular expression (regex)");
      const initialPattern = rule?.title_regex ?? rule?.title ?? "";
      const initialMatchType = rule?.title_regex
        ? "regex"
        : rule?.title
          ? (rule.match_type === "regex" ? "regex" : "exact")
          : (rule ? "any" : "exact");
      this._matchCombo.set_active_id(initialMatchType);
      form.append(this._makeField("Match Mode", this._matchCombo));

      const patternBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 4,
      });
      this._titleEntry = new Gtk.Entry({
        text: initialPattern,
        placeholder_text: "Window title or regex pattern (e.g. .* - Work - VS Code$)",
        hexpand: true,
      });
      this._regexErrLabel = new Gtk.Label({
        halign: Gtk.Align.START,
        css_classes: ["error"],
        visible: false,
      });
      patternBox.append(this._titleEntry);
      patternBox.append(this._regexErrLabel);
      form.append(this._makeField("Title / Pattern", patternBox));

      this._actionCombo = new Gtk.ComboBoxText();
      this._actionCombo.append("RESTORE", "RESTORE");
      this._actionCombo.append("IGNORE", "IGNORE");
      this._actionCombo.append("DEFAULT", "DEFAULT");
      this._actionCombo.set_active_id(
        rule ? Common.getActionId(rule.action) : "RESTORE",
      );
      form.append(this._makeField("Action", this._actionCombo));

      this._thresholdSpin = new Gtk.SpinButton({
        adjustment: new Gtk.Adjustment({
          lower: 0, upper: 1, step_increment: 0.05, page_increment: 0.1,
          value: rule?.threshold ?? 0,
        }),
        digits: 2,
        numeric: true,
      });
      form.append(this._makeField("Match Threshold (0 = default)", this._thresholdSpin));

      this._delaySpin = new Gtk.SpinButton({
        adjustment: new Gtk.Adjustment({
          lower: 0, upper: 60000, step_increment: 250, page_increment: 1000,
          value: rule?.settle_delay_ms ?? 0,
        }),
        numeric: true,
      });
      form.append(this._makeField("Startup Delay ms (0 = global)", this._delaySpin));

      this._maxWaitSpin = new Gtk.SpinButton({
        adjustment: new Gtk.Adjustment({
          lower: 0, upper: 60000, step_increment: 500, page_increment: 2000,
          value: rule?.max_wait_ms ?? 0,
        }),
        numeric: true,
      });
      form.append(this._makeField("Max Wait ms (0 = global)", this._maxWaitSpin));

      // Per-override restore attribute checkboxes (#7)
      const attrFlow = new Gtk.FlowBox({
        selection_mode: Gtk.SelectionMode.NONE,
        column_spacing: 8,
        row_spacing: 6,
        max_children_per_line: 3,
      });
      const activeAttrs = Array.isArray(rule?.match_properties)
        ? new Set(rule.match_properties)
        : null;
      this._attrChecks = [];
      for (const attr of Common.RESTORE_ATTRIBUTES) {
        const cb = new Gtk.CheckButton({
          label: attr.label,
          active: activeAttrs ? activeAttrs.has(attr.id) : true,
        });
        cb._attrId = attr.id;
        this._attrChecks.push(cb);
        attrFlow.append(cb);
      }
      form.append(this._makeField("Attributes to Restore", attrFlow));

      this._matchCombo.connect("changed", () => this._validate());
      this._titleEntry.connect("changed", () => this._validate());
      this._appEntry.connect("changed", () => this._validate());
      cancelBtn.connect("clicked", () => this.close());
      this._saveBtn.connect("clicked", () => this._onSave());
      this._validate();
    }

    _makeField(labelText, widget) {
      const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 4 });
      const lbl = new Gtk.Label({
        label: labelText,
        halign: Gtk.Align.START,
        css_classes: ["heading"],
      });
      box.append(lbl);
      box.append(widget);
      return box;
    }

    _validate() {
      const app = this._appEntry.get_text().trim();
      const mode = this._matchCombo.get_active_id();
      const pattern = this._titleEntry.get_text().trim();
      this._titleEntry.set_sensitive(mode !== "any");

      let valid = Boolean(app);
      if (mode === "regex" && pattern) {
        const check = Common.validateRegexPattern(pattern);
        if (!check.valid) {
          this._regexErrLabel.set_label(`Invalid regex: ${check.error}`);
          this._regexErrLabel.set_visible(true);
          valid = false;
        } else {
          this._regexErrLabel.set_visible(false);
        }
      } else {
        this._regexErrLabel.set_visible(false);
      }
      this._saveBtn.set_sensitive(valid);
    }

    _onSave() {
      const app = this._appEntry.get_text().trim();
      const mode = this._matchCombo.get_active_id();
      const pattern = this._titleEntry.get_text().trim();
      const actionId = this._actionCombo.get_active_id();

      const rule = {};
      if (actionId === "IGNORE" || actionId === "RESTORE") {
        rule.action = actionId;
      }
      if (mode !== "any" && pattern) {
        rule.title = pattern;
        if (mode === "regex") rule.match_type = "regex";
      }
      const thr = this._thresholdSpin.get_value();
      if (thr > 0.01) rule.threshold = Math.round(thr * 100) / 100;

      const delay = Math.round(this._delaySpin.get_value());
      if (delay > 0) rule.settle_delay_ms = delay;

      const maxWait = Math.round(this._maxWaitSpin.get_value());
      if (maxWait > 0) rule.max_wait_ms = maxWait;

      const selectedAttrs = this._attrChecks
        .filter((cb) => cb.get_active())
        .map((cb) => cb._attrId);
      if (selectedAttrs.length > 0 && selectedAttrs.length < Common.RESTORE_ATTRIBUTES.length) {
        rule.match_properties = selectedAttrs;
      }

      this.emit("saved", app, JSON.stringify(rule));
      this.close();
    }
  },
);

/**
 * Interactive window title score & override tester dialog (#12).
 * Allows typing any arbitrary wm_class or quick-picking from known apps.
 */
export const TitleScoreTestDialog = GObject.registerClass(
  { GTypeName: "SAMTitleScoreTestDialog" },
  class TitleScoreTestDialog extends Adw.Window {
    _init({ transient_for, settings } = {}) {
      super._init({
        modal: true,
        transient_for,
        title: "Test Window Title Score",
        default_width: 640,
        default_height: 540,
        destroy_with_parent: true,
      });

      this._settings = settings;
      const root = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
      this.set_content(root);

      const header = new Adw.HeaderBar();
      const closeBtn = new Gtk.Button({ label: "Close" });
      closeBtn.connect("clicked", () => this.close());
      header.pack_end(closeBtn);
      root.append(header);

      const content = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 10,
        margin_top: 14,
        margin_bottom: 14,
        margin_start: 16,
        margin_end: 16,
      });
      root.append(content);

      // Freeform wm_class entry + quick-pick dropdown from known apps
      const knownApps = this._collectKnownApps();
      const appRow = new Gtk.Box({ spacing: 8 });
      this._appEntry = new Gtk.Entry({
        placeholder_text: "Enter any wm_class (e.g. code, firefox, google-chrome)",
        text: knownApps[0] || "",
        hexpand: true,
      });
      appRow.append(this._appEntry);

      if (knownApps.length > 0) {
        const picker = new Gtk.ComboBoxText();
        picker.append("", "Known apps...");
        for (const a of knownApps) picker.append(a, a);
        picker.set_active_id("");
        picker.connect("changed", () => {
          const id = picker.get_active_id();
          if (id) {
            this._appEntry.set_text(id);
            picker.set_active_id("");
          }
        });
        appRow.append(picker);
      }
      content.append(new Gtk.Label({ label: "Application (wm_class)", halign: Gtk.Align.START, css_classes: ["heading"] }));
      content.append(appRow);

      content.append(new Gtk.Label({ label: "Candidate Window Title", halign: Gtk.Align.START, css_classes: ["heading"] }));
      this._titleEntry = new Gtk.Entry({
        placeholder_text: "Type a window title to test matching...",
        hexpand: true,
      });
      content.append(this._titleEntry);

      const threshBox = new Gtk.Box({ spacing: 10 });
      const initialThresh = settings.get_double(Common.SETTINGS_KEY_MATCH_THRESHOLD);
      this._threshAdj = new Gtk.Adjustment({
        lower: 0, upper: 1, step_increment: 0.01, page_increment: 0.05,
        value: initialThresh,
      });
      this._threshScale = new Gtk.Scale({
        orientation: Gtk.Orientation.HORIZONTAL,
        adjustment: this._threshAdj,
        digits: 2,
        draw_value: true,
        hexpand: true,
      });
      threshBox.append(new Gtk.Label({ label: "Threshold:" }));
      threshBox.append(this._threshScale);
      content.append(threshBox);

      this._summaryLabel = new Gtk.Label({
        halign: Gtk.Align.START,
        wrap: true,
        margin_top: 4,
        margin_bottom: 4,
      });
      content.append(this._summaryLabel);

      const scroll = new Gtk.ScrolledWindow({
        hscrollbar_policy: Gtk.PolicyType.NEVER,
        vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
        hexpand: true,
        vexpand: true,
      });
      this._resultsList = new Gtk.ListBox({
        selection_mode: Gtk.SelectionMode.NONE,
        css_classes: ["boxed-list"],
      });
      scroll.set_child(this._resultsList);
      content.append(scroll);

      this._appEntry.connect("changed", () => this._recompute());
      this._titleEntry.connect("changed", () => this._recompute());
      this._threshAdj.connect("value-changed", () => this._recompute());
      this._recompute();
    }

    _collectKnownApps() {
      const apps = new Set();
      try {
        const saved = JSON.parse(this._settings.get_string(Common.SETTINGS_KEY_SAVED_WINDOWS) || "[]");
        if (Array.isArray(saved)) {
          for (const sw of saved) if (sw.props?.wm_class) apps.add(sw.props.wm_class);
        }
      } catch (_e) {}
      const overrides = Common.parseOverrides(this._settings.get_string(Common.SETTINGS_KEY_OVERRIDES));
      for (const k of Object.keys(overrides)) apps.add(k);
      return Array.from(apps).sort();
    }

    _recompute() {
      const wmClass = this._appEntry.get_text().trim();
      const title = this._titleEntry.get_text();
      const threshold = Math.round(this._threshAdj.get_value() * 100) / 100;

      let saved = [];
      try {
        const raw = JSON.parse(this._settings.get_string(Common.SETTINGS_KEY_SAVED_WINDOWS) || "[]");
        if (Array.isArray(raw)) saved = raw;
      } catch (_e) {}

      const overrides = Common.parseOverrides(this._settings.get_string(Common.SETTINGS_KEY_OVERRIDES));
      const syncMode = this._settings.get_enum(Common.SETTINGS_KEY_SYNC_MODE);
      const res = Common.scoreTitleAgainstSaved(wmClass, title, saved, overrides, syncMode, threshold);

      if (res.matchedRule) {
        const pat = res.matchedRule.title_regex || res.matchedRule.title || "ANY";
        const kind = res.matchedRule.title_regex || res.matchedRule.match_type === "regex"
          ? "regex"
          : res.matchedRule.title
            ? "exact"
            : "app-wide";
        const rThr = res.ruleThreshold !== undefined ? ` (rule threshold ${res.ruleThreshold.toFixed(2)})` : "";
        this._summaryLabel.set_label(
          `Matched override: [${kind}] "${pat}" -> ${res.effectiveAction}${rThr}`,
        );
      } else {
        this._summaryLabel.set_label(
          `No override matched -> default action: ${res.effectiveAction}`,
        );
      }

      let child = this._resultsList.get_first_child();
      while (child) {
        const next = child.get_next_sibling();
        this._resultsList.remove(child);
        child = next;
      }

      if (res.candidates.length === 0) {
        this._resultsList.append(new Adw.ActionRow({
          title: wmClass ? `No saved windows for "${wmClass}"` : "Enter a wm_class above",
        }));
        return;
      }

      for (const c of res.candidates) {
        const row = new Adw.ActionRow({
          title: GLib.markup_escape_text(c.title || "(empty title)", -1),
          subtitle: c.occupied ? "Live window" : "Saved (closed)",
        });
        const scoreLbl = new Gtk.Label({
          label: `${c.score.toFixed(2)}  ${c.matches ? "MATCH" : "BELOW"}`,
          valign: Gtk.Align.CENTER,
          ellipsize: Pango.EllipsizeMode.NONE,
          css_classes: [c.matches ? "success" : "dim-label"],
        });
        row.add_suffix(scoreLbl);
        this._resultsList.append(row);
      }
    }
  },
);

function formatMaximizedState(val) {
  if (val === 3) return "Full";
  if (val === 2) return "Vertical (tiled)";
  if (val === 1) return "Horizontal";
  return "No";
}

function formatSeenTime(seenMs) {
  if (!seenMs) return "Unknown";
  try {
    return new Date(seenMs).toLocaleString();
  } catch (_e) {
    return String(seenMs);
  }
}

/**
 * Inspector dialog showing all saved details and per-monitor layouts for a window.
 */
export const SavedWindowDetailsDialog = GObject.registerClass(
  { GTypeName: "SAMSavedWindowDetailsDialog" },
  class SavedWindowDetailsDialog extends Adw.Window {
    _init({ transient_for, entry } = {}) {
      const props = entry?.props || {};
      super._init({
        modal: true,
        transient_for,
        title: `Saved Window Details`,
        default_width: 560,
        default_height: 540,
        destroy_with_parent: true,
      });

      const root = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
      this.set_content(root);

      const header = new Adw.HeaderBar();
      root.append(header);

      const scroll = new Gtk.ScrolledWindow({
        hscrollbar_policy: Gtk.PolicyType.NEVER,
        vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
        hexpand: true,
        vexpand: true,
      });
      root.append(scroll);

      const body = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 16,
        margin_top: 16,
        margin_bottom: 16,
        margin_start: 16,
        margin_end: 16,
      });
      scroll.set_child(body);

      const idGroup = new Adw.PreferencesGroup({ title: "Window Identity" });
      idGroup.add(this._detailRow("Application (wm_class)", props.wm_class || "-"));
      idGroup.add(this._detailRow("Title", props.title || "(untitled)"));
      idGroup.add(this._detailRow(
        "Status",
        entry?.occupied ? `Live (window id ${entry.occupied})` : "Closed (unoccupied)",
      ));
      idGroup.add(this._detailRow("Last Seen", formatSeenTime(entry?.seen)));
      const prefs = Array.isArray(props.connectorPreference) && props.connectorPreference.length > 0
        ? props.connectorPreference.join(" > ")
        : "None";
      idGroup.add(this._detailRow("Monitor Preference (LIFO)", prefs));
      body.append(idGroup);

      const configs = Array.isArray(props.configs) ? props.configs : [];
      if (configs.length === 0) {
        const emptyGroup = new Adw.PreferencesGroup({ title: "Saved Layouts" });
        emptyGroup.add(this._detailRow("Layouts", "No per-monitor configs recorded"));
        body.append(emptyGroup);
      } else {
        for (const cfg of configs) {
          const group = new Adw.PreferencesGroup({
            title: `Monitor: ${cfg.connector || "unknown"}`,
          });
          const wsStr = cfg.workspace !== undefined
            ? `Workspace ${cfg.workspace + 1} (index ${cfg.workspace})`
            : "-";
          group.add(this._detailRow("Workspace", wsStr));

          const r = cfg.relative_rect;
          const rectStr = r
            ? `(${r.x}, ${r.y})  ${r.width} x ${r.height} (relative to monitor)`
            : "-";
          group.add(this._detailRow("Position & Size", rectStr));

          const flags = [];
          if (cfg.maximized) flags.push(`Maximized: ${formatMaximizedState(cfg.maximized)}`);
          if (cfg.minimized) flags.push("Minimized");
          if (cfg.fullscreen) flags.push("Fullscreen");
          if (cfg.above) flags.push("Always on Top");
          group.add(this._detailRow("Window State", flags.length ? flags.join(", ") : "Normal"));
          body.append(group);
        }
      }
    }

    _detailRow(title, value) {
      return new Adw.ActionRow({
        title: GLib.markup_escape_text(title, -1),
        subtitle: GLib.markup_escape_text(String(value), -1),
        subtitle_selectable: true,
      });
    }
  },
);
