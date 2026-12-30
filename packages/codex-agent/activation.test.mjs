import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {activateChat,attachExisting,diagnostic} from './activation.mjs';
import {coordinator} from './agent.mjs';
import {Review} from './windows.mjs';
import {taskPath,profileFor,prepareFolder,projectChoices,selectProject,checkProject} from './folders.mjs';
import {createHash} from 'node:crypto';

test('attach existing requires local proof and safely retries a lost reply as a managed child',async()=>{
  const parent={origin:'https://test.invalid',root:'vault',mode:'pilot',userHash:'owner',projectHash:'folder',
    deviceId:randomUUID(),threadId:randomUUID(),taskId:'HR',toolsVerified:true,reviewRequired:false};
  const chat=randomUUID(),thread=randomUUID(),probe=randomUUID(),lastTurn=randomUUID();
  let pending,published,attempt;
  const store={read:()=>pending,create:x=>{assert.equal(pending,undefined);pending=x;},publish:x=>{published=x;}};
  const api=async(method,body)=>{
    assert.equal(method,'attach');
    assert.equal(body.lastTurn,lastTurn);
    assert.equal(body.token,pending.token);
    if(!attempt){attempt=body;throw Error('offline');}
    assert.deepEqual(body,attempt);
    return {ok:true};
  };
  const deps={inspect:async()=>parent,register:async(local,connect)=>{
    assert.equal(local.probeTurn,probe);
    const proof=await connect('connect',{threadId:thread,folder:'HR',lastTurn,projectHash:'folder'});
    return {...local,...proof,reviewRequired:false,toolsVerified:true};
  }};
  const link=(p=parent,t=thread)=>attachExisting(p,chat,t,probe,api,store,deps);
  await assert.rejects(link({...parent,managedBy:randomUUID()}),Review);
  await assert.rejects(link({...parent,projectHash:'changed'}),Review);
  await assert.rejects(link(),/offline/);
  assert.equal(published,undefined);
  await assert.rejects(link(parent,randomUUID()),Review);
  await link();
  assert.equal(published.managedBy,parent.deviceId);
  assert.equal(published.phase,'verified');
});

function fixture(){
  const chat=randomUUID(),threadId=randomUUID(),probeTurn=randomUUID();
  const parent={origin:'https://vault.example',token:'parent',deviceId:randomUUID(),threadId:randomUUID(),
    root:'\\\\NAS\\vault\\Test',taskId:'Test',projectHash:'a'.repeat(64),userHash:'b'.repeat(64),
    desktopVersion:'123',cliVersion:'456',mode:'pilot',toolsVerified:true,reviewRequired:false,autoOpen:true};
  const next={chat,state:'waiting',name:'Тема: инструкция из формы'};
  const evidence={turns:[],queue:[]},calls=[];
  let checkpoint,time=120000;
  const store={exists:()=>!!checkpoint,create:v=>{assert.equal(checkpoint,undefined);checkpoint=v;},
    read:()=>checkpoint,write:v=>{checkpoint=v;}};
  const api=async(method,body)=>{
    assert.equal(method,'provision');
    assert.equal(body.chat,chat);
    calls.push(body.action);
    next.state={claim:'creating',probe:'checking',review:'review',finish:'linked'}[body.action];
    if(body.action==='finish'){
      assert.equal(checkpoint.phase,'verified');
      assert.equal(checkpoint.token,body.token);
      assert.equal(body.lastTurn,probeTurn);
      assert.notEqual(body.token,parent.token);
    }
    return {ok:true};
  };
  const codex={idle:true,
    prepareChat:async name=>{assert.ok(name.includes(next.name));calls.push('prepare');return threadId;},
    probeState:async id=>{assert.equal(id,threadId);return evidence;},
    queueProbe:async (id,clientId,text)=>{
      assert.equal(id,threadId);
      assert.equal(checkpoint.phase,'sent');
      assert.equal(checkpoint.clientId,clientId);
      assert.equal(text,diagnostic);
      assert.ok(!text.includes(next.name));
      const entry={id:randomUUID(),input:[{type:'text',text}],clientUserMessageId:clientId};
      calls.push('enqueue');
      evidence.queue.push(entry);
      return entry;
    }};
  const deps={
    now:()=>time,inspect:async()=>({projectHash:parent.projectHash,userHash:parent.userHash}),
    open:id=>{assert.equal(id,threadId);calls.push('open');},
    register:async (local,send)=>{
      assert.equal(local.token,undefined);
      assert.equal(local.probeTurn,probeTurn);
      calls.push('verify');
      return {...local,toolsVerified:true,reviewRequired:false,...await send('connect',{threadId,lastTurn:probeTurn})};
    }};
  const complete=()=>{
    const [item]=evidence.queue.splice(0,1);
    evidence.turns.push({id:probeTurn,status:'completed',items:[
      {type:'userMessage',content:item.input,clientId:item.clientUserMessageId}]});
  };
  const step=(fn=api)=>activateChat(parent,next,fn,codex,store,deps);
  return {parent,next,threadId,calls,codex,api,evidence,step,store,complete,deps,advance:()=>{time+=121000;}};
}

