// 运行真实控制器，替换 DOM、网络与时钟，不连接任何服务。
import {readFileSync, writeFileSync} from 'node:fs';
import {createContext, runInContext} from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';
import {webcrypto} from 'node:crypto';

const source = [
  '../../web/js/modules/workflow/workflow-state.js',
  '../../web/js/modules/workflow/workflow-normalize.js',
  '../../web/js/modules/workflow/workflow-catalog.js',
  '../../web/js/modules/workflow/workflow-comfy-bridge.js',
  '../../web/js/modules/workflow/workflow-editor.js',
  '../../web/js/modules/workflow/workflow-media.js',
  '../../web/js/modules/workflow/workflow-canvas.js',
  '../../web/js/modules/workflow/workflow-runner.js',
  '../../web/js/modules/workflow/workflow-import.js',
  '../../web/js/modules/workflow/workflow-events.js',
  '../../web/js/controllers/workflow-controller.js',
].map(p => readFileSync(new URL(p, import.meta.url), 'utf8')).join('\n');
const results = {};
const flush = () => new Promise(resolve => setImmediate(resolve));

function harness(fetchImpl) {
  const timers = new Map(), handlers = new Map(), requests = [], warnings = [];
  let serial = 0;
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {innerHTML:'',textContent:'',style:{},classList:{add(){},remove(){},toggle(){}},querySelector(){return null;},querySelectorAll(){return[];}});
    return elements.get(id);
  };
  const context = createContext({
    window:{location:{search:''},GWAuthGate:{revision:1,isAuthenticated:()=>true},addEventListener(type,fn){handlers.set(type,fn);},removeEventListener(type){handlers.delete(type);}},
    document:{readyState:'loading',addEventListener(){},createElement:()=>({textContent:'',innerHTML:''})},
    localStorage:{getItem:()=>null,setItem(){}}, CSS:{escape:value=>value},
    AbortController, URL, URLSearchParams, crypto:webcrypto, console:{warn(...args){warnings.push(args.map(String).join(' '));},log(){}},
    setTimeout:fn=>{const id=++serial;timers.set(id,fn);return id;}, clearTimeout:id=>timers.delete(id),
    setInterval:fn=>{const id=++serial;timers.set(id,fn);return id;}, clearInterval:id=>timers.delete(id),
    fetch:async(url, options={})=>{requests.push({url,...options});return fetchImpl(url,options,requests.length);}
  });
  runInContext(source,context);
  context.element = element;
  runInContext('globalThis.auditState=state; workbenchRoot={querySelector:id=>element(id),querySelectorAll:()=>[]};',context);
  return {context,state:context.auditState,timers,handlers,requests,warnings,element,
    run:code=>runInContext(code,context),
    async runLastTimeout(){const [id,fn]=[...timers.entries()].at(-1);timers.delete(id);await fn();await flush();}};
}
const response = (data,status=200)=>({ok:status<400,status,json:async()=>data});
const workflow = id=>({workflow_id:id,version:1,revision:1,name:id,nodes:[{id:'1',node_id:'1',kind:'LoadImage',inputs:{image:id+'.png'},widgets:[{name:'image',value:id+'.png'}]}],connections:[],actuator_params:[]});

