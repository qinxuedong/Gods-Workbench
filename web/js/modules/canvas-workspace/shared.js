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
 *
 */
/** 智能画布共享常量与纯函数工具 */
(function (global) {
  'use strict';
  const gw = (global.GW = global.GW || {});
  const registry = (gw._canvasWorkspaceModules = gw._canvasWorkspaceModules || {});
  const PORT_COLORS = {
    TEXT: "#38bdf8",
    MODEL: "#dfc384",
    CLIP: "#38bdf8",
    CONDITIONING: "#38bdf8",
    IMAGE: "#10b981",
    VIDEO: "#dfc384",
    AUDIO: "#38bdf8",
    MASK: "#f472b6",
    LATENT: "#c084fc",
    VAE: "#f43f5e",
    ANY: "#dfc384",
    CONDITION: "#a5f3fc",
    DEFAULT: "#94a3b8",
  };

  const SPINDLE_STEPS = [
    { len: 44, width: 0.45, opacity: 0.16 },
    { len: 35, width: 0.75, opacity: 0.20 },
    { len: 26, width: 1.05, opacity: 0.24 },
    { len: 18, width: 1.35, opacity: 0.28 },
    { len: 11, width: 1.65, opacity: 0.32 },
    { len: 5, width: 1.95, opacity: 0.40 },
  ];

  const DEFAULT_NODE_WIDTH = 248;
  const DEFAULT_NODE_HEIGHT = 180;
  const MIN_ZOOM = 0.25;
  const MAX_ZOOM = 2.0;
  const TERMINAL_JOB_STATES = new Set(['completed', 'failed', 'cancelled']);

  function escapeHtml(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isTextInputElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (el.isContentEditable) return true;
    return false;
  }

  function isInteractiveControlElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (isTextInputElement(el)) return true;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'BUTTON' || tag === 'A' || tag === 'OPTION') return true;
    const role = String(el.getAttribute?.('role') || '').toLowerCase();
    return ['button', 'textbox', 'combobox', 'searchbox', 'menuitem', 'option', 'tab'].includes(role);
  }

  function normalizeMaxConnections(value) {
    if (value === null) return null;
    if (value === undefined) return 1;
    const num = Number(value);
    return Number.isFinite(num) && num >= 1 ? Math.floor(num) : 1;
  }

  function escapeSelector(value) {
    if (global.CSS && typeof global.CSS.escape === 'function') {
      return global.CSS.escape(String(value));
    }
    return String(value).replace(/["\\]/g, '\\$&');
  }

  function portsCompatible(outType, inType) {
    const a = String(outType || 'ANY').toUpperCase();
    const b = String(inType || 'ANY').toUpperCase();
    if (a === 'ANY' || b === 'ANY' || a === 'DEFAULT' || b === 'DEFAULT') return true;
    return a === b;
  }

  registry.shared = { PORT_COLORS, SPINDLE_STEPS, DEFAULT_NODE_WIDTH, DEFAULT_NODE_HEIGHT, MIN_ZOOM, MAX_ZOOM, TERMINAL_JOB_STATES, escapeHtml, isTextInputElement, isInteractiveControlElement, normalizeMaxConnections, escapeSelector, portsCompatible };
})(window);
