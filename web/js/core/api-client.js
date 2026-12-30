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

import {
    NOT_INTEGRATED_MESSAGE,
    SERVICE_UNAVAILABLE_MESSAGE,
    apiErrorMessage,
    createNotIntegratedError,
    createServiceUnavailableError,
    isNotIntegratedError,
    isNotIntegratedResponse,
    isServiceUnavailableError,
    responseErrorMessage,
} from './http-transport.js';

export {
    NOT_INTEGRATED_MESSAGE,
    SERVICE_UNAVAILABLE_MESSAGE,
    apiErrorMessage,
    createNotIntegratedError,
    createServiceUnavailableError,
    isNotIntegratedError,
    isNotIntegratedResponse,
    isServiceUnavailableError,
    responseErrorMessage,
};

/**
 * 统一解析后端标准错误信封 {"detail": {"code", "message"}} 及字符串/校验数组回退。
 */
export function parseErrorEnvelope(data, status = 0, fallback = '') {
    const defaultMsg = fallback || (status ? `请求失败 (${status})` : '请求失败');
    if (data && typeof data === 'object') {
        const detail = data.detail;
        if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
            const code = typeof detail.code === 'string' ? detail.code : (typeof data.code === 'string' ? data.code : '');
            const message = detail.message || detail.msg || apiErrorMessage(data, defaultMsg);
            return { code, message, detail };
        }
        const code = typeof data.code === 'string' ? data.code : '';
        return { code, message: apiErrorMessage(data, defaultMsg), detail: detail ?? null };
    }
    if (typeof data === 'string' && data.trim()) {
        return { code: '', message: data.trim(), detail: data.trim() };
    }
    return { code: '', message: defaultMsg, detail: null };
}

/**
 * 统一前端 HTTP 结构化异常，完整保留状态码、错误码、CAS 409 detail 与响应体。
 */
export class ApiClientError extends Error {
    constructor(message, options = {}) {
        super(message || '请求失败');
        this.name = 'ApiClientError';
        this.status = Number(options.status || 0);
        this.code = String(options.code || '');
        this.detail = options.detail ?? null;
        this.data = options.data ?? null;
        this.response = options.response ?? null;
        this.isUnauthorized = this.status === 401;
        this.isForbidden = this.status === 403;
        this.isConflict = this.status === 409;
        this.isNotIntegrated = this.code === 'NOT_INTEGRATED';
        this.isServiceUnavailable = this.status === 503 || this.code === 'SERVICE_UNAVAILABLE';
        this.unavailable = this.isNotIntegrated;
        this.retryable = this.isServiceUnavailable;
    }
}

export function isConflictError(error) {
    return Boolean(error && (error.status === 409 || error.isConflict === true));
}

export function isUnauthorizedError(error) {
    return Boolean(error && (error.status === 401 || error.isUnauthorized === true));
}

export function isForbiddenError(error) {
    return Boolean(error && (error.status === 403 || error.isForbidden === true));
}

export function isAbortError(error) {
    return Boolean(error && (error.name === 'AbortError' || error.code === 20));
}

/**
 * 幂等初始化唯一受控全局命名空间 window.GW / globalThis.GW。
 */
export function ensureGwNamespace(target = globalThis) {
    if (!target || typeof target !== 'object') {
        return { api: null, bridges: {}, internal: {}, registerBridge: () => {} };
    }
    if (!target.GW || typeof target.GW !== 'object') {
        target.GW = {};
    }
    const gw = target.GW;
    if (!gw.bridges || typeof gw.bridges !== 'object') gw.bridges = {};
    if (!gw.internal || typeof gw.internal !== 'object') gw.internal = {};
    if (typeof gw.registerBridge !== 'function') {
        gw.registerBridge = function registerBridge(name, value, compatAlias = true) {
            if (!name) return value;
            gw.bridges[name] = value;
            if (compatAlias && target !== gw) target[name] = value;
            return value;
        };
    }
    return gw;
}

function buildRequestInit(init, defaultCredentials) {
    const next = init && typeof init === 'object' ? { ...init } : {};
    if (next.credentials === undefined && defaultCredentials) {
        next.credentials = defaultCredentials;
    }
    return next;
}

async function parseResponseBody(response) {
    if (!response || response.status === 204 || response.status === 205) {
        return { data: null, rawText: '' };
    }
    let rawText = '';
    try {
        rawText = await response.clone().text();
    } catch (_) {
        try {
            rawText = await response.text();
        } catch (_) {
            return { data: null, rawText: '' };
        }
    }
    if (!rawText) return { data: null, rawText: '' };
    try {
        return { data: JSON.parse(rawText), rawText };
    } catch (_) {
        return { data: null, rawText };
    }
}

/**
 * 创建全站统一 HTTP 客户端实例。
 * - 默认同源凭据（credentials: 'same-origin'），允许显式覆盖；
 * - 原样透传 AbortSignal 与 AbortError；
 * - 统一解析 {"detail":{"code","message"}} 错误信封与 CAS 409 冲突透传；
 * - 与 http-transport.js 保持 404/501 NOT_INTEGRATED 与 503 SERVICE_UNAVAILABLE 完全同源。
 */
export function createApiClient(options = {}) {
    const {
        fetchImpl,
        defaultCredentials = 'same-origin',
        onUnauthorized = null,
    } = options;
    if (fetchImpl !== undefined && typeof fetchImpl !== 'function') {
        throw new TypeError('A fetch implementation is required');
    }

    async function request(url, init) {
        const activeFetch = fetchImpl || globalThis.fetch;
        if (typeof activeFetch !== 'function') {
            throw new TypeError('A fetch implementation is required');
        }
        const reqInit = buildRequestInit(init, defaultCredentials);
        return activeFetch.call(globalThis, url, reqInit);
    }

    async function requestJson(url, init) {
        const response = await request(url, init);
        if (await isNotIntegratedResponse(response)) {
            throw createNotIntegratedError(response.status);
        }
        if (response.status === 503) {
            throw createServiceUnavailableError(response.status);
        }
        const { data, rawText } = await parseResponseBody(response);
        if (!response.ok) {
            const plainFallback = rawText && rawText.trim() && !/^Internal Server Error$/i.test(rawText.trim())
                ? rawText.trim()
                : `请求失败 (${response.status})`;
            const parsed = parseErrorEnvelope(data ?? rawText, response.status, plainFallback);
            const error = new ApiClientError(parsed.message, {
                status: response.status,
                code: parsed.code,
                detail: parsed.detail,
                data,
                response,
            });
            if (response.status === 401 && typeof onUnauthorized === 'function') {
                onUnauthorized(error);
            }
            throw error;
        }
        return data ?? {};
    }

    return Object.freeze({
        request,
        fetch: request,
        requestJson,
        apiFetch: request,
        apiRequestJson: requestJson,
        parseErrorEnvelope,
        ApiClientError,
        isConflictError,
        isUnauthorizedError,
        isForbiddenError,
        isAbortError,
        isNotIntegratedError,
        isServiceUnavailableError,
    });
}

const defaultApiClient = createApiClient();

export function apiFetch(url, init) {
    return defaultApiClient.request(url, init);
}

export function apiRequestJson(url, init) {
    return defaultApiClient.requestJson(url, init);
}

const gw = ensureGwNamespace(globalThis);
gw.api = defaultApiClient;

export default defaultApiClient;