test('目录与素材列表保留 items 和 folders', async()=>{
  const h=harness(async()=>response({items:[{asset_id:'a'}],folders:[{folder_id:'f'}]}));
  const list=await h.run('apiFetch("/api/god_workflow/list")');
  const assets=await h.run('apiFetch("/api/god_workflow/assets/list")');
  assert.equal(list.items.length,1);assert.equal(list.folders.length,1);assert.equal(assets.items.length,1);
});
test('快速编辑合并不同字段，连续保存回写版本',async()=>{
  let version=1;
  const h=harness(async(url,options)=>{
    assert.equal(JSON.parse(options.body).expected_version,version);
    return response({...workflow('A'),version:++version});
  });h.state.currentWorkflow=workflow('A');
  h.run('schedulePersistWorkflowParams([{node_id:"1",field_name:"image",value:"first"}]);schedulePersistWorkflowParams([{node_id:"1",field_name:"seed",value:123}]);');
  await h.run('flushWorkflowParams("A")');
  assert.deepEqual(JSON.parse(h.requests[0].body).widget_updates.map(x=>x.field_name),['image','seed']);
  h.run('schedulePersistWorkflowParams([{node_id:"1",field_name:"image",value:"second"}]);');await h.run('flushWorkflowParams("A")');
  assert.equal(version,3);assert.equal(h.state.currentWorkflow.revision,3);
});
test('切换文档时待保存仍使用原目标版本',async()=>{
  const h=harness(async()=>response({...workflow('A'),version:2}));h.state.currentWorkflow=workflow('A');
  h.run('schedulePersistWorkflowParams([{node_id:"1",field_name:"image",value:"first"}]);');
  h.state.currentWorkflow={...workflow('B'),version:9,revision:9};await h.run('flushWorkflowParams("A")');
  assert.equal(JSON.parse(h.requests[0].body).expected_version,1);assert.equal(h.state.currentWorkflow.revision,9);
});
test('服务端新版本重载后下一次编辑使用新的CAS版本',async()=>{
  const h=harness(async(url,options)=>response({...workflow('A'),version:JSON.parse(options.body).expected_version+1}));
  h.state.currentWorkflow=workflow('A');
  h.run('schedulePersistWorkflowParams([{node_id:"1",field_name:"image",value:"first"}]);');
  await h.run('flushWorkflowParams("A")');
  h.context.latest={...workflow('A'),version:3,revision:3};
  h.run('renderWorkflowCatalog=()=>{};renderHeaderTelemetry=()=>{};renderEnvironmentDiff=()=>{};renderActuatorRack=()=>{};renderNodeCanvas=()=>{};setExecutionTarget=()=>{};setCurrentWorkflow(latest);');
  h.run('schedulePersistWorkflowParams([{node_id:"1",field_name:"image",value:"after-reload"}]);');
  await h.run('flushWorkflowParams("A")');
  assert.equal(JSON.parse(h.requests[1].body).expected_version,3);assert.equal(h.state.currentWorkflow.version,4);
});
test('移动请求只包含目标目录和显式目标版本',async()=>{
  const h=harness(async()=>response(workflow('B')));h.state.currentWorkflow=workflow('A');
  await h.run('apiFetch("/api/god_workflow/item/B/folder",{method:"PUT",body:JSON.stringify({folder_id:"f",expected_version:9})})');
  assert.deepEqual(JSON.parse(h.requests[0].body),{folder_id:'f',expected_version:9});
});
test('重复点击执行只提交一次并携带幂等键',async()=>{
  const h=harness(async()=>response({job_id:'job-1',target:'local_comfy'}));h.state.currentWorkflow=workflow('A');h.state.executionTarget='local_comfy';h.run('startTaskPolling=()=>{};');
  await Promise.all([h.run('handleExecuteWorkflow()'),h.run('handleExecuteWorkflow()')]);
  assert.equal(h.requests.length,1);assert.ok(h.requests[0].headers['Idempotency-Key']);assert.equal(JSON.parse(h.requests[0].body).expected_version,1);
});
test('执行把宿主URL来源传至服务端，不沿用另一项目的文档来源',async()=>{
  const h=harness(async()=>response({job_id:'project-job',target:'local_comfy'}));
  h.state.currentWorkflow={...workflow('A'),metadata:{source_context:{project_id:'old',canvas_id:'old-canvas',project_version:9}}};
  h.context.window.location.search='?project_id=current&canvas_id=current-canvas&project_version=2';
  h.run('startTaskPolling=()=>{};');await h.run('handleExecuteWorkflow()');
  assert.deepEqual(JSON.parse(h.requests[0].body).source_context,{project_id:'current',canvas_id:'current-canvas',project_version:'2'});
});
test('URL无项目参数时不携带文档遗留来源',async()=>{
  const h=harness(async()=>response({job_id:'fresh-job',target:'local_comfy'}));
  h.state.currentWorkflow={...workflow('A'),metadata:{source_context:{project_id:'stale',project_version:3}}};
  h.context.window.location.search='';
  h.run('startTaskPolling=()=>{};');await h.run('handleExecuteWorkflow()');
  assert.deepEqual(JSON.parse(h.requests[0].body).source_context,{});
});
test('参数保存版本冲突后按服务端当前版本自动重试一次且草稿不丢',async()=>{
  let calls=0;
  const h=harness(async(url,options)=>{
    calls+=1;
    if(calls===1)return response({detail:{code:'VERSION_CONFLICT',message:'expected_version 与当前版本不一致',expected_version:1,current_version:5}},409);
    return response({...workflow('A'),version:6});
  });
  h.state.currentWorkflow=workflow('A');h.state.syncRevisions.A=1;
  h.run('schedulePersistWorkflowParams([{node_id:"1",field_name:"image",value:"draft"}]);');
  await h.run('flushWorkflowParams("A")');
  assert.equal(JSON.parse(h.requests[0].body).expected_version,1);
  assert.equal(JSON.parse(h.requests[1].body).expected_version,5);
  assert.deepEqual(JSON.parse(h.requests[1].body).widget_updates.map(x=>x.value),['draft']);
  assert.equal(h.state.currentWorkflow.version,6);
  assert.equal(h.state.syncRevisions.A,6);
});
test('执行遇来源项目失效时只提交一次并在面板显示失败',async()=>{
  const h=harness(async()=>response({detail:{code:'PROJECT_NOT_FOUND',message:'项目不存在'}},404));
  h.state.currentWorkflow=workflow('A');
  h.context.window.location.search='?project_id=gone';
  h.run('startTaskPolling=()=>{};');await h.run('handleExecuteWorkflow()');
  assert.equal(h.requests.length,1);
  assert.deepEqual(JSON.parse(h.requests[0].body).source_context,{project_id:'gone'});
  assert.ok(h.requests[0].headers['Idempotency-Key']);
  assert.match(h.element('#taskModalBody').innerHTML,/任务提交失败/);
  assert.match(h.element('#taskModalBody').innerHTML,/项目不存在/);
  assert.equal(h.state.submitting,false);
  assert.equal(h.state.activeTaskId,null);
});
test('连续版本冲突抛出后清除重试标记，后续保存仍能自动重试',async()=>{
  let calls=0;
  const h=harness(async(url,options)=>{
    calls+=1;
    if(calls<4)return response({detail:{code:'VERSION_CONFLICT',message:'expected_version 与当前版本不一致',current_version:100+calls}},409);
    return response({...workflow('A'),version:200});
  });
  h.state.currentWorkflow=workflow('A');
  h.run('schedulePersistWorkflowParams([{node_id:"1",field_name:"image",value:"first"}]);');
  await assert.rejects(h.run('flushWorkflowParams("A")'),/expected_version/);
  assert.equal(calls,2);
  h.run('schedulePersistWorkflowParams([{node_id:"1",field_name:"image",value:"second"}]);');
  await h.run('flushWorkflowParams("A")');
  assert.equal(calls,4);
  assert.equal(JSON.parse(h.requests[3].body).expected_version,103);
  assert.deepEqual(JSON.parse(h.requests[3].body).widget_updates.map(x=>x.value),['second']);
  assert.equal(h.state.currentWorkflow.version,200);
  assert.equal(h.state.syncRevisions.A,200);
});
test('旧任务迟到终态不停止新任务轮询',async()=>{
  let resolveA,resolveB;const a=new Promise(r=>resolveA=r),b=new Promise(r=>resolveB=r);
  const h=harness(async url=>response(await(url.endsWith('/A')?a:b)));
  h.run('startTaskPolling("A","local_comfy");startTaskPolling("B","local_comfy");');
  resolveA({status:'completed',outputs:[]});await flush();assert.equal(h.timers.size,1);
  resolveB({status:'completed',outputs:[]});await flush();assert.equal(h.timers.size,0);
});
test('本地导入默认本地执行',()=>{
  const h=harness(async()=>response({}));h.context.localDoc=workflow('local');
  h.run('setExecutionTarget=target=>globalThis.chosenTarget=target;renderWorkflowCatalog=()=>{};renderHeaderTelemetry=()=>{};renderEnvironmentDiff=()=>{};renderActuatorRack=()=>{};renderNodeCanvas=()=>{};setCurrentWorkflow(localDoc);');
  assert.equal(h.context.chosenTarget,'local_comfy');
});

