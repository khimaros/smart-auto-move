"use strict";

import GObject from "gi://GObject";
import St from "gi://St";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import * as PanelMenu from "resource:///org/gnome/shell/ui/panelMenu.js";
import * as PopupMenu from "resource:///org/gnome/shell/ui/popupMenu.js";
import {
  SETTINGS_KEY_FREEZE_SAVES,
  SETTINGS_KEY_SAVED_WINDOWS,
  SETTINGS_KEY_SYNC_MODE,
  getActionId,
} from "../common.js";

const INDICATOR_ICON_NAME = "view-grid-symbolic";

export const SmartAutoMoveIndicator = GObject.registerClass(
  class SmartAutoMoveIndicator extends PanelMenu.Button {
    _init(extension, settings) {
      super._init(0.0, "Smart Auto Move", false);
      this._extension = extension;
      this._settings = settings;
      this._settingsSignalIds = [];

      const icon = new St.Icon({
        icon_name: INDICATOR_ICON_NAME,
        style_class: "system-status-icon",
      });
      this.add_child(icon);

      this._statusItem = new PopupMenu.PopupMenuItem("", { reactive: false });
      this.menu.addMenuItem(this._statusItem);
      this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

      this._freezeItem = new PopupMenu.PopupSwitchMenuItem(
        "Freeze Saves",
        this._settings.get_boolean(SETTINGS_KEY_FREEZE_SAVES),
      );
      this._freezeItem.connect("toggled", (_item, state) => {
        if (this._settings.get_boolean(SETTINGS_KEY_FREEZE_SAVES) !== state) {
          this._settings.set_boolean(SETTINGS_KEY_FREEZE_SAVES, state);
        }
      });
      this.menu.addMenuItem(this._freezeItem);

      const cleanupItem = new PopupMenu.PopupMenuItem("Forget Closed Windows");
      cleanupItem.connect("activate", () => this._cleanupNonOccupied());
      this.menu.addMenuItem(cleanupItem);

      this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

      const prefsItem = new PopupMenu.PopupMenuItem("Preferences");
      prefsItem.connect("activate", () => this._extension.openPreferences());
      this.menu.addMenuItem(prefsItem);

      this._menuOpenId = this.menu.connect("open-state-changed", (_menu, isOpen) => {
        if (isOpen) this._refreshStatus();
      });

      this._settingsSignalIds.push(
        this._settings.connect(`changed::${SETTINGS_KEY_FREEZE_SAVES}`, () => {
          this._freezeItem.setToggleState(
            this._settings.get_boolean(SETTINGS_KEY_FREEZE_SAVES),
          );
          this._refreshStatus();
        }),
      );

      this._refreshStatus();
    }

    _refreshStatus() {
      const stats = this._extension._helper?.getStats();
      const tracked = stats ? stats.occupiedWindows : 0;
      const mode = getActionId(this._settings.get_enum(SETTINGS_KEY_SYNC_MODE));
      const frozen = this._settings.get_boolean(SETTINGS_KEY_FREEZE_SAVES)
        ? " (frozen)"
        : "";
      this._statusItem.label.text = `Tracking ${tracked} windows | ${mode}${frozen}`;
    }

    _cleanupNonOccupied() {
      this._extension._helper?.refreshWindowState();
      try {
        const raw = this._settings.get_string(SETTINGS_KEY_SAVED_WINDOWS) || "[]";
        const data = JSON.parse(raw);
        if (Array.isArray(data)) {
          const kept = data.filter((sw) => sw.occupied);
          this._settings.set_string(SETTINGS_KEY_SAVED_WINDOWS, JSON.stringify(kept));
        }
      } catch (_e) {
        // ignore malformed saved-windows state
      }
      this._refreshStatus();
    }

    destroy() {
      for (const id of this._settingsSignalIds) {
        this._settings.disconnect(id);
      }
      this._settingsSignalIds = [];
      if (this._menuOpenId && this.menu) {
        this.menu.disconnect(this._menuOpenId);
        this._menuOpenId = null;
      }
      this._extension = null;
      this._settings = null;
      super.destroy();
    }
  },
);

export function addPanelIndicator(extension, settings) {
  const indicator = new SmartAutoMoveIndicator(extension, settings);
  Main.panel.addToStatusArea(extension.uuid, indicator);
  return indicator;
}
