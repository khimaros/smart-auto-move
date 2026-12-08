"use strict";

import GObject from "gi://GObject";
import Adw from "gi://Adw";
import Gdk from "gi://Gdk";
import Gtk from "gi://Gtk";
import Gio from "gi://Gio";
import GLib from "gi://GLib";
import Pango from "gi://Pango";

import { ExtensionPreferences } from "resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js";
import * as Common from "./common.js";
import { debug, setDebugEnabled } from "./lib/utils.js";
import {
  ApplicationChooserDialog,
  WindowChooserDialog,
  RuleEditorDialog,
  TitleScoreTestDialog,
  SavedWindowDetailsDialog,
  createDbusProxy,
} from "./prefs/dialogs.js";

const DEFAULT_PREFS_WIDTH = 1040;
const DEFAULT_PREFS_HEIGHT = 700;
const GENERAL_CLAMP_MAX_SIZE = 920;
const WIDE_CLAMP_MAX_SIZE = 2400;
const WIDE_CLAMP_TIGHTENING = 1800;
const DND_CSS = `
.sam-drop-target {
  box-shadow: inset 0 2px 0 @accent_color;
}
`;

function makeStringContentProvider(text) {
  const value = new GObject.Value();
  value.init(GObject.TYPE_STRING);
  value.set_string(text);
  return Gdk.ContentProvider.new_for_value(value);
}

function getRowWidget(cellChild) {
  // Gtk.ColumnView hierarchy: rowWidget -> cellWidget -> cellChild
  return cellChild.get_parent()?.get_parent() || cellChild;
}

const SavedWindowItem = GObject.registerClass(
  { GTypeName: "SAMSavedWindowItem" },
  class SavedWindowItem extends GObject.Object {
    constructor(data) {
      super();
      this.data = data;
    }
  },
);

const OverrideRuleItem = GObject.registerClass(
  { GTypeName: "SAMOverrideRuleItem" },
  class OverrideRuleItem extends GObject.Object {
    constructor(data) {
      super();
      this.data = data;
    }
  },
);

function disconnectCellSignals(widget) {
  if (!widget?._signals) return;
  for (const [obj, id] of widget._signals) {
    obj.disconnect(id);
  }
  widget._signals = [];
}

function widenPreferencesPage(page, maxSize = WIDE_CLAMP_MAX_SIZE, tightening = WIDE_CLAMP_TIGHTENING) {
  const queue = [page];
  while (queue.length > 0) {
    const node = queue.shift();
    if (node instanceof Adw.Clamp) {
      node.set_maximum_size(maxSize);
      node.set_tightening_threshold(tightening);
      return;
    }
    let child = node.get_first_child();
    while (child) {
      queue.push(child);
      child = child.get_next_sibling();
    }
  }
}

function formatPlacement(props) {
  const cfgs = props?.configs;
  if (!Array.isArray(cfgs) || cfgs.length === 0) return "-";
  const cfg = cfgs[0];
  const conn = cfg.connector || "?";
  const ws = cfg.workspace !== undefined ? `WS ${cfg.workspace + 1}` : "";
  const top = cfg.above ? " [top]" : "";
  return `${conn} ${ws}${top}`.trim();
}