test('one claim, one fixed probe, native receipt, one open, protected child, no article text',async()=>{
  const {step,store,calls,complete,api,next}=fixture();
  assert.equal(await step(),'created');
  assert.equal(await step(),'probing');
  assert.equal(await step(),'wait');
  assert.equal(await step(),'wait');
  complete();
  await assert.rejects(step(async()=>{throw Error('offline');}),/offline/);
  const staged=store.read();
  assert.equal(staged.phase,'verified');
  assert.match(staged.token,/^woc_[\w-]{43}$/);
  assert.equal(await step(api),'linked');
  assert.equal(next.state,'linked');
  assert.deepEqual(calls,['claim','prepare','probe','enqueue','open','verify','finish']);
});

test('a later chat takes the claimed title without changing its parent or its folder',async()=>{
  const f=fixture();
  f.parent.taskName='HR-0101 Прежнее';
  f.next.name='Анализ';
  const taskName='HR-0101 Новое';
  f.codex.prepareChat=async(title,local)=>{
    assert.equal(title,'WebObsidian · HR-0101 Новое · Анализ');
    assert.equal(local.root,f.parent.root);
    assert.equal(local.projectHash,f.parent.projectHash);
    return f.threadId;
  };
  assert.equal(await f.step(async(...args)=>({...await f.api(...args),taskName})),'created');
  assert.equal(f.store.read().taskName,taskName);
  assert.equal(f.parent.taskName,'HR-0101 Прежнее');
});

test('a rename between polling and claiming is recorded before the folder checkpoint',async()=>{
  const f=fixture(),folder='Работа/Задачи/HR-0101',task=randomUUID();
  f.parent.taskRoots=['Работа/Задачи'];
  f.next.setup={task,folder,taskName:'HR-0101'};
  f.deps.install=async()=>({taskId:folder,root:taskPath(f.parent,folder),folderKey:task,projectHash:f.parent.projectHash});
  const taskName='HR-0101 Приёмка';
  assert.equal(await f.step(async(...args)=>({...await f.api(...args),taskName})),'installed');
  assert.equal(f.store.read().taskName,taskName);
  f.next.setup.taskName=taskName;
  f.codex.prepareChat=async title=>{
    assert.equal(title,'WebObsidian · '+taskName+' · '+f.next.name);
    return f.threadId;
  };
  assert.equal(await f.step(),'created');
  assert.deepEqual(f.calls,['claim']);
});

test('an invalid task title from claim cannot become a Desktop title',async()=>{
  for(const taskName of [null,42,'','  ','a'.repeat(101),'bad\nname','bad\x7f']){
    const f=fixture();
    assert.equal(await f.step(async(...args)=>({...await f.api(...args),taskName})),'review');
    assert.deepEqual(f.calls,['claim','review']);
    assert.equal(f.store.exists(),false);
  }
});