test('普通版本变化保留未保存草稿，迟到查询不切回旧文档',async()=>{
  const h=harness(async url=>response(url.endsWith('sync-status')?{revisions:{A:2}}:{...workflow('A'),version:2}));
  h.state.currentWorkflow=workflow('A');h.state.syncRevisions.A=1;
  h.run('schedulePersistWorkflowParams([{node_id:"1",field_name:"image",value:"draft"}]);');
  await h.run('checkComfySavedSyncOnce()');
  assert.equal(h.requests.length,1);assert.equal(h.state.currentWorkflow.version,1);
  assert.equal(h.state.syncRevisions.A,1);assert.equal(h.state.parameterSaves.get('A').pending.size,1);
  let resolve;
  const late=harness(async url=>url.endsWith('sync-status')?response({revisions:{A:2}}):new Promise(r=>resolve=r));
  late.state.currentWorkflow=workflow('A');late.state.syncRevisions.A=1;
  late.run('refreshWorkflowList=async()=>{};');
  const checking=late.run('checkComfySavedSyncOnce()');await flush();
  late.state.currentWorkflow=workflow('B');resolve(response({...workflow('A'),version:2}));await checking;
  assert.equal(late.state.currentWorkflow.workflow_id,'B');
});

test('文档版本刷新不伪称原生宿主保存，来源徽标按真实类型显示且未知来源不渲染占位标',async()=>{
  const h=harness(async url=>response(url.endsWith('sync-status')?{revisions:{A:2}}:{...workflow('A'),version:2}));
  h.state.currentWorkflow=workflow('A');h.state.syncRevisions.A=1;
  h.run('refreshWorkflowList=async()=>{};setCurrentWorkflow=wf=>{state.currentWorkflow=wf};showToast=text=>globalThis.toast=text;');
  await h.run('checkComfySavedSyncOnce()');
  assert.equal(h.state.currentWorkflow.version,2);assert.match(h.context.toast,/版本已更新/);assert.doesNotMatch(h.context.toast,/ComfyUI/);
  for (const [source,badge] of [['canvas','LOCAL'],['comfyui','LOCAL'],['runninghub','RH'],['liblib','LIB'],['unknown','']]) {
    assert.equal(h.run(`getSourceBadgeText(${JSON.stringify(source)})`),badge);
  }
  h.state.workflows=[{workflow_id:'unknown-source',name:'未知来源工作流',source_type:'unknown'}];
  h.state.openWorkflowIds=[];
  h.run('renderWorkflowCatalog()');
  const treeMarkup=h.element('#workflowTreeList').innerHTML;
  assert.match(treeMarkup,/未知来源工作流/);
  assert.doesNotMatch(treeMarkup,/class="wf-source-badge"/, '未知来源不得渲染空标或占位徽标');
});