export default class SAMPreferences extends ExtensionPreferences {
  fillPreferencesWindow(window) {
    const settings = this.getSettings();
    setDebugEnabled(settings.get_boolean(Common.SETTINGS_KEY_DEBUG_LOGGING));
    window.set_default_size(DEFAULT_PREFS_WIDTH, DEFAULT_PREFS_HEIGHT);

    const display = Gdk.Display.get_default();
    const cssProvider = new Gtk.CssProvider();
    cssProvider.load_from_string(DND_CSS);
    Gtk.StyleContext.add_provider_for_display(
      display,
      cssProvider,
      Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION,
    );

    const builder = new Gtk.Builder();
    try {
      builder.add_from_file(this.uiFile);
    } catch (e) {
      debug("prefs", `Failed to load UI file: ${e.message}`, true);
      throw e;
    }

    const generalPage = builder.get_object("general-page");
    const savedPage = builder.get_object("saved-windows-page");
    const overridesPage = builder.get_object("overrides-page");

    window.add(generalPage);
    window.add(savedPage);
    window.add(overridesPage);

    widenPreferencesPage(generalPage, GENERAL_CLAMP_MAX_SIZE, GENERAL_CLAMP_MAX_SIZE);
    widenPreferencesPage(savedPage);
    widenPreferencesPage(overridesPage);

    this._signalHandlers = { overrides: null, savedWindows: null };
    this._cleanupTimeoutId = null;
    this._saveIdleId = null;

    // GENERAL
    Common.SETTINGS_CONFIG.forEach((c) => {
      if (!c.widgetId) return;
      const widget = builder.get_object(c.widgetId);
      if (!widget) {
        debug("prefs", `Widget '${c.widgetId}' not found in UI file`, true);
        return;
      }
      settings.bind(c.key, widget, c.property, Gio.SettingsBindFlags.DEFAULT);
    });

    // SAVED WINDOWS (#19, #37)
    this._setupSavedWindowsPage(builder, settings, window);

    // OVERRIDES (#7, #8, #11, #12, #19, #23, #37, #66, #72)
    this._setupOverridesPage(builder, settings, window);

    window.connect("close-request", () => {
      if (this._cleanupTimeoutId) {
        GLib.Source.remove(this._cleanupTimeoutId);
        this._cleanupTimeoutId = null;
      }
      if (this._saveIdleId) {
        GLib.Source.remove(this._saveIdleId);
        this._saveIdleId = null;
      }
      if (this._signalHandlers.savedWindows) {
        settings.disconnect(this._signalHandlers.savedWindows);
        this._signalHandlers.savedWindows = null;
      }
      if (this._signalHandlers.overrides) {
        settings.disconnect(this._signalHandlers.overrides);
        this._signalHandlers.overrides = null;
      }
      Gtk.StyleContext.remove_provider_for_display(display, cssProvider);
      return false;
    });
  }

  _setupSavedWindowsPage(builder, settings, window) {
    const cleanupBtn = builder.get_object("saved-windows-cleanup-button");
    const filterEntry = builder.get_object("saved-windows-filter-entry");
    const scrolled = builder.get_object("saved-windows-scrolled");

    this._savedStore = new Gio.ListStore({ item_type: SavedWindowItem.$gtype });
    const filter = new Gtk.CustomFilter();
    filter.set_filter_func((item) => {
      const q = filterEntry.get_text().toLowerCase().trim();
      if (!q) return true;
      return item.data.searchText.includes(q);
    });
    const filterModel = new Gtk.FilterListModel({ model: this._savedStore, filter });
    const selection = new Gtk.NoSelection({ model: filterModel });

    const columnView = new Gtk.ColumnView({
      model: selection,
      single_click_activate: true,
      show_column_separators: true,
      show_row_separators: true,
      hexpand: true,
      vexpand: true,
    });

    columnView.append_column(this._makeTextColumn("Application", 200, false, (d) => d.wsh));
    columnView.append_column(this._makeTitleColumn("Window Title"));
    columnView.append_column(this._makeSavedActionsColumn(settings, window));

    columnView.connect("activate", (_view, pos) => {
      const item = filterModel.get_item(pos);
      if (!item?.data?.entry) return;
      const dialog = new SavedWindowDetailsDialog({
        transient_for: window.get_root(),
        entry: item.data.entry,
      });
      dialog.present();
    });

    scrolled.set_child(columnView);
    filterEntry.connect("search-changed", () => filter.changed(Gtk.FilterChange.DIFFERENT));
    cleanupBtn.connect("clicked", () => this._deleteNonOccupiedWindows(settings));

    this._reloadSavedWindows(settings);
    this._signalHandlers.savedWindows = settings.connect(
      `changed::${Common.SETTINGS_KEY_SAVED_WINDOWS}`,
      () => this._reloadSavedWindows(settings),
    );
  }

  _makeTextColumn(title, fixedWidth, expand, getter) {
    const factory = new Gtk.SignalListItemFactory();
    factory.connect("setup", (_f, item) => {
      item.set_child(new Gtk.Label({
        halign: Gtk.Align.START,
        ellipsize: Pango.EllipsizeMode.END,
        hexpand: true,
      }));
    });
    factory.connect("bind", (_f, item) => {
      const label = item.get_child();
      const text = getter(item.get_item().data) || "";
      label.set_label(text);
      label.set_tooltip_text(text);
    });
    return new Gtk.ColumnViewColumn({
      title,
      factory,
      resizable: true,
      expand,
      fixed_width: fixedWidth,
    });
  }