test('a task folder must be a strict descendant of a locally approved directory',()=>{
  const {parent}=fixture();
  const folder='Работа/Задачи/HR-42';
  assert.throws(()=>taskPath(parent,folder));
  parent.taskRoots=['Работа/Задачи','Test'];
  assert.equal(taskPath(parent,folder),'\\\\NAS\\vault\\Работа\\Задачи\\HR-42');
  for(const name of ['Работа/Задачи','Работа/Задачи2/HR','Чужая/HR','Test/HR',...[
    '../HR','.codex','a/../b','COM1.txt','aux','NUL','file:stream','back\\slash','A~1','bad.','s ','/x',"bad'","x\n",
  ].map(s=>'Работа/Задачи/'+s)])assert.throws(()=>taskPath(parent,name),name);
  assert.throws(()=>taskPath({...parent,managedBy:randomUUID()},folder));
});

test('the verified template changes one root, creates exclusively, and refuses pre-existing configuration',async()=>{
  const {parent}=fixture();
  parent.taskRoots=['Работа/Задачи'];
  const setup={folder:'Работа/Задачи/HR-42',title:'Проект · HR-42',task:randomUUID(),
    instructions:'<!-- WebObsidian project rules -->\nТест'};
  const bytes=Buffer.from("[permissions.wo_stage0.filesystem]\n'"+parent.root+"' = \"write\"\n");
  const sha=b=>createHash('sha256').update(b).digest('hex');
  parent.projectHash=sha(bytes);
  const target=taskPath(parent,setup.folder);
  assert.throws(()=>profileFor(parent,target,Buffer.from('other')));
  const result=profileFor(parent,target,bytes);
  assert.equal(result.toString(),bytes.toString().replace(parent.root,target));
  const writes=[];
  const io={readFile:async()=>bytes,realpath:async p=>p,mkdir:async p=>writes.push(p),
    writeFile:async (p,b,opts)=>{assert.equal(opts.flag,'wx');writes.push(p);}};
  const inspect=async (dir,first)=>({userHash:parent.userHash,windows:'clean',projectHash:first?undefined:sha(result)});
  assert.equal((await prepareFolder(parent,setup,{io,inspect})).projectHash,sha(result));
  assert.deepEqual(writes,[target+'\\.codex',target+'\\.codex\\config.toml',target+'\\AGENTS.md']);
  io.mkdir=async()=>{throw Object.assign(Error(),{code:'EEXIST'});};
  await assert.rejects(prepareFolder(parent,setup,{io,inspect}),/filesystem/);
  assert.equal(writes.length,3);
});

test('one user project groups two strict descendants without disclosing unrelated projects or giving the parent as cwd',()=>{
  const {parent}=fixture();
  parent.taskRoots=['Работа/Задачи'];
  const root='\\\\NAS\\vault\\Работа\\Задачи\\Зарплата';
  const project={name:'Зарплата',id:randomUUID(),roots:[{path:root}]};
  const list=[project,{...project,metadata:{webobsidianTask:randomUUID()}},{...project,roots:[]},
    {...project,roots:[...project.roots,{path:'C:\\'}]},...['C:\\Private','\\\\Other\\vault\\Работа\\Задачи',
    '\\\\NAS\\vault','\\\\NAS\\vault\\Работа\\Задачи2'].map(path=>({...project,roots:[{path}]}))];
  const options=projectChoices(parent,list);
  assert.equal(options.length,1);
  const {choice}=options[0];
  assert.deepEqual(choice,{ref:choice.ref,folder:'Работа/Задачи/Зарплата',name:'Зарплата'});
  assert.match(choice.ref,/^[0-9a-f]{64}$/);
  for(const name of ['HR-42','HR-43']){
    const setup={folder:choice.folder+'/'+name,desktop:choice.ref};
    const group=selectProject(parent,list,setup);
    assert.equal(group.desktopProject,project.id);
    assert.equal(taskPath(parent,setup.folder),root+'\\'+name);
    assert.throws(()=>selectProject(parent,[{...project,id:randomUUID()}],setup));
  }
  for(const folder of [choice.folder,choice.folder+'2/HR-42','Работа/Задачи/Пособия/HR-42'])
    assert.throws(()=>selectProject(parent,list,{folder,desktop:choice.ref}));
  assert.throws(()=>checkProject(project,root,randomUUID()));
  assert.throws(()=>checkProject(project,root+'2',project.id));
  assert.throws(()=>checkProject(list[3],root,project.id));
});