test('apiFetch 挂载 detail 到 error.detail',async()=>{
  const h=harness(async()=>response({detail:{code:'TEST_ERROR',message:'测试',extra_field:'值'}},400));
  try{await h.run('apiFetch("/test")');assert.fail('应抛出错误');}catch(err){
    assert.equal(err.code,'TEST_ERROR');assert.equal(err.detail.extra_field,'值');
  }
});

test('409 COMFY_ADAPTER_CONFLICT upgradable=true 时 toast 含 fix_hint、版本和升级按钮',async()=>{
  const h=harness(async()=>response({detail:{code:'COMFY_ADAPTER_CONFLICT',message:'页面适配文件已有不同内容',
    installed_version:'legacy-9b0ff8a',required_version:'2',
    fix_hint:'检测到旧版神工坊页面适配（legacy-9b0ff8a），可自动升级',upgradable:true}},409));
  h.state.currentWorkflow=workflow('A');h.state.authPrincipalKey='key';
  h.context.window.location.origin='http://testserver';
  h.context.window.open=()=>({closed:false,location:{href:'about:blank'}});
  h.run('flushWorkflowParams=async()=>{};');
  const toasts=[];
  h.context.toasts=toasts;
  h.run('showToast=(msg,isError,actionLabel,onAction)=>{toasts.push({msg,isError,actionLabel,onAction});};');
  await h.run('handleOpenInComfyUi()');
  // 第一个 toast 是"正在导入..."，第二个是冲突提示
  const conflict=toasts.find(t=>t.msg.includes('legacy-9b0ff8a'));
  assert.ok(conflict,'应有冲突提示');
  assert.match(conflict.msg,/检测到旧版神工坊页面适配/);
  assert.match(conflict.msg,/legacy-9b0ff8a/);
  assert.match(conflict.msg,/需要版本：2/);
  assert.equal(conflict.actionLabel,'升级适配');
  assert.equal(typeof conflict.onAction,'function');
});

