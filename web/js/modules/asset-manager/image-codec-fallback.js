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

import {JXL_SUPPORT_PROBE_URI} from './registry-constants.js';
import {clientJxlSupport, setClientJxlSupport} from './registry-state-group.js';
import {clientJxlProbePromise, setClientJxlProbePromise} from './registry-state-structure.js';

function detectJxlSupport(){
    if(clientJxlSupport !== null) return Promise.resolve(clientJxlSupport);
    try {
        const saved = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('gw.client_jxl_support.v1') : null;
        if(saved === '1' || saved === '0'){
            setClientJxlSupport(saved === '1');
            return Promise.resolve(clientJxlSupport);
        }
    } catch(_) {}
    if(clientJxlProbePromise) return clientJxlProbePromise;
    if(typeof Image !== 'function') return Promise.resolve(null);
    setClientJxlProbePromise(new Promise(resolve => {
        const probe = new Image();
        const finish = (supported) => {
            setClientJxlSupport(supported);
            try {
                if(typeof sessionStorage !== 'undefined') sessionStorage.setItem('gw.client_jxl_support.v1', supported ? '1' : '0');
            } catch(_) {}
            resolve(supported);
        };
        probe.onload = () => finish(probe.naturalWidth > 0);
        probe.onerror = () => finish(false);
        probe.src = JXL_SUPPORT_PROBE_URI;
    }));
    return clientJxlProbePromise;
}
function startRegistryJxlProbeWait(){
    if(clientJxlSupport !== null) return null;
    return Promise.race([detectJxlSupport(), new Promise(resolve => setTimeout(resolve, 40))]);
}
function applyClientJxlFallbackParam(params){
    if(clientJxlSupport === false) params.set('fallback', 'webp');
    else if(clientJxlSupport === null) void detectJxlSupport();
}

export { applyClientJxlFallbackParam, detectJxlSupport, startRegistryJxlProbeWait };