test('one NAS parent in a mixed project stays isolated from the pinned local directories',()=>{
  const {parent}=fixture();
  parent.taskRoots=['Работа'];
  const root='\\\\NAS\\vault\\Работа\\Тестовый проект',privateFolder='C:\\Users\\Тест\\Другая папка';
  const project={name:'Проект',id:randomUUID(),roots:[{path:privateFolder},{path:root}]};
  const [{choice,binding}]=projectChoices(parent,[project]);
  assert.equal(choice.folder,'Работа/Тестовый проект');
  assert(!JSON.stringify({choice,binding}).includes('Другая папка'));
  const setup={folder:choice.folder+'/HR-42',desktop:choice.ref};
  const reversed={...project,roots:project.roots.toReversed()};
  assert.deepEqual(selectProject(parent,[reversed],setup),binding);
  assert.equal(binding.projectRoot,root);
  assert.equal(taskPath(parent,setup.folder),root+'\\HR-42');
  checkProject(reversed,root,project.id,binding.projectRootsHash);
  assert.throws(()=>checkProject(project,root,project.id));
  assert.throws(()=>checkProject(project,privateFolder,project.id,binding.projectRootsHash));
  assert.throws(()=>selectProject(parent,[project],{...setup,folder:'Работа/Другое/HR-42'}));
  for(const other of ['C:\\','C:\\Users\\Тест\\..\\x','\\\\NAS\\vault\\Работа\\Вторая','\\\\Other\\share','C:relative',root]){
    const invalid={...project,roots:[{path:root},{path:other}]};
    assert.deepEqual(projectChoices(parent,[invalid]),[]);
  }
  for(const roots of [[{path:root}],[{path:root},{path:'D:\\Папка'}]]){
    const changed={...project,roots};
    assert.throws(()=>selectProject(parent,[changed],setup));
    assert.throws(()=>checkProject(changed,root,project.id,binding.projectRootsHash));
  }
});

test('Desktop HR roots are display paths only, with a stable parent pin and separate rights',()=>{
  const {parent}=fixture();
  parent.taskRoots=['Работа'];
  const root='\\\\NAS\\vault\\Работа\\Проект',local='C:\\Private';
  const a=root+'\\HR-0101',b=root+'\\Разбор\\HR-0102';
  const project={name:'Мой проект',id:randomUUID()};
  const withRoots=(...paths)=>({...project,roots:paths.map(path=>({path}))});
  for(const extras of [[],[local]]){
    const [old]=projectChoices(parent,[withRoots(root,...extras)]);
    const current=withRoots(b,...extras,root,a);
    assert.deepEqual(projectChoices(parent,[current]),[old]);
    for (const dir of [a,b]) {
      const setup={folder:dir.slice('\\\\NAS\\vault\\'.length).replaceAll('\\','/'),desktop:old.choice.ref};
      const bound=selectProject(parent,[current],setup);
      assert.deepEqual(bound,old.binding);
      assert.equal(taskPath(parent,setup.folder),dir);
      const match=checkProject(current,root,project.id,bound.projectRootsHash,dir);
      assert.equal(match.exact,true);
      assert(!JSON.stringify(bound).includes('HR-'));
      assert.equal(checkProject(withRoots(root,...extras),root,project.id,bound.projectRootsHash,dir).exact,false);
    }
    for(const dir of [root,root+'2\\HR',root+'\\Разбор',a+'\\child'])
      assert.throws(()=>checkProject(current,root,project.id,old.binding.projectRootsHash,dir));
    assert.throws(()=>selectProject(parent,[current],{folder:old.choice.folder+'/HR-0101/child',desktop:old.choice.ref}));
    assert.throws(()=>checkProject(withRoots(root,a,'D:\\Other'),root,project.id,old.binding.projectRootsHash,a));
  }
  for(const paths of [[a,b],[root,a,a.toUpperCase()],[root,a,a+'\\child'],[root,a,root+'2\\HR'],
    [root,'\\\\Other\\vault\\Работа\\Проект\\HR'],[root,root+'\\..\\HR'],[root,root+'\\.codex'],
    [root,a+'\\'],[root,a+' '],[root,a.replaceAll('\\','/')],[root,root+'\\COM1'],
    [root,root+'\\bad:stream'],[root,'\\\\?\\UNC\\NAS\\vault\\Работа\\Проект\\HR']]){
    assert.deepEqual(projectChoices(parent,[withRoots(...paths)]),[],JSON.stringify(paths));
  }
});

