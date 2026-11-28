// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {TuningMenu} from './tuningMenu.js';
import {sendCommand} from './socket.js';

const STATES = {
    idle: ['audio-input-microphone-symbolic', 'Настройки диктовки GigaType', 'idle'],
    recording: ['audio-input-microphone-symbolic', 'Идёт диктовка — F9 завершить', 'recording'],
    transcribing: ['audio-input-microphone-symbolic', 'Распознавание речи', 'processing'],
    offline: ['microphone-disabled-symbolic', 'Служба GigaType недоступна', 'offline'],
};

export default class GigaTypeStatus extends Extension {
    enable() {
        const run = {active: true, polling: false, cancel: null, state: null};
        this._run = run;
        this._indicator = new PanelMenu.Button(0.0, 'GigaType');
        this._box = new St.BoxLayout({style_class: 'gigatype-status'});
        this._icon = new St.Icon({style_class: 'system-status-icon'});
        this._box.add_child(this._icon);
        this._indicator.add_child(this._box);
        this._settingsMenu = new TuningMenu(this._indicator.menu);
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, 'right');
        this._display(run, 'offline');
        this._poll(run);
        run.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this._poll(run);
            return GLib.SOURCE_CONTINUE;
        });
    }

    _display(run, state) {
        if (!run.active || run.state === state)
            return;
        run.state = state;
        const [icon, description, style] = STATES[state];
        this._icon.icon_name = icon;
        this._indicator.accessible_name = description;
        // Don't take focus away from the text field during dictation.
        const canOpen = state !== 'recording' && state !== 'transcribing';
        if (!canOpen)
            this._indicator.menu.close();
        this._indicator.reactive = canOpen;
        this._indicator.can_focus = canOpen;
        this._settingsMenu.setAvailable(state === 'idle');
        this._box.set_style_class_name(`gigatype-status gigatype-${style}`);
    }

    async _poll(run) {
        if (!run.active || run.polling)
            return;
        run.polling = true;
        const cancellable = new Gio.Cancellable();
        run.cancel = cancellable;
        try {
            const response = await sendCommand('status', cancellable);
            const state = response.trim().split(/\s+/)[0];
            this._display(run, Object.hasOwn(STATES, state) ? state : 'offline');
        } catch (_error) {
            this._display(run, 'offline');
        } finally {
            run.cancel = null;
            run.polling = false;
        }
    }

    disable() {
        const run = this._run;
        if (run) {
            run.active = false;
            if (run.timer)
                GLib.Source.remove(run.timer);
            run.cancel?.cancel();
        }
        this._settingsMenu?.destroy();
        this._settingsMenu = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._box = null;
        this._icon = null;
        this._run = null;
    }
}