test('409 COMFY_ADAPTER_CONFLICT upgradable=false 时无升级按钮',async()=>{
  const h=harness(async()=>response({detail:{code:'COMFY_ADAPTER_CONFLICT',message:'页面适配文件已有不同内容',
    installed_version:'unknown',required_version:'2',
    fix_hint:'不是神工坊发布的适配脚本',upgradable:false}},409));
  h.state.currentWorkflow=workflow('A');h.state.authPrincipalKey='key';
  h.context.window.location.origin='http://testserver';
  h.context.window.open=()=>({closed:false,location:{href:'about:blank'}});
  h.run('flushWorkflowParams=async()=>{};');
  const toasts=[];
  h.context.toasts=toasts;
  h.run('showToast=(msg,isError,actionLabel)=>{toasts.push({msg,isError,actionLabel});};');
  await h.run('handleOpenInComfyUi()');
  const conflict=toasts.find(t=>t.msg.includes('unknown'));
  assert.ok(conflict,'应有冲突提示');
  assert.match(conflict.msg,/不是神工坊发布的适配脚本/);
  assert.match(conflict.msg,/已安装版本：unknown/);
  assert.equal(conflict.actionLabel,undefined,'不应有升级按钮');
});

test('点击升级按钮后发出的请求 body 为 {"adapter_upgrade":true}',async()=>{
  let calls=0;
  const h=harness(async(url,options)=>{
    calls+=1;
    if(calls===1)return response({detail:{code:'COMFY_ADAPTER_CONFLICT',installed_version:'legacy-9b0ff8a',
      required_version:'2',fix_hint:'可自动升级',upgradable:true}},409);
    return response({open_url:'http://127.0.0.1:8188',browser_adapter:{mode:'managed',adapter_version:2,upgraded:true},
      expected_version:1,workflow_graph:{},workflow_format:'native'});
  });
  h.state.currentWorkflow=workflow('A');h.state.authPrincipalKey='key';
  h.context.window.location.origin='http://testserver';
  h.context.window.open=()=>({closed:false,location:{href:'about:blank'}});
  h.run('flushWorkflowParams=async()=>{};');
  let upgradeCallback=null;
  h.context.toasts=[];
  h.run('showToast=(msg,isError,actionLabel,onAction)=>{if(actionLabel==="升级适配")toasts.push(onAction);};');
  await h.run('handleOpenInComfyUi()');
  assert.equal(calls,1);assert.equal(h.requests[0].body,undefined,"首次导入不带升级开关");
  upgradeCallback=h.context.toasts[0];
  assert.ok(upgradeCallback,'应有升级回调');
  await upgradeCallback();await flush();
  // 升级成功后会继续完成导入（如回读 /item），只核对升级重发的那一次 open-in-comfy。
  const opens=h.requests.filter(r=>r.url.includes('/open-in-comfy/'));
  assert.equal(opens.length,2);
  const req=opens[1];
  assert.equal(req.headers['Content-Type'],'application/json');
  assert.deepEqual(JSON.parse(req.body),{adapter_upgrade:true});
});