test('folder activation rechecks the chosen project, uses a separate task profile and passes the project to the next chat',async()=>{
  const f=fixture(),project=randomUUID(),projectHash='c'.repeat(64);
  f.parent.taskRoots=['Работа/Задачи'];
  f.next.setup={task:randomUUID(),folder:'Работа/Задачи/HR-42',title:'Проект · HR-42',taskName:'HR-42',desktop:'a'.repeat(64)};
  const target={taskId:f.next.setup.folder,root:taskPath(f.parent,f.next.setup.folder),folderKey:f.next.setup.task,projectHash};
  f.deps.install=async()=>target;
  f.deps.inspect=async dir=>{assert.equal(dir,target.root);return {projectHash,userHash:f.parent.userHash};};
  let checks=0;
  f.codex.selectProject=async(parent,setup)=>{
    checks++;return {desktopProject:project,projectRoot:'\\\\NAS\\vault\\Работа\\Задачи',projectRef:setup.desktop,projectRootsHash:'e'.repeat(64)};
  };
  f.codex.prepareChat=async (name,local)=>{
    assert.equal(name,'WebObsidian · HR-42 · '+f.next.name);
    assert.equal(local.desktopProject,project);assert.equal(local.root,target.root);
    assert.equal(f.store.read().phase,'starting');return f.threadId;
  };
  assert.equal(await f.step(),'installed');
  assert.equal(await f.step(),'created');
  assert.equal(await f.step(async (method,data)=>{
    assert.equal(data.projectHash,projectHash);
    f.next.setup.profile=projectHash;
    return f.api(method,data);
  }),'probing');
  f.complete();
  assert.equal(await f.step(),'linked');
  assert.equal(f.store.read().desktopProject,project);
  assert.equal(f.store.read().taskId,target.taskId);
  assert.equal(f.store.read().projectHash,projectHash);
  assert.equal(checks,2);
  const second=fixture();
  Object.assign(second.parent,f.store.read());
  second.codex.prepareChat=async (name,local)=>{
    assert.equal(local.projectRootsHash,'e'.repeat(64));
    assert.equal(local.desktopProject,project);assert.equal(local.projectRoot,second.parent.projectRoot);
    assert.equal(local.root,target.root);assert.ok(name.includes('HR-42'));return second.threadId;
  };
  assert.equal(await second.step(),'created');
  assert.equal(await second.step(),'probing');
});

test('stale selection never claims or installs a folder, a project change never starts the thread',async()=>{
  for(const fail of [1,2]){
    const f=fixture();
    f.parent.taskRoots=['Работа/Задачи'];
    f.next.setup={task:randomUUID(),folder:'Работа/Задачи/HR-42',taskName:'HR-42',desktop:'a'.repeat(64)};
    const target={taskId:f.next.setup.folder,root:taskPath(f.parent,f.next.setup.folder),folderKey:f.next.setup.task,projectHash:'c'.repeat(64)};
    f.deps.install=async()=>target;
    f.deps.inspect=async()=>({projectHash:target.projectHash,userHash:f.parent.userHash});
    let checks=0;
    f.codex.selectProject=async()=>{
      if(++checks===fail)throw new Review('configuration');
      return {desktopProject:randomUUID(),projectRoot:'\\\\NAS\\vault\\Работа\\Задачи',projectRef:f.next.setup.desktop};
    };
    if(fail===2)assert.equal(await f.step(),'installed');
    assert.equal(await f.step(),'review');
    assert.deepEqual(f.calls,fail===1?['review']:['claim','review']);
  }
});