  _makeTitleColumn(title) {
    const factory = new Gtk.SignalListItemFactory();
    factory.connect("setup", (_f, item) => {
      item.set_child(new Gtk.Label({
        halign: Gtk.Align.START,
        ellipsize: Pango.EllipsizeMode.END,
        hexpand: true,
      }));
    });
    factory.connect("bind", (_f, item) => {
      const label = item.get_child();
      const d = item.get_item().data;
      label.set_label(d.title || "(untitled)");
      label.set_tooltip_text(d.title || "(untitled)");
      const attrs = Pango.AttrList.new();
      if (!d.occupied) attrs.insert(Pango.attr_strikethrough_new(true));
      label.set_attributes(attrs);
    });
    return new Gtk.ColumnViewColumn({
      title,
      factory,
      resizable: true,
      expand: true,
    });
  }

  _makeSavedActionsColumn(settings, window) {
    const factory = new Gtk.SignalListItemFactory();
    factory.connect("setup", (_f, item) => {
      const box = new Gtk.Box({ spacing: 4, valign: Gtk.Align.CENTER });
      const overrideBtn = new Gtk.Button({
        icon_name: "list-add-symbolic",
        tooltip_text: "Create override rule",
      });
      const delBtn = new Gtk.Button({
        icon_name: "user-trash-symbolic",
        tooltip_text: "Forget saved window",
      });
      box.append(overrideBtn);
      box.append(delBtn);
      box._overrideBtn = overrideBtn;
      box._delBtn = delBtn;
      box._signals = [];
      item.set_child(box);
    });
    factory.connect("bind", (_f, item) => {
      const box = item.get_child();
      disconnectCellSignals(box);
      const d = item.get_item().data;

      box._signals.push([
        box._overrideBtn,
        box._overrideBtn.connect("clicked", () => {
          const dialog = new RuleEditorDialog({
            transient_for: window.get_root(),
            appClass: d.wsh,
            rule: { title: d.title, action: "IGNORE" },
          });
          dialog.connect("saved", (_src, wsh, ruleJson) => {
            const rule = JSON.parse(ruleJson);
            this._addOverride(settings, wsh, rule, Boolean(rule.title));
          });
          dialog.present();
        }),
      ]);
      box._signals.push([
        box._delBtn,
        box._delBtn.connect("clicked", () => {
          this._deleteSavedWindowIndex(settings, d.rawIndex);
        }),
      ]);
    });
    factory.connect("unbind", (_f, item) => disconnectCellSignals(item.get_child()));

    return new Gtk.ColumnViewColumn({
      title: "Actions",
      factory,
      resizable: false,
      fixed_width: -1,
    });
  }

  _reloadSavedWindows(settings) {
    this._savedStore.remove_all();
    let raw = [];
    try {
      raw = JSON.parse(settings.get_string(Common.SETTINGS_KEY_SAVED_WINDOWS) || "[]");
    } catch (_e) {
      raw = [];
    }
    if (!Array.isArray(raw)) return;

    raw.forEach((entry, rawIndex) => {
      const props = entry?.props;
      if (!props?.wm_class) return;
      const placement = formatPlacement(props);
      this._savedStore.append(new SavedWindowItem({
        rawIndex,
        entry,
        wsh: props.wm_class,
        title: props.title || "",
        occupied: Boolean(entry.occupied),
        placement,
        searchText: `${props.wm_class} ${props.title || ""} ${placement}`.toLowerCase(),
      }));
    });
  }

  _deleteSavedWindowIndex(settings, rawIndex) {
    try {
      const raw = JSON.parse(settings.get_string(Common.SETTINGS_KEY_SAVED_WINDOWS) || "[]");
      if (!Array.isArray(raw) || rawIndex < 0 || rawIndex >= raw.length) return;
      raw.splice(rawIndex, 1);
      settings.set_string(Common.SETTINGS_KEY_SAVED_WINDOWS, JSON.stringify(raw));
    } catch (_e) {}
  }