test('升级重试本身再次 409 COMFY_ADAPTER_CONFLICT 不给升级按钮',async()=>{
  const h=harness(async()=>response({detail:{code:'COMFY_ADAPTER_CONFLICT',installed_version:'legacy-9b0ff8a',
    required_version:'2',fix_hint:'可自动升级',upgradable:true}},409));
  h.state.currentWorkflow=workflow('A');h.state.authPrincipalKey='key';
  h.context.window.location.origin='http://testserver';
  h.context.window.open=()=>({closed:false,location:{href:'about:blank'}});
  h.run('flushWorkflowParams=async()=>{};');
  const toasts=[];
  h.context.toasts=toasts;
  h.run('showToast=(msg,isError,actionLabel)=>{toasts.push({msg,isError,actionLabel});};');
  await h.run('handleOpenInComfyUi({adapterUpgrade:true})');
  const conflict=toasts.find(t=>t.msg.includes('legacy-9b0ff8a'));
  assert.ok(conflict,'应有冲突提示');
  assert.equal(conflict.actionLabel,undefined,'升级重试失败不应再给升级按钮');
});

// C4-AC3：旧工作流一键重新解析（409 刷新重试一次 / 422 来源不可用）。
const legacy=(v,needs=true)=>({...workflow('L'),version:v,revision:v,needs_reparse:needs,reparse_reason:needs?'LEGACY_RH_LINK_SLOTS':null});
function reparseHarness(plan){
  const h=harness(async(url,options)=>{const step=plan.shift();assert.ok(step,`意外请求 ${url}`);assert.equal(url,step.url);
    if(step.expected!==undefined)assert.equal(JSON.parse(options.body).expected_version,step.expected);
    return response(step.data,step.status||200);});
  h.toasts=[];h.context.window.showWorkbenchToast=(...args)=>h.toasts.push(args);
  h.state.currentWorkflow=legacy(1);return h;
}
const RP='/api/god_workflow/workflows/L/reparse', IT='/api/god_workflow/item/L';
test('C4-AC3 重新解析携带 expected_version 并刷新为新版本', async()=>{
  const h=reparseHarness([{url:RP,expected:1,data:{version:2,reparse_performed:true,needs_reparse:false}},{url:IT,data:legacy(2,false)}]);
  assert.equal(await h.run('reparseCurrentWorkflow()'),'ok');
  assert.equal(h.state.currentWorkflow.revision,2);assert.equal(h.state.currentWorkflow.needs_reparse,false);
  assert.equal(h.toasts.at(-1)[0],'重新解析完成，已生成新版本 v002');
});
test('C4-AC3 409 先刷新再按最新版本重试一次', async()=>{
  const conflict={detail:{code:'VERSION_CONFLICT',message:'版本冲突',expected_version:1,current_version:3}};
  const h=reparseHarness([{url:RP,expected:1,status:409,data:conflict},{url:IT,data:legacy(3)},{url:RP,expected:3,data:{version:4,reparse_performed:true}},{url:IT,data:legacy(4,false)}]);
  assert.equal(await h.run('reparseCurrentWorkflow()'),'ok');assert.equal(h.state.currentWorkflow.revision,4);
});
test('C4-AC3 重试仍 409 只重试一次并告知用户', async()=>{
  const conflict={detail:{code:'VERSION_CONFLICT',message:'版本冲突'}};
  const h=reparseHarness([{url:RP,expected:1,status:409,data:conflict},{url:IT,data:legacy(3)},{url:RP,expected:3,status:409,data:conflict}]);
  assert.equal(await h.run('reparseCurrentWorkflow()'),'conflict');assert.equal(h.requests.length,3);
  assert.match(h.toasts.at(-1)[0],/^重新解析失败：工作流正在被其他操作修改/);assert.equal(h.toasts.at(-1)[1],true);
});
test('C4-AC3 422 显示来源不可用且不再请求', async()=>{
  const h=reparseHarness([{url:RP,expected:1,status:422,data:{detail:{code:'REPARSE_SOURCE_UNAVAILABLE',message:'x'}}}]);
  assert.equal(await h.run('reparseCurrentWorkflow()'),'source_unavailable');assert.equal(h.requests.length,1);
  assert.match(h.toasts.at(-1)[0],/^来源不可用/);assert.equal(h.state.currentWorkflow.revision,1);
});