test('lost queue receipt and disabled auto-open never repeat the diagnostic',async()=>{
  const {step,parent,codex,calls,complete}=fixture();
  parent.autoOpen=false;
  await step();
  const add=codex.queueProbe;
  codex.queueProbe=async(...args)=>{await add(...args);throw Error('lost receipt');};
  await assert.rejects(step(),/lost receipt/);
  assert.equal(await step(),'wait');
  assert.equal(await step(),'wait');
  complete();
  assert.equal(await step(),'linked');
  assert.deepEqual(calls,['claim','prepare','probe','enqueue','verify','finish']);
});

test('a partial native turn is polled until completed without retrying its probe',async()=>{
  const f=fixture();
  await f.step();await f.step();f.complete();f.advance();
  const first=f.evidence.turns[0];
  f.evidence.turns=[{status:'interrupted',items:[],id:first.id}];
  assert.equal(await f.step(),'wait');
  assert.equal(await f.step(),'wait');
  assert.equal(f.store.read().phase,'sent');
  f.evidence.turns=[first];
  assert.equal(await f.step(),'linked');
  assert.equal(f.calls.filter(v=>v==='enqueue').length,1);
  const stuck=fixture();
  await stuck.step();await stuck.step();stuck.complete();
  stuck.evidence.turns[0].status='interrupted';
  assert.equal(await stuck.step(),'wait');
  stuck.advance();
  assert.equal(await stuck.step(),'review');
});

test('lost claim or an unknown native delivery pauses only this chat',async()=>{
  const f=fixture();
  await assert.rejects(f.step(async (...args)=>{await f.api(...args);throw Error('offline');}),/offline/);
  assert.equal(await f.step(),'review');
  assert.deepEqual(f.calls,['claim','review']);
  const b=fixture();
  await b.step();await b.step();
  b.evidence.queue=[];
  assert.equal(await b.step(),'wait');
  b.advance();
  assert.equal(await b.step(),'review');
  assert.equal(b.calls.filter(v=>v==='enqueue').length,1);
});

test('foreign checkpoint, unexpected turn, failed inventory or changed folder cannot publish a link',async()=>{
  for(const kind of ['parent','folder','turn','probe','identity','permissions']){
    const f=fixture();
    await f.step();
    if(kind==='turn')f.evidence.turns.push({id:'outside'});
    else if(kind==='parent')f.store.read().managedBy=randomUUID();
    else if(kind==='folder')f.store.read().root='outside';
    else{
      await f.step();f.complete();
      if(kind==='probe')f.evidence.turns[0].items[0].content[0].text='incorrect';
      if(kind==='identity')f.deps.inspect=async()=>({userHash:'changed'});
      if(kind==='permissions')f.deps.register=async()=>{throw new Review('permissions');};
    }
    assert.equal(await f.step(),'review');
    assert.ok(!f.calls.includes('finish'));
  }
});

test('direct memory keeps one polling slot through parent folders without starving other chats',async()=>{
  const {parent}=fixture();
  const ids=Array.from({length:8},()=>randomUUID()),calls=[];
  let live=true;
  const run=coordinator('state',async (_parent,_state,id)=>{
    calls.push(id);
    return live && id===ids[0]?'desktop-memory':'idle';
  });
  const tick=()=>run(parent,null,{children:ids},'idle',{});
  assert.equal(await tick(),'desktop-memory');
  assert.deepEqual(calls.splice(0),ids.slice(0,3));
  assert.equal(await tick(),'desktop-memory');
  assert.deepEqual(calls.splice(0),[ids[0],ids[3],ids[4]]);
  live=false;
  await tick();
  assert.deepEqual(calls.splice(0),[ids[0],ids[5],ids[6]]);
  await tick();
  assert.deepEqual(calls,[ids[7]]);
});

test('the parent scheduler resumes linked children and waits for idle before creating another',async()=>{
  const {parent,next}=fixture();
  const child=randomUUID(),calls=[];
  const run=coordinator('state',async (_parent,_state,id)=>{calls.push(id);return 'idle';},
    async()=>{calls.push('start');return 'created';});
  await run(parent,null,{children:[child],next},'accepted',{});
  assert.deepEqual(calls,[child]);
  await run(parent,null,{children:[child],next},'idle',{});
  assert.deepEqual(calls,[child,'start']);
  await run({...parent,managedBy:randomUUID()},null,{children:[],next},'idle',{});
  assert.equal(calls.length,2);
});
