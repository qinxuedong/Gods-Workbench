/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 *
 * Licensed under the Functional Source License, Version 1.1, Apache 2.0
 * Future License (the "License"); you may not use this file except in
 * compliance with the License. You may obtain a copy of the License at
 *     https://fsl.software/
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

(function(){
    const KEY = 'studio_theme';
    const LEGACY_KEY = 'canvas_theme';
    const OLD_THEME_KEY = 'theme';
    const SCALE_KEY = 'studio_ui_scale_mode';
    const SCALE_OPTIONS = ['auto', '60', '65', '70', '75', '80', '85', '90', '95', '100', '115', '125', '140'];

    function currentTheme(){
        try {
            const primary = localStorage.getItem(KEY);
            const legacy = localStorage.getItem(LEGACY_KEY);
            const oldTheme = localStorage.getItem(OLD_THEME_KEY);
            if(primary && legacy && oldTheme && primary !== legacy && legacy === oldTheme) {
                return legacy === 'light' ? 'light' : 'dark';
            }
            const cand = primary || legacy || oldTheme;
            return cand === 'light' ? 'light' : 'dark';
        } catch(e) {
            return 'dark';
        }
    }

    function applyTheme(theme){
        // 无参或非法值视为“重新应用当前主题”，避免静默回落到亮色。
        const next = theme === 'dark' || theme === 'light' ? theme : currentTheme();
        const dark = next === 'dark';
        document.documentElement.setAttribute('data-theme', next);
        document.documentElement.classList.toggle('studio-theme-dark', dark);
        document.documentElement.classList.toggle('theme-dark', dark);
        document.documentElement.classList.toggle('theme-light', !dark);
        if(document.body){
            document.body.setAttribute('data-theme', next);
            document.body.classList.toggle('studio-theme-dark', dark);
            document.body.classList.toggle('theme-dark', dark);
            document.body.classList.toggle('theme-light', !dark);
        }
        window.dispatchEvent(new CustomEvent('studio-theme-change', { detail: { theme: next } }));
    }

    function ensureScaleStyle(){
        if(document.getElementById('studio-scale-style')) return;
        const style = document.createElement('style');
        style.id = 'studio-scale-style';
        style.textContent = `
            html.studio-scale-managed {
                --studio-ui-scale: 1;
            }
            html.studio-ui-scaled,
            html.studio-ui-scaled body {
                overscroll-behavior-x: none;
            }
            html.studio-ui-scaled {
                overflow-x: hidden !important;
            }
            html.studio-ui-scaled::-webkit-scrollbar:horizontal,
            html.studio-ui-scaled body::-webkit-scrollbar:horizontal {
                height: 0 !important;
            }
            html.studio-ui-scaled body:not(.studio-scale-host) {
                width: calc(100% / var(--studio-ui-scale)) !important;
                min-height: calc(100vh / var(--studio-ui-scale)) !important;
                transform: scale(var(--studio-ui-scale));
                transform-origin: 0 0;
            }
            html.studio-ui-scaled body.studio-scale-viewport:not(.studio-scale-host) {
                height: calc(100vh / var(--studio-ui-scale)) !important;
            }
            html.studio-ui-scaled body:not(.studio-scale-host) > .app-shell,
            html.studio-ui-scaled body:not(.studio-scale-host) > .shell,
            html.studio-ui-scaled body:not(.studio-scale-host) > .asset-page {
                width: 100% !important;
            }
            html.studio-ui-scaled body:not(.studio-scale-host) > .app-shell,
            html.studio-ui-scaled body:not(.studio-scale-host) > .shell {
                height: calc(100vh / var(--studio-ui-scale)) !important;
            }
            html.studio-ui-scaled body:not(.studio-scale-host) > .asset-page {
                min-height: calc(100vh / var(--studio-ui-scale)) !important;
            }
        `;
        document.head.appendChild(style);
    }

    function isFramed(){
        try {
            return window.self !== window.top;
        } catch(e) {
            return true;
        }
    }

    function normalizeScaleMode(mode){
        return SCALE_OPTIONS.includes(mode) ? mode : 'auto';
    }

    function currentScaleMode(){
        try {
            return normalizeScaleMode(localStorage.getItem(SCALE_KEY) || 'auto');
        } catch(e) {
            return 'auto';
        }
    }

    // 硬件页面依靠响应式重排；auto 不缩小字体和命中区。手动缩放仍沿用用户偏好。
    function responsiveHardwarePage(){
        return !!document.querySelector('link[href*="hardware-design-system.css"]');
    }

    function autoScale(){
        if(responsiveHardwarePage()) return 1;
        const dpr = Math.max(1, Number(window.devicePixelRatio || 1));
        const viewportWidth = Math.max(320, Number(window.innerWidth || 0));
        const viewportHeight = Math.max(320, Number(window.innerHeight || 0));
        const compactRatio = Math.min(viewportWidth / 1500, viewportHeight / 940);
        if(compactRatio < 1) {
            return Math.max(0.68, Math.min(1, compactRatio));
        }
        const screenLong = Math.max(window.screen?.width || 0, window.screen?.height || 0);
        const viewportLong = Math.max(viewportWidth, viewportHeight);
        const longEdge = Math.max(screenLong, viewportLong);
        if(dpr >= 1.35) return 1;
        if(longEdge >= 3600) return 1.22;
        if(longEdge >= 3000) return 1.16;
        if(longEdge >= 2500 && dpr <= 1.15) return 1.1;
        return 1;
    }

    function scaleForMode(mode){
        const next = normalizeScaleMode(mode);
        if(next === 'auto' && responsiveHardwarePage()) return 1;
        if(next === 'auto' && Number.isFinite(externalScaleValue)) return externalScaleValue;
        if(next === 'auto') return autoScale();
        return Math.max(0.58, Math.min(1.4, Number(next) / 100));
    }

    let externalScaleValue = null;
    function normalizeExternalScale(value){
        const next = Number(value);
        return Number.isFinite(next) ? Math.max(0.58, Math.min(1.4, next)) : null;
    }

    function appliedScale(){
        const cssValue = Number(getComputedStyle(document.documentElement).getPropertyValue('--studio-ui-scale'));
        return Number.isFinite(cssValue) && cssValue > 0 ? cssValue : scaleForMode(currentScaleMode());
    }

    function updateScaleBodyClasses(){
        if(!document.body) return;
        const hasFrameHost = !!document.querySelector('.app-shell iframe, iframe.active');
        document.body.classList.toggle('studio-scale-host', hasFrameHost && !isFramed());
        const computed = window.getComputedStyle(document.body);
        const viewportLocked = computed.overflow === 'hidden' || computed.overflowY === 'hidden' || !!document.querySelector('.app-shell, .shell');
        document.body.classList.toggle('studio-scale-viewport', viewportLocked);
    }

    function scaleOptedOut(){
        return document.documentElement.dataset.studioScale === 'off';
    }

    function contentFitOptedOut(){
        return document.documentElement.dataset.studioFitScale === 'off';
    }

    let horizontalScrollLockPending = false;
    function lockScaledHorizontalScroll(){
        if(horizontalScrollLockPending || !document.documentElement.classList.contains('studio-ui-scaled')) return;
        if(Math.abs(window.scrollX || 0) < 1) return;
        horizontalScrollLockPending = true;
        requestAnimationFrame(() => {
            horizontalScrollLockPending = false;
            if(document.documentElement.classList.contains('studio-ui-scaled') && Math.abs(window.scrollX || 0) >= 1) {
                window.scrollTo(0, window.scrollY || 0);
            }
        });
    }

    let contentFitTimer = null;
    function scheduleContentFit(mode){
        clearTimeout(contentFitTimer);
        if(mode !== 'auto' || responsiveHardwarePage() || scaleOptedOut() || contentFitOptedOut() || Number.isFinite(externalScaleValue)) return;
        contentFitTimer = setTimeout(() => {
            const root = document.documentElement;
            if(!root.classList.contains('studio-ui-scaled')) return;
            const current = Number(getComputedStyle(root).getPropertyValue('--studio-ui-scale')) || 1;
            const viewportWidth = Math.max(320, Number(window.innerWidth || 0));
            const contentWidth = Math.max(
                viewportWidth,
                root.scrollWidth || 0,
                document.body?.scrollWidth || 0,
                document.body?.offsetWidth || 0
            );
            const fitted = Math.max(0.58, Math.min(current, viewportWidth / contentWidth));
            if(fitted < current - 0.006) {
                root.style.setProperty('--studio-ui-scale', fitted.toFixed(3));
                lockScaledHorizontalScroll();
            }
        }, 80);
    }

    function applyScale(mode){
        ensureScaleStyle();
        const next = normalizeScaleMode(mode);
        const optedOut = scaleOptedOut();
        const value = scaleForMode(next);
        const scaled = !optedOut && Math.abs(value - 1) > 0.01;
        document.documentElement.classList.add('studio-scale-managed');
        document.documentElement.classList.toggle('studio-ui-scaled', scaled);
        document.documentElement.style.setProperty('--studio-ui-scale', value.toFixed(3));
        updateScaleBodyClasses();
        lockScaledHorizontalScroll();
        scheduleContentFit(next);
        window.dispatchEvent(new CustomEvent('studio-ui-scale-change', { detail: { mode: next, scale: value } }));
    }

    function broadcastScale(mode){
        const scale = appliedScale();
        document.querySelectorAll('iframe').forEach(frame => {
            try {
                frame.contentWindow?.postMessage({ type: 'studio-ui-scale', mode, scale }, '*');
            } catch(e) {}
        });
    }

    function setScaleMode(mode, shouldBroadcast = true){
        const next = normalizeScaleMode(mode);
        try {
            localStorage.setItem(SCALE_KEY, next);
        } catch(e) {}
        applyScale(next);
        if(shouldBroadcast) broadcastScale(next);
    }

    let resizeTimer = null;
    let autoScalePausedUntil = 0;
    function pauseAutoScale(duration = 650){
        autoScalePausedUntil = Math.max(autoScalePausedUntil, Date.now() + Math.max(0, Number(duration) || 0));
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(scheduleAutoScaleRefresh, Math.max(0, autoScalePausedUntil - Date.now()) + 40);
    }

    function scheduleAutoScaleRefresh(){
        clearTimeout(resizeTimer);
        const wait = autoScalePausedUntil - Date.now();
        if(wait > 0) {
            resizeTimer = setTimeout(scheduleAutoScaleRefresh, wait + 40);
            return;
        }
        resizeTimer = setTimeout(() => {
            if(currentScaleMode() === 'auto') {
                applyScale('auto');
                broadcastScale('auto');
            }
        }, 160);
    }

    function broadcastTheme(theme){
        const next = theme === 'dark' ? 'dark' : 'light';
        document.querySelectorAll('iframe').forEach(frame => {
            try {
                frame.contentWindow?.postMessage({ type: 'studio-theme', theme: next }, '*');
            } catch(e) {}
        });
        if(window.parent && window.parent !== window){
            try {
                window.parent.postMessage({ type: 'studio-theme', theme: next }, '*');
            } catch(e) {}
        }
    }

    function setTheme(theme, shouldBroadcast = true){
        const next = theme === 'dark' ? 'dark' : 'light';
        const keys = [KEY, LEGACY_KEY, OLD_THEME_KEY];
        const prevValues = {};
        for(const k of keys){
            try {
                prevValues[k] = localStorage.getItem(k);
            } catch(e) {
                prevValues[k] = null;
            }
        }

        const modifiedKeys = [];
        let originalError = null;

        try {
            for(const k of keys){
                localStorage.setItem(k, next);
                modifiedKeys.push(k);
            }
        } catch(err) {
            originalError = err;
        }

        if(originalError){
            for(const k of modifiedKeys.reverse()){
                const prev = prevValues[k];
                let rollbackOk = false;
                if(prev !== null){
                    try {
                        localStorage.setItem(k, prev);
                        rollbackOk = true;
                    } catch(rollbackErr) {}
                }
                if(!rollbackOk){
                    try {
                        localStorage.removeItem(k);
                    } catch(removeErr) {}
                }
            }
            throw originalError;
        }

        applyTheme(next);
        if(shouldBroadcast) broadcastTheme(next);
    }

    const gw = (window.GW && typeof window.GW === 'object') ? window.GW : (window.GW = {});
    gw.bridges = (gw.bridges && typeof gw.bridges === 'object') ? gw.bridges : {};
    gw.internal = (gw.internal && typeof gw.internal === 'object') ? gw.internal : {};
    if (typeof gw.registerBridge !== 'function') gw.registerBridge = (n, v, c = true) => { if (n) { gw.bridges[n] = v; if (c) window[n] = v; } return v; };
    for (const k of ['__gwGlobalAgentShellBound', '__gwContextProviderQueue', '__gwPendingGlobalAgentToggle', '__gwComfyTaskEventsBound', '__gwComfyAuthBound', '__gwTopbarResizeBound']) {
        if (Object.prototype.hasOwnProperty.call(window, k) && !Object.getOwnPropertyDescriptor(window, k)?.get) gw.internal[k] = window[k];
        if (!Object.getOwnPropertyDescriptor(window, k)?.get) {
            try { Object.defineProperty(window, k, { configurable: true, enumerable: false, get: () => gw.internal[k], set: v => { gw.internal[k] = v; } }); } catch (_) {}
        }
    }
    let _apiClientPromise = null;
    const _fallbackFetch = (url, init) => {
        const next = init && typeof init === 'object' ? Object.assign({}, init) : {};
        if (next.credentials === undefined) next.credentials = 'same-origin';
        return globalThis.fetch.call(globalThis, url, next);
    };
    const _fallbackRequestJson = async (url, init) => {
        const res = await _fallbackFetch(url, init);
        const raw = await res.text().catch(() => '');
        let data = null; try { data = raw ? JSON.parse(raw) : null; } catch (_) {}
        const deg = window.GWDegradation?.classifyResponse?.(res, data);
        if (deg?.kind === 'not_integrated' || deg?.kind === 'service_unavailable') {
            const e = new Error(deg.message || `请求失败 (${res.status})`); e.status = res.status; e.code = deg.kind === 'not_integrated' ? 'NOT_INTEGRATED' : 'SERVICE_UNAVAILABLE'; e.unavailable = deg.kind === 'not_integrated'; e.retryable = deg.kind === 'service_unavailable'; throw e;
        }
        if (!res.ok) {
            const d = data?.detail; const msg = (d && typeof d === 'object' ? (d.message || d.msg) : d) || data?.message || raw.trim() || `请求失败 (${res.status})`;
            const e = new Error(msg); e.name = 'ApiClientError'; e.status = res.status; e.code = (d && typeof d === 'object' && typeof d.code === 'string') ? d.code : (typeof data?.code === 'string' ? data.code : ''); e.detail = d ?? null; e.data = data; e.response = res; e.isConflict = res.status === 409; e.isUnauthorized = res.status === 401; e.isForbidden = res.status === 403; throw e;
        }
        return data ?? {};
    };
    gw.ensureApiClient = () => {
        if (gw.api && typeof gw.api.request === 'function') return Promise.resolve(gw.api);
        if (_apiClientPromise) return _apiClientPromise;
        try {
            _apiClientPromise = Promise.resolve().then(() => (typeof gw.internal._loadApiClient === 'function' ? gw.internal._loadApiClient() : import('/static/js/core/api-client.js'))).then(m => {
                const c = m?.default || m; if (c && typeof c.request === 'function') gw.api = c; return gw.api || { request: _fallbackFetch, requestJson: _fallbackRequestJson };
            }).catch(() => { _apiClientPromise = null; return { request: _fallbackFetch, requestJson: _fallbackRequestJson }; });
            return _apiClientPromise;
        } catch (_) { _apiClientPromise = null; return Promise.resolve({ request: _fallbackFetch, requestJson: _fallbackRequestJson }); }
    };
    gw.apiFetch = (url, init) => (gw.api?.request ? gw.api.request(url, init) : gw.ensureApiClient().then(c => c.request(url, init)));
    gw.apiRequestJson = (url, init) => (gw.api?.requestJson ? gw.api.requestJson(url, init) : gw.ensureApiClient().then(c => c.requestJson(url, init)));

    window.StudioTheme = {
        key: KEY,
        get: currentTheme,
        apply: applyTheme,
        broadcast: broadcastTheme,
        set: setTheme
    };

    window.StudioScale = {
        key: SCALE_KEY,
        options: SCALE_OPTIONS.slice(),
        getMode: currentScaleMode,
        getScale: () => scaleForMode(currentScaleMode()),
        apply: applyScale,
        set: setScaleMode
    };

    applyTheme(currentTheme());
    applyScale(currentScaleMode());

    document.addEventListener('DOMContentLoaded', () => {
        applyTheme(currentTheme());
        applyScale(currentScaleMode());
    });
    window.addEventListener('message', event => {
        if(event.origin && location.origin && location.origin !== 'null' && event.origin !== location.origin) {
            return;
        }
        if(['studio-theme', 'theme-change'].includes(event.data?.type)) {
            const incomingTheme = event.data?.theme ?? event.data?.['data-theme'] ?? event.data?.dataTheme;
            if(incomingTheme !== undefined) {
                applyTheme(incomingTheme);
                document.querySelectorAll('iframe').forEach(frame => {
                    try {
                        if(frame.contentWindow && frame.contentWindow !== event.source){
                            frame.contentWindow.postMessage({ type: 'studio-theme', theme: incomingTheme }, '*');
                        }
                    } catch(e) {}
                });
            }
        }
        if(event.data?.type === 'studio-ui-scale') {
            const incomingScale = normalizeExternalScale(event.data.scale);
            if(incomingScale !== null) externalScaleValue = incomingScale;
            setScaleMode(event.data.mode, false);
        }
        if(event.data?.type === 'studio-ui-scale-pause') pauseAutoScale(event.data.duration);
    });
    window.addEventListener('storage', event => {
        if(event.key === KEY || event.key === LEGACY_KEY || event.key === OLD_THEME_KEY) applyTheme(currentTheme());
        if(event.key === SCALE_KEY) applyScale(currentScaleMode());
    });
    window.addEventListener('resize', scheduleAutoScaleRefresh);
    window.addEventListener('scroll', lockScaledHorizontalScroll, { passive: true });
})();