  _deleteNonOccupiedWindows(settings) {
    const doCleanup = () => {
      try {
        let data = JSON.parse(settings.get_string(Common.SETTINGS_KEY_SAVED_WINDOWS) || "[]");
        if (Array.isArray(data)) {
          data = data.filter((sw) => sw.occupied);
        } else {
          Common.deleteNonOccupiedWindows(data);
        }
        settings.set_string(Common.SETTINGS_KEY_SAVED_WINDOWS, JSON.stringify(data));
      } catch (_e) {}
    };

    const dbus = createDbusProxy();
    dbus.RefreshFromCurrentActorsRemote((_res, err) => {
      if (err) {
        doCleanup();
        return;
      }
      if (this._cleanupTimeoutId) {
        GLib.Source.remove(this._cleanupTimeoutId);
        this._cleanupTimeoutId = null;
      }
      this._cleanupTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
        this._cleanupTimeoutId = null;
        doCleanup();
        return GLib.SOURCE_REMOVE;
      });
    });
  }

  _attachOverrideDropTarget(widget, settings) {
    const dropTarget = Gtk.DropTarget.new(GObject.TYPE_STRING, Gdk.DragAction.MOVE);
    dropTarget.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
    widget.add_controller(dropTarget);
    widget._dropTarget = dropTarget;
    if (!widget._signals) widget._signals = [];
  }

  _bindOverrideDropTarget(widget, settings, d) {
    if (!widget._dropTarget) return;
    const clearHighlight = () => getRowWidget(widget)?.remove_css_class("sam-drop-target");
    widget._signals.push([
      widget._dropTarget,
      widget._dropTarget.connect("enter", () => {
        getRowWidget(widget)?.add_css_class("sam-drop-target");
        return Gdk.DragAction.MOVE;
      }),
    ]);
    widget._signals.push([
      widget._dropTarget,
      widget._dropTarget.connect("leave", () => clearHighlight()),
    ]);
    widget._signals.push([
      widget._dropTarget,
      widget._dropTarget.connect("drop", (_target, value) => {
        clearHighlight();
        return this._handleRuleDrop(settings, value, d.wsh, d.ruleIndex);
      }),
    ]);
  }

  _makeOverrideTextColumn(title, fixedWidth, expand, getter, settings) {
    const factory = new Gtk.SignalListItemFactory();
    factory.connect("setup", (_f, item) => {
      const label = new Gtk.Label({
        halign: Gtk.Align.START,
        ellipsize: Pango.EllipsizeMode.END,
        hexpand: true,
        vexpand: true,
      });
      this._attachOverrideDropTarget(label, settings);
      item.set_child(label);
    });
    factory.connect("bind", (_f, item) => {
      const label = item.get_child();
      disconnectCellSignals(label);
      const d = item.get_item().data;
      const text = getter(d) || "";
      label.set_label(text);
      label.set_tooltip_text(text);
      this._bindOverrideDropTarget(label, settings, d);
    });
    factory.connect("unbind", (_f, item) => disconnectCellSignals(item.get_child()));
    return new Gtk.ColumnViewColumn({
      title,
      factory,
      resizable: true,
      expand,
      fixed_width: fixedWidth,
    });
  }

  _setupOverridesPage(builder, settings, window) {
    const addAppBtn = builder.get_object("overrides-add-application-button");
    const addWinBtn = builder.get_object("overrides-add-window-button");
    const addManualBtn = builder.get_object("overrides-add-manual-button");
    const testScoreBtn = builder.get_object("overrides-test-score-button");
    const scrolled = builder.get_object("overrides-scrolled");

    addAppBtn.connect("clicked", () => {
      const dialog = new ApplicationChooserDialog({ transient_for: window.get_root() });
      dialog.connect("response", (_src, appId) => {
        if (!appId) return;
        const wsh = appId.endsWith(".desktop") ? appId.slice(0, -".desktop".length) : appId;
        const thr = settings.get_double(Common.SETTINGS_KEY_MATCH_THRESHOLD);
        this._addOverride(settings, wsh, { action: "IGNORE", threshold: thr }, false);
      });
      dialog.present();
    });

    addWinBtn.connect("clicked", () => {
      const dialog = new WindowChooserDialog({ transient_for: window.get_root() });
      dialog.connect("response", (_src, wsh, title) => {
        if (wsh && title) {
          this._addOverride(settings, wsh, { title, action: "IGNORE" }, true);
        }
      });
      dialog.present();
    });

    addManualBtn.connect("clicked", () => {
      const dialog = new RuleEditorDialog({ transient_for: window.get_root() });
      dialog.connect("saved", (_src, wsh, ruleJson) => {
        const rule = JSON.parse(ruleJson);
        this._addOverride(settings, wsh, rule, Boolean(rule.title));
      });
      dialog.present();
    });

    testScoreBtn.connect("clicked", () => {
      const dialog = new TitleScoreTestDialog({
        transient_for: window.get_root(),
        settings,
      });
      dialog.present();
    });

    this._overridesStore = new Gio.ListStore({ item_type: OverrideRuleItem.$gtype });
    const selection = new Gtk.NoSelection({ model: this._overridesStore });
    const columnView = new Gtk.ColumnView({
      model: selection,
      show_column_separators: true,
      show_row_separators: true,
      hexpand: true,
      vexpand: true,
    });

    columnView.append_column(this._makeOrderColumn(settings));
    columnView.append_column(this._makeOverrideTextColumn("Application", 160, false, (d) => d.wsh, settings));
    columnView.append_column(this._makeOverrideTextColumn("Title / Pattern", -1, true, (d) => d.patternLabel, settings));
    columnView.append_column(this._makeOverrideTextColumn("Match", -1, false, (d) => d.matchLabel, settings));
    columnView.append_column(this._makeThresholdColumn(settings));
    columnView.append_column(this._makeActionColumn(settings));
    columnView.append_column(this._makeOverrideTextColumn("Options", 120, false, (d) => d.optionsSummary, settings));
    columnView.append_column(this._makeOverrideControlsColumn(settings, window));

    scrolled.set_child(columnView);

    this._reloadOverrides(settings);
    this._signalHandlers.overrides = settings.connect(
      `changed::${Common.SETTINGS_KEY_OVERRIDES}`,
      () => this._reloadOverrides(settings),
    );
  }

  _makeOrderColumn(settings) {
    const factory = new Gtk.SignalListItemFactory();
    factory.connect("setup", (_f, item) => {
      const box = new Gtk.Box({
        halign: Gtk.Align.FILL,
        valign: Gtk.Align.FILL,
        hexpand: true,
        vexpand: true,
      });
      box.set_cursor_from_name("grab");
      const handle = new Gtk.Image({
        icon_name: "list-drag-handle-symbolic",
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
        hexpand: true,
        vexpand: true,
        tooltip_text: "Drag to reorder rules or applications",
      });
      const dragSource = new Gtk.DragSource({ actions: Gdk.DragAction.MOVE });
      dragSource.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
      box.add_controller(dragSource);
      this._attachOverrideDropTarget(box, settings);

      box.append(handle);
      box._dragSource = dragSource;
      box._signals = [];
      item.set_child(box);
    });
    factory.connect("bind", (_f, item) => {
      const box = item.get_child();
      disconnectCellSignals(box);
      const d = item.get_item().data;

      box._signals.push([
        box._dragSource,
        box._dragSource.connect("prepare", () => {
          return makeStringContentProvider(`${d.wsh}\n${d.ruleIndex}`);
        }),
      ]);
      box._signals.push([
        box._dragSource,
        box._dragSource.connect("drag-begin", (src) => {
          const row = getRowWidget(box);
          src.set_icon(Gtk.WidgetPaintable.new(row), 16, 16);
        }),
      ]);
      this._bindOverrideDropTarget(box, settings, d);
    });
    factory.connect("unbind", (_f, item) => disconnectCellSignals(item.get_child()));

    return new Gtk.ColumnViewColumn({
      title: "",
      factory,
      resizable: false,
      fixed_width: 40,
    });
  }

  _makeThresholdColumn(settings) {
    const factory = new Gtk.SignalListItemFactory();
    factory.connect("setup", (_f, item) => {
      const spin = new Gtk.SpinButton({
        adjustment: new Gtk.Adjustment({
          lower: 0, upper: 1, step_increment: 0.05, page_increment: 0.1,
        }),
        digits: 2,
        numeric: true,
      });
      this._attachOverrideDropTarget(spin, settings);
      item.set_child(spin);
    });
    factory.connect("bind", (_f, item) => {
      const spin = item.get_child();
      disconnectCellSignals(spin);
      const d = item.get_item().data;
      spin.set_value(d.rule.threshold ?? 0);
      this._bindOverrideDropTarget(spin, settings, d);
      spin._signals.push([
        spin,
        spin.connect("value-changed", (s) => {
          const val = s.get_value();
          const thr = val <= 0.01 ? undefined : Math.round(val * 100) / 100;
          this._mutateOverrideRule(settings, d.wsh, d.ruleIndex, (r) => {
            if (thr === undefined) delete r.threshold;
            else r.threshold = thr;
          }, true);
        }),
      ]);
    });
    factory.connect("unbind", (_f, item) => disconnectCellSignals(item.get_child()));

    return new Gtk.ColumnViewColumn({
      title: "Threshold",
      factory,
      resizable: true,
      fixed_width: -1,
    });
  }

  _makeActionColumn(settings) {
    const factory = new Gtk.SignalListItemFactory();
    factory.connect("setup", (_f, item) => {
      const combo = new Gtk.ComboBoxText();
      combo.append("IGNORE", "IGNORE");
      combo.append("RESTORE", "RESTORE");
      combo.append("DEFAULT", "DEFAULT");
      this._attachOverrideDropTarget(combo, settings);
      item.set_child(combo);
    });
    factory.connect("bind", (_f, item) => {
      const combo = item.get_child();
      disconnectCellSignals(combo);
      const d = item.get_item().data;
      combo.set_active_id(Common.getActionId(d.rule.action));
      this._bindOverrideDropTarget(combo, settings, d);
      combo._signals.push([
        combo,
        combo.connect("changed", (c) => {
          const id = c.get_active_id();
          this._mutateOverrideRule(settings, d.wsh, d.ruleIndex, (r) => {
            if (id === "IGNORE" || id === "RESTORE") r.action = id;
            else delete r.action;
          }, true);
        }),
      ]);
    });
    factory.connect("unbind", (_f, item) => disconnectCellSignals(item.get_child()));

    return new Gtk.ColumnViewColumn({
      title: "Action",
      factory,
      resizable: true,
      fixed_width: -1,
    });
  }

  _makeOverrideControlsColumn(settings, window) {
    const factory = new Gtk.SignalListItemFactory();
    factory.connect("setup", (_f, item) => {
      const box = new Gtk.Box({ spacing: 4, valign: Gtk.Align.CENTER });
      const editBtn = new Gtk.Button({
        icon_name: "document-edit-symbolic",
        tooltip_text: "Edit override rule",
      });
      const delBtn = new Gtk.Button({
        icon_name: "user-trash-symbolic",
        tooltip_text: "Delete override rule",
      });
      box.append(editBtn);
      box.append(delBtn);
      box._editBtn = editBtn;
      box._delBtn = delBtn;
      this._attachOverrideDropTarget(box, settings);
      item.set_child(box);
    });
    factory.connect("bind", (_f, item) => {
      const box = item.get_child();
      disconnectCellSignals(box);
      const d = item.get_item().data;
      this._bindOverrideDropTarget(box, settings, d);

      box._signals.push([
        box._editBtn,
        box._editBtn.connect("clicked", () => {
          const dialog = new RuleEditorDialog({
            transient_for: window.get_root(),
            appClass: d.wsh,
            rule: d.rule,
            lockApp: true,
          });
          dialog.connect("saved", (_src, wsh, ruleJson) => {
            this._replaceOverrideRule(settings, wsh, d.ruleIndex, JSON.parse(ruleJson));
          });
          dialog.present();
        }),
      ]);
      box._signals.push([
        box._delBtn,
        box._delBtn.connect("clicked", () => {
          this._deleteOverrideRule(settings, d.wsh, d.ruleIndex);
        }),
      ]);
    });
    factory.connect("unbind", (_f, item) => disconnectCellSignals(item.get_child()));

    return new Gtk.ColumnViewColumn({
      title: "Controls",
      factory,
      resizable: false,
      fixed_width: -1,
    });
  }

  _reloadOverrides(settings) {
    this._overridesStore.remove_all();
    const overrides = Common.parseOverrides(
      settings.get_string(Common.SETTINGS_KEY_OVERRIDES),
    );
    Object.keys(overrides).forEach((wsh) => {
      const rules = overrides[wsh];
      rules.forEach((rule, ruleIndex) => {
        const pattern = rule.title_regex || rule.title || "";
        const matchLabel = rule.title_regex || (rule.match_type === "regex" && pattern)
          ? "Regex"
          : pattern
            ? "Exact"
            : "Any";
        this._overridesStore.append(new OverrideRuleItem({
          wsh,
          ruleIndex,
          groupCount: rules.length,
          rule,
          patternLabel: pattern || "ANY",
          matchLabel,
          optionsSummary: Common.formatOverrideOptionsSummary(rule),
        }));
      });
    });
  }

  _saveOverrides(settings, overrides, suppressReload = false) {
    if (this._saveIdleId) {
      GLib.Source.remove(this._saveIdleId);
      this._saveIdleId = null;
    }
    this._saveIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
      this._saveIdleId = null;
      if (suppressReload && this._signalHandlers.overrides) {
        settings.block_signal_handler(this._signalHandlers.overrides);
      }
      settings.set_string(Common.SETTINGS_KEY_OVERRIDES, JSON.stringify(overrides));
      if (suppressReload && this._signalHandlers.overrides) {
        settings.unblock_signal_handler(this._signalHandlers.overrides);
      }
      return GLib.SOURCE_REMOVE;
    });
  }

  _addOverride(settings, wsh, rule, prepend) {
    const overrides = Common.parseOverrides(settings.get_string(Common.SETTINGS_KEY_OVERRIDES));
    if (!overrides[wsh]) overrides[wsh] = [];
    if (prepend) overrides[wsh].unshift(rule);
    else overrides[wsh].push(rule);
    this._saveOverrides(settings, overrides, false);
  }

  _mutateOverrideRule(settings, wsh, ruleIndex, mutator, suppressReload) {
    const overrides = Common.parseOverrides(settings.get_string(Common.SETTINGS_KEY_OVERRIDES));
    if (!overrides[wsh]?.[ruleIndex]) return;
    mutator(overrides[wsh][ruleIndex]);
    this._saveOverrides(settings, overrides, suppressReload);
  }

  _replaceOverrideRule(settings, wsh, ruleIndex, newRule) {
    const overrides = Common.parseOverrides(settings.get_string(Common.SETTINGS_KEY_OVERRIDES));
    if (!overrides[wsh]?.[ruleIndex]) return;
    overrides[wsh][ruleIndex] = newRule;
    this._saveOverrides(settings, overrides, false);
  }

  _deleteOverrideRule(settings, wsh, ruleIndex) {
    const overrides = Common.parseOverrides(settings.get_string(Common.SETTINGS_KEY_OVERRIDES));
    if (!overrides[wsh]) return;
    overrides[wsh].splice(ruleIndex, 1);
    if (overrides[wsh].length === 0) delete overrides[wsh];
    this._saveOverrides(settings, overrides, false);
  }

  _reorderOverride(settings, wsh, fromIndex, toIndex) {
    const overrides = Common.parseOverrides(settings.get_string(Common.SETTINGS_KEY_OVERRIDES));
    if (!Common.reorderOverrideRule(overrides, wsh, fromIndex, toIndex)) return;
    this._saveOverrides(settings, overrides, false);
  }

  _handleRuleDrop(settings, value, targetWsh, targetIndex) {
    if (typeof value !== "string") return false;
    const parts = value.split("\n");
    if (parts.length !== 2) return false;
    const [srcWsh, idxStr] = parts;
    const srcIndex = parseInt(idxStr, 10);
    if (Number.isNaN(srcIndex)) return false;

    const overrides = Common.parseOverrides(settings.get_string(Common.SETTINGS_KEY_OVERRIDES));
    if (srcWsh === targetWsh) {
      if (srcIndex === targetIndex) return false;
      if (!Common.reorderOverrideRule(overrides, srcWsh, srcIndex, targetIndex)) return false;
      this._saveOverrides(settings, overrides, false);
      return true;
    }

    const reordered = Common.reorderOverrideApp(overrides, srcWsh, targetWsh);
    if (!reordered) return false;
    this._saveOverrides(settings, reordered, false);
    return true;
  }

  get uiFile() {
    return `${this.path}/ui/prefs-gtk4.ui`;
  }
}