// C4-AC14：open-in-comfy 地址错误分流（未配置跳设置 / 连不上）。
test('C4-AC14 409 未配置保留 settings_path 并提示前往设置', async()=>{
  const h=harness(async()=>response({detail:{code:'COMFY_HOST_NOT_CONFIGURED',message:'请先在设置中配置本地 ComfyUI 服务地址',settings_path:'/static/pages/workflow.html'}},409));
  const err=await h.run('apiFetch("/api/god_workflow/open-in-comfy/A",{method:"POST"}).catch(e=>e)');
  assert.equal(err.status,409);assert.equal(err.code,'COMFY_HOST_NOT_CONFIGURED');assert.equal(err.settings_path,'/static/pages/workflow.html');
  const toasts=[];h.context.window.showWorkbenchToast=(...args)=>toasts.push(args);
  h.context.__err=err;
  assert.equal(h.run('reportComfyHostError(__err)'),'not_configured');
  assert.match(toasts[0][0],/^未配置 ComfyUI 地址/);assert.equal(toasts[0][1],true);assert.equal(toasts[0][2],'前往设置');
  // 设置页即当前页：点击「前往设置」打开本页设置弹窗而非导航。
  let clicked=0;h.element('#btnOpenSettings').click=()=>{clicked++;};
  h.context.window.location={pathname:'/static/pages/workflow.html',href:'http://x/static/pages/workflow.html?id=A',search:''};
  toasts[0][3]();assert.equal(clicked,1);assert.equal(h.context.window.location.href,'http://x/static/pages/workflow.html?id=A');
});
test('C4-AC14 settings_path 指向其他页时站内导航，拒绝外部地址', async()=>{
  const h=harness(async()=>response({detail:{code:'COMFY_HOST_NOT_CONFIGURED',message:'m',settings_path:'//evil.example/x'}},409));
  const err=await h.run('apiFetch("/api/god_workflow/open-in-comfy/A",{method:"POST"}).catch(e=>e)');
  assert.equal(err.settings_path,undefined);
  h.context.window.location={pathname:'/static/pages/index.html',href:'http://x/static/pages/index.html',search:''};
  assert.equal(h.run('openComfyHostSettings("/static/pages/settings.html")'),'navigate');
  assert.equal(h.context.window.location.href,'/static/pages/settings.html');
});
test('C4-AC14 503 连不上与其他错误文案区分', async()=>{
  const h=harness(async()=>response({}));const toasts=[];h.context.window.showWorkbenchToast=(...args)=>toasts.push(args);
  assert.equal(h.run('reportComfyHostError(Object.assign(new Error("ComfyUI 未在线"),{status:503,code:"COMFY_HOST_UNREACHABLE"}))'),'unreachable');
  assert.equal(toasts[0][0],'连不上 ComfyUI：ComfyUI 未在线');
  assert.equal(h.run('reportComfyHostError(Object.assign(new Error("ComfyUI 正在启动"),{status:503,code:"COMFY_START_PENDING"}))'),'other');
  assert.equal(toasts[1][0],'导入 ComfyUI 失败：ComfyUI 正在启动');
});
test('C4-AC14 未配置时设置弹窗地址为空，不预填 127.0.0.1:8188', async()=>{
  const h=harness(async()=>response({comfy_url:'',comfy_root_dir:'',local_models_dir:''}));
  const input=h.element('#inputComfyUrl');input.value='stale';
  await h.run('loadSettingsState()');
  assert.equal(input.value,'');
  const html=readFileSync(new URL('../../web/pages/workflow.html', import.meta.url),'utf8');
  const tag=html.match(/<input id="inputComfyUrl"[^>]*>/)[0];
  assert.match(tag,/value=""/);assert.match(tag,/placeholder="[^"]*8188/);
});
