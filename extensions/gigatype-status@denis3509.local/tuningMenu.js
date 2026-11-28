// SPDX-License-Identifier: MIT
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {sendCommand} from './socket.js';

const FIELDS = [
    {key: 'initial_ms', label: 'Первый черновик', hint: 'Минимум записанного звука', min: 300, max: 5000, step: 100, unit: ' мс'},
    {key: 'interval_ms', label: 'Интервал обновления', hint: 'Между попытками распознавания', min: 250, max: 5000, step: 50, unit: ' мс'},
    {key: 'confirmations', label: 'Подтверждения', hint: 'Сколько результатов должны совпасть', min: 1, max: 4, step: 1, unit: ''},
    {key: 'min_confidence', label: 'Порог уверенности', hint: 'Выше — меньше случайных слов', min: 0, max: 1, step: 0.05, unit: '%'},
    {key: 'pause_ms', label: 'Пауза до фиксации', hint: 'Тишина, после которой фраза готова', min: 300, max: 5000, step: 100, unit: ' мс'},
    {key: 'character_ms', label: 'Шаг анимации', hint: 'Задержка на символ, 0 — мгновенно', min: 0, max: 80, step: 2, unit: ' мс'},
];

export class TuningMenu {
    constructor(menu) {
        this._menu = menu;
        this._available = false;
        this._current = null;
        this._draft = null;
        this._defaults = null;
        this._request = null;
        this._rows = [];

        menu.box.add_style_class_name('gigatype-tuning-menu');
        const wrapper = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, hover: false, activate: false});
        wrapper.add_style_class_name('gigatype-tuning-wrapper');
        const content = new St.BoxLayout({vertical: true, style_class: 'gigatype-tuning-content'});
        wrapper.add_child(content);
        menu.addMenuItem(wrapper);

        content.add_child(new St.Label({text: 'GIGATYPE / ДИКТОВКА', style_class: 'gigatype-tuning-title'}));
        const presets = new St.BoxLayout({style_class: 'gigatype-tuning-actions'});
        this._fast = this._button('Быстрее', () => {
            this._draft = {...this._draft, initial_ms: 800, interval_ms: 350, confirmations: 2};
            this._changed();
        });
        this._reset = this._button('По умолчанию', () => {
            this._draft = {...this._defaults};
            this._changed();
        });
        presets.add_child(this._fast);
        presets.add_child(this._reset);
        content.add_child(presets);

        const scroll = new St.ScrollView({
            style_class: 'gigatype-tuning-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        const fields = new St.BoxLayout({vertical: true, style_class: 'gigatype-tuning-fields'});
        scroll.add_child(fields);
        for (const field of FIELDS)
            fields.add_child(this._buildRow(field));
        content.add_child(scroll);

        this._apply = this._button('Применить', () => this._save(), 'gigatype-tuning-apply');
        content.add_child(this._apply);
        this._footer = new St.Label({text: 'Изменения действуют со следующей диктовки.', style_class: 'gigatype-tuning-footer'});
        content.add_child(this._footer);
        this._openSignal = menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this._load();
        });
        this._render();
    }

    _button(label, callback, style = '') {
        const button = new St.Button({label, can_focus: true, style_class: `gigatype-tuning-button ${style}`});
        button.connect('clicked', callback);
        return button;
    }

    _buildRow(field) {
        const row = new St.BoxLayout({style_class: 'gigatype-tuning-row'});
        const labels = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'gigatype-tuning-labels'});
        labels.add_child(new St.Label({text: field.label, style_class: 'gigatype-tuning-field'}));
        labels.add_child(new St.Label({text: field.hint, style_class: 'gigatype-tuning-hint'}));
        row.add_child(labels);
        const controls = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
        const minus = this._button('−', () => this._adjust(field, -1), 'gigatype-tuning-step');
        const plus = this._button('+', () => this._adjust(field, 1), 'gigatype-tuning-step');
        minus.accessible_name = `Уменьшить: ${field.label}`;
        plus.accessible_name = `Увеличить: ${field.label}`;
        const value = new St.Label({style_class: 'gigatype-tuning-value', y_align: Clutter.ActorAlign.CENTER});
        controls.add_child(minus);
        controls.add_child(value);
        controls.add_child(plus);
        row.add_child(controls);
        this._rows.push({field, value, minus, plus});
        return row;
    }

    _adjust(field, direction) {
        const value = this._draft[field.key] + direction * field.step;
        this._draft[field.key] = Math.max(field.min, Math.min(field.max,
            field.unit === '%' ? Math.round(value * 100) / 100 : value));
        this._changed();
    }

    _same(left, right) {
        return FIELDS.every(({key}) => left[key] === right[key]);
    }

    _changed() {
        this._footer.text = 'Изменения действуют со следующей диктовки.';
        this._render();
    }

    _render() {
        const enabled = this._available && !this._request && this._draft !== null;
        const setEnabled = (button, active) => {
            button.reactive = active;
            button.can_focus = active;
            if (active)
                button.remove_style_pseudo_class('disabled');
            else
                button.add_style_pseudo_class('disabled');
        };
        for (const {field, value, minus, plus} of this._rows) {
            const amount = this._draft?.[field.key];
            const shown = field.unit === '%' && amount !== undefined ? Math.round(amount * 100) : amount;
            value.text = shown === undefined ? '—' : `${shown}${field.unit}`;
            setEnabled(minus, enabled && amount > field.min);
            setEnabled(plus, enabled && amount < field.max);
        }
        setEnabled(this._fast, enabled);
        setEnabled(this._reset, enabled);
        setEnabled(this._apply, enabled && !this._same(this._draft, this._current));
    }

    setAvailable(available) {
        if (available === this._available)
            return;
        this._available = available;
        if (this._menu.isOpen && !this._request)
            this._load();
        this._render();
    }

    _load() {
        if (this._request)
            return;
        if (!this._available) {
            this._footer.text = 'Служба диктовки недоступна.';
            return;
        }
        this._exchange('tuning', 'Загружаем настройки…', 'Изменения действуют со следующей диктовки.');
    }

    _save() {
        const payload = this._same(this._draft, this._defaults) ? null : this._draft;
        this._exchange(`set-tuning ${JSON.stringify(payload)}`, 'Сохраняем…', 'Сохранено. Закрой меню и нажми F9.');
    }

    async _exchange(command, pending, success) {
        const request = new Gio.Cancellable();
        this._request = request;
        this._footer.text = pending;
        this._render();
        try {
            const response = await sendCommand(command, request);
            if (this._request !== request)
                return;
            const snapshot = JSON.parse(response);
            if (!FIELDS.every(({key}) => Number.isFinite(snapshot.current?.[key]) && Number.isFinite(snapshot.defaults?.[key])))
                throw new Error('Missing tuning values');
            this._current = snapshot.current;
            this._draft = {...snapshot.current};
            this._defaults = snapshot.defaults;
            this._footer.text = success;
        } catch (_error) {
            if (this._request === request)
                this._footer.text = command === 'tuning' ? 'Настройки недоступны. Проверь службу GigaType.' : 'Не удалось сохранить настройки. Попробуй ещё раз.';
        } finally {
            if (this._request === request) {
                this._request = null;
                this._render();
            }
        }
    }

    destroy() {
        this._menu.disconnect(this._openSignal);
        this._request?.cancel();
        this._request = null;
    }
}
