"""首页真实服务商选择与显式计费动作的可执行前端回归（QIN-748：黑金自定义确认弹窗）。"""

import json
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def test_home_uses_configured_provider_and_prevents_duplicate_paid_requests(tmp_path):
    node = shutil.which("node")
    assert node, "首页运行时回归需要 Node.js"
    script = r"""
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const elements = new Map();
const docListeners = {};
function makeElement(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(), id: '', className: '', value: '', textContent: '',
    innerHTML: '', type: '', checked: false, disabled: false, hidden: false, style: {},
    attributes: {}, children: [], parentNode: null, listeners: {}, options: [], selectedIndex: -1, scrollTop: 0, scrollHeight: 0
  };
  const names = () => String(el.className || '').split(/\s+/).filter(Boolean);
  const write = list => { el.className = [...new Set(list)].join(' '); };
  el.classList = {
    add(...list) { const cur = names(); list.forEach(n => { if (n && !cur.includes(n)) cur.push(n); }); write(cur); },
    remove(...list) { write(names().filter(n => !list.includes(n))); },
    toggle(n, force) { const on = force === undefined ? !names().includes(n) : Boolean(force); const rest = names().filter(x => x !== n); if (on) rest.push(n); write(rest); return on; },
    contains(n) { return names().includes(n); }
  };
  el.setAttribute = (k, v) => { el.attributes[k] = String(v); };
  el.getAttribute = k => (Object.prototype.hasOwnProperty.call(el.attributes, k) ? el.attributes[k] : null);
  el.hasAttribute = k => Object.prototype.hasOwnProperty.call(el.attributes, k);
  el.removeAttribute = k => { delete el.attributes[k]; };
  el.addEventListener = (k, fn) => { (el.listeners[k] || (el.listeners[k] = [])).push(fn); };
  el.removeEventListener = (k, fn) => { const l = el.listeners[k]; if (!l) return; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); };
  el.dispatch = (type, ev = {}) => {
    const event = { type, target: el, defaultPrevented: false, preventDefault() { event.defaultPrevented = true; }, ...ev };
    (el.listeners[type] || []).slice().forEach(fn => fn(event));
  };
  el.click = () => el.dispatch('click', { target: el });
  el.appendChild = child => { child.parentNode = el; el.children.push(child); return child; };
  el.removeChild = child => { const i = el.children.indexOf(child); if (i >= 0) el.children.splice(i, 1); if (child.parentNode === el) child.parentNode = null; return child; };
  el.remove = () => { if (el.parentNode) el.parentNode.removeChild(el); };
  el.replaceChildren = (...nodes) => { el.children.forEach(c => { c.parentNode = null; }); el.children = []; nodes.forEach(n => el.appendChild(n)); };
  el.insertAdjacentHTML = () => {};
  el.querySelector = () => null;
  el.querySelectorAll = () => [];
  return el;
}
const body = makeElement('body');
const document = {
  readyState: 'loading', activeElement: null, body,
  addEventListener(k, fn) { (docListeners[k] || (docListeners[k] = [])).push(fn); },
  removeEventListener(k, fn) { const l = docListeners[k]; if (!l) return; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); },
  getElementById(id) { if (!elements.has(id)) { const e = makeElement('div'); e.id = id; elements.set(id, e); } return elements.get(id); },
  createElement: makeElement,
  querySelector() { return null; },
  querySelectorAll(selector) {
    const attr = /^\[([\w-]+)\]$/.exec(selector); const out = [];
    const walk = node => { (node.children || []).forEach(child => { if (attr && Object.prototype.hasOwnProperty.call(child.attributes, attr[1])) out.push(child); walk(child); }); };
    walk(body); return out;
  }
};
const walk = (node, fn) => { fn(node); (node.children || []).forEach(c => walk(c, fn)); };
const textOf = node => [node.textContent || '', ...(node.children || []).map(textOf)].join(' ').replace(/\s+/g, ' ').trim();
const findButton = text => { let hit = null; walk(body, n => { if (!hit && n.tagName === 'BUTTON' && textOf(n) === text) hit = n; }); return hit; };
const findCheckbox = () => { let hit = null; walk(body, n => { if (!hit && n.tagName === 'INPUT' && n.type === 'checkbox') hit = n; }); return hit; };
const findBackdrop = () => { let hit = null; walk(body, n => { if (!hit && n.classList && n.classList.contains('hw-modal-backdrop')) hit = n; }); return hit; };
const get = id => document.getElementById(id);
const storage = new Map();
const calls = []; let configuration = {configured:true, providers:[
  {provider_id:'provider-a',configured:true,models:['model-a'],default_model:'model-a'},
  {provider_id:'provider-b',configured:true,models:['model-b'],default_model:'model-b'}]};
let resolveRequest;
const sandbox = {console, AbortController, setTimeout, clearTimeout,
  localStorage:{getItem:k => storage.has(k) ? storage.get(k) : null, setItem:(k,v)=>{storage.set(k,String(v));}, removeItem:k=>{storage.delete(k);}},
  document,
  alert(){},
  confirm(){ throw new Error('必须使用黑金自定义确认弹窗，不得回退 window.confirm'); },
  fetch: async (url, init={}) => { calls.push({url,init});
    if (url==='/api/chat/config') return {ok:true,json:async()=>configuration};
    return await new Promise(resolve=>{resolveRequest=resolve;});
  }
};
sandbox.window=sandbox;
const moduleSource=fs.readFileSync(process.argv[1],'utf8');
let source=fs.readFileSync(process.argv[2],'utf8').replace('    rebind: () =>', '    syncAuraBusStatus,\n    rebind: () =>');
vm.createContext(sandbox); vm.runInContext(moduleSource,sandbox); vm.runInContext(source,sandbox);
(async()=>{
  const home=sandbox.WorkbenchHome; await home.syncAuraBusStatus();
  assert.equal(calls.filter(c=>c.init.method==='POST').length,0);
  get('workbenchChatInput').value='测试';
  await home.handleChatSubmit({preventDefault(){}});
  assert.equal(calls.length,1, '多个服务商无默认时禁止静默选取');
  const choices=get('workbenchAuraModelOptions').children;
  assert.equal(choices.length,2); choices[1].click();

  // QIN-748：取消（即使勾选「不再弹窗」）不发送、不写偏好
  const cancelled=home.handleChatSubmit({preventDefault(){}});
  const cancelDialog=findBackdrop();
  assert.ok(cancelDialog, '发送前必须弹出黑金自定义确认弹窗');
  const cancelModal=cancelDialog.children[0];
  assert.ok(cancelModal.classList.contains('hw-modal-dialog'), '必须使用 .hw-modal-dialog');
  assert.equal(cancelModal.getAttribute('role'),'alertdialog');
  assert.equal(cancelModal.getAttribute('aria-modal'),'true');
  assert.ok(textOf(cancelModal).includes('即将向服务端配置的真实模型发送此消息，可能产生费用；本次不会自动重试'));
  assert.ok(textOf(cancelModal).includes('不再弹窗（后续直接发送）'));
  findCheckbox().checked=true;
  findButton('取消').click();
  await cancelled;
  assert.equal(calls.length,1,'取消不得发送请求');
  assert.equal(storage.get('gw_chat_send_skip_confirm_v1') ?? null, null, '取消绝不能写入偏好');
  assert.equal(findBackdrop(), null, '取消后必须移除弹窗');

  // 未勾选确认：发送一次，不写偏好
  const pending=home.handleChatSubmit({preventDefault(){}});
  assert.ok(findBackdrop(), '确认前必须再次弹窗');
  findButton('确认发送').click();
  await new Promise(r=>setTimeout(r,0));
  assert.equal(calls.length,2,'确认后必须发起真实模型请求');
  get('workbenchChatInput').value='重复发送'; await home.handleChatSubmit({preventDefault(){}});
  assert.equal(calls.length,2,'请求进行中再次提交必须被拦截');
  const bodyJson=JSON.parse(calls[1].init.body);
  assert.equal(bodyJson.provider_id,'provider-b'); assert.equal(bodyJson.model,'model-b');
  assert.ok(calls[1].init.signal);
  assert.equal(storage.get('gw_chat_send_skip_confirm_v1') ?? null, null, '未勾选确认不得写偏好');
  resolveRequest({ok:true,json:async()=>({response:'完成'})}); await pending;

  home.setAuraModel('unknown','model-a');
  const retry=home.handleChatSubmit({preventDefault(){}});
  assert.ok(findBackdrop(), '未勾选时下一次发送仍必须弹窗');
  findButton('确认发送').click();
  await new Promise(r=>setTimeout(r,0));
  assert.equal(calls.length,3);
  assert.equal(JSON.parse(calls[2].init.body).provider_id,'provider-b');
  resolveRequest({ok:true,json:async()=>({response:'完成'})}); await retry;

  configuration=null; await home.syncAuraBusStatus();
  get('workbenchChatInput').value='已失效'; await home.handleChatSubmit({preventDefault(){}});
  assert.equal(calls.filter(c=>c.init.method==='POST').length,2);
  console.log(JSON.stringify({ok:true}));
})().catch(e=>{console.error(e);process.exitCode=1;});
"""
    result = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        [
            node,
            "-e",
            script,
            str(ROOT / "web/js/core/chat-confirm-modal.js"),
            str(ROOT / "web/js/controllers/home-controller.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=60,
    )
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout)["ok"]