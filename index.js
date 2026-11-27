import {
    chat,
    eventSource,
    event_types as events,
    streamingProcessor,
} from '../../../../script.js';

const storageKey = 'st-desktop-notifications-enabled';
const generationTypes = new Set(['normal', 'regenerate', 'swipe', 'continue']);
const replyTypes = new Set([...generationTypes, 'append', 'appendFinal']);
const supported = window.isSecureContext && typeof window.Notification === 'function';
let enabled = supported && localStorage.getItem(storageKey) === 'true';
let generation;

function notify(body) {
    if (!supported || Notification.permission !== 'granted') {
        return false;
    }
    try {
        const notification = new Notification('SillyTavern', { body, silent: true });
        notification.onclick = () => {
            window.focus();
            notification.close();
        };
        return true;
    } catch (error) {
        console.warn('[Desktop Notifications]', error);
        return false;
    }
}

function hasNewReply(attempt, message) {
    if (!message || message.is_user || message.is_system) {
        return false;
    }
    const mediaCount = message.extra?.media?.length ?? 0;
    const text = message.mes?.trim();
    if (attempt.type === 'continue') {
        return Boolean((text && text !== attempt.previousText) || mediaCount > attempt.previousMediaCount);
    }
    return Boolean(text || mediaCount);
}

function finish(attempt, stream, messageOnFailure = 'Ошибка генерации. Проверь SillyTavern.') {
    if (attempt.ending) {
        return;
    }
    attempt.ending = true;

    // Streaming unlocks the UI before MESSAGE_RECEIVED. Stop can also emit
    // GENERATION_ENDED just before GENERATION_STOPPED.
    const stoppedStream = stream && (stream.isStopped || stream.abortController.signal.aborted);
    const finishedStreamReply = stream?.isFinished && hasNewReply(attempt, chat[stream.messageId]);
    setTimeout(() => {
        const isLatest = generation === attempt;
        if (isLatest) {
            generation = undefined;
        }
        if (attempt.cancelled || !enabled || (!document.hidden && document.hasFocus())) {
            return;
        }
        const hasReply = !stoppedStream && (attempt.received || finishedStreamReply);
        if (!hasReply || isLatest) {
            notify(hasReply ? 'Ответ готов.' : messageOnFailure);
        }
    }, 150);
}

eventSource.makeFirst(events.GENERATION_AFTER_COMMANDS, (type, _options, dryRun) => {
    if (!enabled || dryRun || !generationTypes.has(type)) {
        return;
    }
    const lastMessage = chat.at(-1);
    generation = {
        type,
        initialStream: streamingProcessor,
        previousText: type === 'continue' ? lastMessage?.mes?.trim() : undefined,
        previousMediaCount: type === 'continue' ? lastMessage?.extra?.media?.length ?? 0 : 0,
        requestReady: false,
        received: false,
        ending: false,
        cancelled: false,
    };
});

eventSource.makeFirst(events.GENERATE_AFTER_DATA, (_data, dryRun) => {
    if (generation && !dryRun) {
        generation.requestReady = true;
    }
});

eventSource.makeFirst(events.MESSAGE_RECEIVED, (messageId, type) => {
    if (generation?.requestReady && replyTypes.has(type) && hasNewReply(generation, chat[messageId])) {
        generation.received = true;
    }
});

eventSource.makeFirst(events.GENERATION_ENDED, () => {
    if (!generation?.requestReady || generation.cancelled) {
        return;
    }
    const stream = streamingProcessor !== generation.initialStream ? streamingProcessor : null;
    finish(generation, stream);
});

eventSource.makeFirst(events.GENERATION_STOPPED, () => {
    if (generation) {
        generation.cancelled = true;
        generation = undefined;
    }
});

window.addEventListener('unhandledrejection', (event) => {
    if (generation && !generation.cancelled && event.reason?.message === 'Server unreachable') {
        finish(generation, null, 'Сервер SillyTavern недоступен.');
    }
});

function addSettings() {
    const settings = document.getElementById('extensions_settings');
    if (!settings) {
        return;
    }
    const panel = document.createElement('div');
    panel.className = 'inline-drawer';
    panel.innerHTML = '<div class="inline-drawer-toggle inline-drawer-header">'
        + '<b>Уведомления Windows</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>'
        + '</div><div class="inline-drawer-content">'
        + '<div class="flex-container"><button type="button" class="menu_button st-desktop-test"></button>'
        + '<button type="button" class="menu_button st-desktop-off">Выключить</button></div>'
        + '<small class="st-desktop-status" role="status"></small></div>';
    settings.append(panel);

    const test = panel.querySelector('.st-desktop-test');
    const off = panel.querySelector('.st-desktop-off');
    const status = panel.querySelector('.st-desktop-status');

    function refresh() {
        const blocked = supported && Notification.permission === 'denied';
        test.textContent = enabled ? 'Проверить' : 'Включить и проверить';
        test.disabled = !supported || blocked;
        off.style.display = enabled ? '' : 'none';
        if (!supported) {
            status.textContent = 'Открой SillyTavern через localhost или HTTPS в браузере с поддержкой уведомлений.';
        } else if (blocked) {
            status.textContent = 'Разреши уведомления для этого сайта в настройках браузера.';
        } else {
            status.textContent = 'Показывает итог генерации, пока SillyTavern вне фокуса.';
        }
    }

    test.addEventListener('click', async () => {
        try {
            if (await Notification.requestPermission() === 'granted') {
                enabled = true;
                localStorage.setItem(storageKey, 'true');
                refresh();
                if (!notify('Уведомления включены.')) {
                    status.textContent = 'Браузер не смог показать тестовое уведомление.';
                }
                return;
            }
            refresh();
        } catch (error) {
            status.textContent = 'Браузер не смог включить уведомления.';
            console.warn('[Desktop Notifications]', error);
        }
    });
    off.addEventListener('click', () => {
        enabled = false;
        generation = undefined;
        localStorage.removeItem(storageKey);
        refresh();
    });
    window.addEventListener('focus', refresh);
    refresh();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', addSettings, { once: true });
} else {
    addSettings();
}
