import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseCanvas, serializeCanvas, readCanvas} from '../src/lib/canvas';

const node = {id:'a', type:'text', text:'Решение', x:0, y:0, width:120, height:90,
  styleAttributes:{shape:'diamond', custom:[1,2]}, extra:{flag:true}};
const board = {metadata:{version:'1.0-1.0', startNode:'a', frontmatter:{tags:['тест']}}, custom:true,
  nodes:[node],edges:[{id:'e',fromNode:'a',toNode:'a',styleAttributes:{custom:'x'}}]};

test('preserves extensions and missing optional arrays',()=>{
  for (const input of [board,{metadata:board.metadata},{nodes:[node]}]) {
    assert.deepEqual(JSON.parse(serializeCanvas({...parseCanvas(JSON.stringify(input))})),input);
  }
});
test('zero-sized images render at the default size and retain their stored dimensions until resized',()=>{
  const image = {id:'image', type:'file', file:'photo.PNG', x:40, y:20, width:0, height:0};
  const data = readCanvas(JSON.stringify({nodes:[node,image]}));
  const card = data.nodes[1];
  assert.deepEqual([card.width,card.height],[300,200]);
  data.nodes[0] = {...node,text:'Updated'};
  data.nodes[1] = {...card,x:80};
  assert.deepEqual(JSON.parse(serializeCanvas(data)).nodes[1],{...image,x:80});
  data.nodes.push({...card,id:'copy'});
  data.nodes[1] = {...card,width:400};
  const saved = JSON.parse(serializeCanvas(data)).nodes;
  assert.deepEqual([saved[1].width,saved[1].height],[400,200]);
  assert.deepEqual([saved[2].width,saved[2].height],[300,200]);
  for (const invalid of [{...node,width:0},{...image,file:'note.md'},{...image,height:-1}]) {
    assert.throws(()=>readCanvas(JSON.stringify({nodes:[invalid]})));
  }
});

test('isolates malformed cards and retains their connections across edits and reloads',()=>{
  const bad = {...node,id:'bad',type:'unknown',extra:{field:42}};
  const input = {...board,nodes:[node,bad,null,{...node,id:'valid'}],
    edges:[...board.edges,{id:'link',fromNode:'bad',toNode:'valid'}]};
  const data = readCanvas(JSON.stringify(input),{recoverEntries:true});
  assert.deepEqual(data.nodes.map(n=>n.id),['a','valid']);
  assert.deepEqual(data.edges,board.edges);
  const saved = serializeCanvas({...data,nodes:[{...node,text:'Changed'},data.nodes[1]]});
  assert.deepEqual(JSON.parse(saved),{...input,nodes:[{...node,text:'Changed'},...input.nodes.slice(1)]});
  assert.deepEqual(JSON.parse(serializeCanvas(parseCanvas(saved))),JSON.parse(saved));
});

test('rejects unsafe editor inputs',()=>{
  for(const raw of ['{','{}','null','{"nodes":null}','{"nodes":[],"unknown":9007199254740993}',JSON.stringify({nodes:[node,node]}),
    JSON.stringify({nodes:[{...node,width:-1}]}),JSON.stringify({nodes:[{...node,type:'future'}]})]){
    assert.throws(()=>readCanvas(raw));
  }
});

test('draft recovery and conflict validation preserve advanced fields',async()=>{
  const {DocumentSession}=await import('../src/lib/drafts/session');
  const {validateConflictResult}=await import('../src/lib/conflicts');
  let draft='';
  const session=new DocumentSession({path:'test.canvas',scopeId:'test',writerId:'one',content:JSON.stringify(board),version:'v1'},{
    put:async record=>{draft=record.content;},remove:async()=>true,write:async()=>({version:'v2'}),
  });
  const updated=readCanvas(session.content);
  updated.nodes[0]={...node,text:'Изменено'};
  session.edit(serializeCanvas(updated));
  await session.flush();
  validateConflictResult('test.canvas',draft);
  assert.deepEqual(readCanvas(draft),updated);
  session.dispose();
});

import {route, edgeAnchors, outline, shapes, arrows, marker,alignment} from '../../server/src/services/canvasGeometry';
test('native null style defaults override legacy text alignment without losing unknown fields',()=>{
  const data=readCanvas(JSON.stringify({...board,nodes:[{...node,textAlign:'right',styleAttributes:{textAlign:null,shape:null,other:'kept'}}]}));
  assert.equal(alignment(data.nodes[0]),'left');
  assert.equal(outline(data.nodes[0]).shape,'rectangle');
  assert.deepEqual(readCanvas(serializeCanvas(data)),data);
});
test('right-angle connections stay outside fixed ports facing away from their targets',()=>{
  const source = {...node,y:300};
  const target = {...node,x:480,styleAttributes:{}};
  const square = {pathfindingMethod:'square'};
  const edge = {fromSide:'left',toSide:'top',styleAttributes:square} as const;
  const result = route(edge,source,target,[source,target]);
  assert.equal(result.d,'M0 345 L-18 345 L-18 -18 L540 -18 L540 0');
  assert.equal(result.mid.y,-18);
  const reversed = route({...edge,fromSide:'top',toSide:'left'},target,source,[source,target]);
  assert.equal(reversed.d,'M540 0 L540 -18 L-18 -18 L-18 345 L0 345');
  const direct = route({...edge,fromSide:'right',toSide:'bottom'},source,target,[source,target]);
  assert.equal(direct.d,'M120 345 L138 345 L540 345 L540 108 L540 90');
});

test('all shapes and markers have distinct geometry',()=>{
  assert.equal(new Set(shapes.map(shape=>JSON.stringify(outline({...node,styleAttributes:{shape}})))).size,8);
  assert.equal(new Set(arrows.map(arrow=>JSON.stringify(marker(arrow)))).size,9);
});
test('public renderer honors alignment and only known styles',async()=>{
  const {renderCanvasHtml}=await import('../../server/src/services/rendercanvas');
  const html=await renderCanvasHtml(JSON.stringify({
    nodes:[{...node,textAlign:'right',styleAttributes:{shape:'diamond',textAlign:'center'},color:'red;position:fixed'},
      {...node,id:'b',x:400,styleAttributes:{shape:'bad" onclick="alert(1)'}}],
    edges:[{...board.edges[0],toNode:'b',label:'<b>test</b>',styleAttributes:{path:'short-dashed',arrow:'blunt',pathfindingMethod:'direct'}}],
  }),()=>'',{renderText:async()=>''});
  assert.match(html,/canvas-shape-diamond/);
  assert.match(html,/text-align:center/);
  assert.match(html,/stroke-dasharray="6 4"/);
  assert.match(html,/marker-end="url\(#cv-blunt\)"/);
  assert.match(html,/&lt;b&gt;test&lt;\/b&gt;/);
  assert.doesNotMatch(html,/onclick|position:fixed/);
});
test('Russian pack covers the Canvas controls',async()=>{
  const {readFile}=await import('node:fs/promises');
  const {parseLanguagePack}=await import('../src/lib/i18n/pack');
  const {catalog}=await import('../src/lib/i18n/catalog');
  const pack=parseLanguagePack(await readFile(new URL('../../translations/ru.txt',import.meta.url),'utf8'));
  for(const key of Object.keys(catalog).filter(k=>k.startsWith('canvas.'))) assert.ok(pack.translations[key],key);
});
test('floating side moves independently of fixed end',()=>{
  const edge={fromSide:'left',fromFloating:true,toSide:'top'} as const;
  const right=edgeAnchors(edge,node,{...node,x:400});
  const left=edgeAnchors(edge,node,{...node,x:-400});
  assert.equal(right.fromSide,'right');
  assert.equal(left.fromSide,'left');
  assert.equal(right.toSide,'top');
  assert.equal(left.toSide,'top');
});
test('A* avoids an intervening card and preserves the style on fallback',()=>{
  const edge={fromSide:'right',toSide:'left',styleAttributes:{pathfindingMethod:'a-star'}} as const;
  const target={...node,x:500};
  const obstacle={...node,x:220,y:-20,height:140};
  const path=route(edge,node,target,[node,target,obstacle]);
  assert.ok(path.mid.y<=-20 || path.mid.y>=120,path.d);
  const blocked=route(edge,node,target,[node,target,{...obstacle,x:130}]);
  assert.equal(blocked.d,route(edge,node,target,[],true).d);
  assert.equal(edge.styleAttributes.pathfindingMethod,'a-star');
});

import {projectGroups,withMembers} from '../../server/src/services/canvasGroups';
import {transformSelection,neighbor,resizeInDirection} from '../src/lib/canvasCommands';
import {autoEdges,linkedNotes,updateFloatingSides} from '../src/lib/canvasLinks';
test('regenerates only automatic edges and deduplicates linked notes',()=>{
  const nodes=[{...node,type:'file',file:'A.md'},{...node,id:'b',type:'file',file:'B.md',x:200}];
  const data=readCanvas(JSON.stringify({nodes,edges:[]}));
  const links=[{path:'A.md',autoTargets:['B.md'],outgoing:[{path:'B.md',target:'B'},{path:'B.md',target:'B'}],incoming:[]}];
  const edges=autoEdges(data,links);
  assert.equal(edges[0].id,'afeab');
  assert.deepEqual(autoEdges({...data,edges},links),edges);
  assert.deepEqual(autoEdges({...data,edges},[{...links[0],autoTargets:[]}]),[]);
  const manual={...edges[0],id:'manual'};
  assert.deepEqual(autoEdges({...data,edges:[manual]},links),[manual]);
  assert.deepEqual(linkedNotes(links,'pullOutgoing','Board.canvas'),['B.md']);
});
test('collapsed nested groups project external edges without rewriting stored endpoints',()=>{
  const group={id:'g',type:'group',x:-50,y:-50,width:300,height:300,collapsed:true};
  const inner={...group,id:'inner',x:-10,y:-10,width:160,height:150};
  const nodes=[group,inner,node,{...node,id:'b',x:400}];
  const edges=[{...board.edges[0],toNode:'b'}];
  const visible=projectGroups(nodes,edges);
  assert.deepEqual(visible.nodes.map(n=>n.id),['g','b']);
  assert.equal(visible.edges[0].fromNode,'g');
  assert.equal(edges[0].fromNode,'a');
  assert.deepEqual(projectGroups(nodes,edges,'a').nodes.map(n=>n.id),['g','inner','a','b']);
  assert.deepEqual([...withMembers(nodes,new Set(['g','inner']))],['g','inner','a']);
});
test('mirror changes only the relevant edge sides and swap preserves identity',()=>{
  const data=readCanvas(JSON.stringify({...board,nodes:[node,{...node,id:'b',x:400,width:180}],
    edges:[{...board.edges[0],toNode:'b',fromSide:'right',toSide:'left'}]}));
  const ids=new Set(['a','b']);
  const flipped=transformSelection(data,ids,'flipX')!;
  assert.equal(flipped.nodes[0].x,460);
  assert.equal(flipped.edges[0].fromSide,'left');
  assert.equal(flipped.edges[0].toSide,'right');
  assert.equal(data.edges[0].fromSide,'right');
  const swapped=transformSelection(data,ids,'swap')!;
  assert.equal(swapped.nodes[0].id,'a');
  assert.equal(swapped.nodes[0].width,180);
  assert.equal(swapped.nodes[0].x,400);
});
test('public view and description omit collapsed content',async()=>{
  const {renderCanvasHtml,canvasDescription,canvasFirstImage}=await import('../../server/src/services/rendercanvas');
  const group={id:'g',type:'group',label:'Group',x:-50,y:-50,width:300,height:300,collapsed:true};
  const raw=JSON.stringify({nodes:[group,node,{...node,id:'img',type:'file',file:'hidden.png'},
    {...node,id:'b',x:400,text:'Visible'}],edges:[{...board.edges[0],toNode:'b'}]});
  const html=await renderCanvasHtml(raw,()=>'',{renderText:async text=>text});
  assert.match(html,/canvas-collapsed/);
  assert.match(html,/Visible/);
  assert.doesNotMatch(html,/Решение|hidden.png/);
  assert.equal(canvasDescription(raw),'Visible');
  assert.equal(canvasFirstImage(raw),null);
});

import {startSlide,stepSlide,slideChoices} from '../src/lib/canvasPresentation';

test('presentation follows Advanced Canvas label order, cycles and resumes on a valid slide',()=>{
  const data=parseCanvas(JSON.stringify({...board,nodes:[node,{...node,id:'b'},{...node,id:'c'}],edges:[
    {id:'ten',fromNode:'a',toNode:'c',label:'10',fromSide:'top',fromEnd:'arrow'},
    {id:'two',fromNode:'a',toNode:'b',label:'2'},
    {id:'cycle',fromNode:'c',toNode:'a'},
    {id:'plain',fromNode:'a',toNode:'b',toEnd:'none'},
    {id:'broken',fromNode:'a',toNode:'missing',label:'1'},
  ]}));
  assert.deepEqual(slideChoices(data,'a').map(edge=>edge.id),['ten','two','plain']);
  const start=startSlide(data)!;
  const second=stepSlide(data,start,'next');
  const loop=stepSlide(data,second,'next');
  const end=stepSlide(data,loop,'next');
  assert.deepEqual(end.map(step=>step.node),['a','c','a','b']);
  assert.deepEqual(stepSlide(data,end,'previous'),loop);
  assert.deepEqual(stepSlide(data,start,{edge:'ten'}).at(-1)?.node,'c');
  assert.equal(stepSlide(data,start,{side:'top'}).at(-1)?.node,'c');
  assert.equal(stepSlide(data,end,'next'),end);
  assert.equal(stepSlide(data,end,{side:'right'}),end);
  assert.equal(startSlide(data,end),end);
  assert.deepEqual(startSlide({...data,nodes:[node]},end),start);
  assert.equal(startSlide({...data,metadata:{startNode:'missing'}}),undefined);
});

import {duplicatePortalEdges,extractSelection,loadPortals,portalDimensions,portalId,projectPortals} from '../src/lib/canvasPortals';
import {saveExtraction,extractionPath} from '../src/lib/canvasExtraction';
import {layoutPages,pinned,pdfPage} from '../src/lib/canvasPdf';

test('portals project nested nodes without copying them and stop cycles and missing files',async()=>{
  const portal={...node,id:'p',type:'file' as const,file:'B.canvas',portal:true,width:600,height:400};
  const source={nodes:[portal,{...portal,id:'missing',file:'missing.canvas'}],edges:[]};
  const nested={nodes:[node,{...portal,id:'back',file:'A.canvas',x:200,width:2400,height:1180}],edges:[{id:'inner',fromNode:'a',toNode:'back'}]};
  const reads:string[]=[];
  const trees=await loadPortals('A.canvas',source.nodes,async path=>{
    reads.push(path);
    if(path!=='B.canvas')throw Error('missing');
    return JSON.stringify(nested);
  });
  assert.deepEqual(reads,['B.canvas','missing.canvas']);
  const scene=projectPortals(source.nodes,trees);
  assert.equal(scene.status.get(portalId('p','back')),'cycle');
  assert.equal(portalDimensions(trees.get('p')!)?.width,500);
  assert.equal(nested.nodes[1].width,2400);
  assert.equal(scene.status.get('missing'),'missing');
  assert.equal(scene.edges[0].fromNode,'acportal||p||a');
  assert.equal(scene.nodes.length,2);
  assert.equal(source.nodes.length,2);
});

test('extraction retains group contents, both directions, slide start and original extension data',()=>{
  const group={id:'g',type:'group' as const,x:-20,y:-20,width:200,height:200,collapsed:true};
  const src=parseCanvas(JSON.stringify({...board,nodes:[group,node,{...node,id:'b',x:500}],edges:[
    {id:'in',fromNode:'b',toNode:'a',label:'incoming'},
    {id:'out',fromNode:'a',toNode:'b',color:'5'},
    {id:'internal',fromNode:'a',toNode:'a'},
  ]}));
  const {child,parent,portal}=extractSelection(src,new Set(['g']),'Lab/A.canvas','Lab/B.canvas','p');
  assert.deepEqual(child.nodes.map(n=>n.id),['g','a']);
  assert.equal(child.edges[0].id,'internal');
  assert.equal(parent.metadata?.startNode,'p');
  assert.equal(child.metadata?.startNode,'a');
  assert.equal(parent.metadata?.frontmatter,src.metadata?.frontmatter);
  assert.equal(parent.edges.length,0);
  assert.deepEqual(portal.interdimensionalEdges,[
    {...src.edges[0],toNode:'acportal||p||a'},{...src.edges[1],fromNode:'acportal||p||a'},
  ]);
  assert.equal(extractionPath('Lab/A.canvas','Проект.canvas'),'Lab/Проект.canvas');
  assert.equal(extractionPath('Lab/A.canvas','../доска'),undefined);
  assert.deepEqual(readCanvas(serializeCanvas(parent)),parent);
  const copied=duplicatePortalEdges(portal,new Map([['p','newP'],['b','newB']]),()=>crypto.randomUUID());
  assert.deepEqual(copied.map(e=>[e.fromNode,e.toNode]),[['newB','acportal||newP||a'],['acportal||newP||a','newB']]);
  assert.deepEqual(duplicatePortalEdges(portal,new Map([['p','newP']]),()=>crypto.randomUUID()),[]);
});

test('save extraction verifies the new file before the versioned source write and preserves it when the second write fails',async()=>{
  const src=readCanvas(JSON.stringify(board));
  const {parent,child}=extractSelection(src,new Set(['a']),'A.canvas','B.canvas','p');
  for(const failure of ['create','verify','concurrent','source','none']){
    let copy='',original=serializeCanvas(src),accepted=false,current=true;
    const writes:string[]=[];
    const result=await saveExtraction('A.canvas','old','B.canvas',child,parent,{
      current:()=>current,
      read:async()=>{if(failure==='concurrent')current=false;return {content:failure==='verify'?'{}':copy,version:'new'};},
      write:async(path,content,version)=>{
        writes.push(path+':'+version);
        if(path==='B.canvas'){
          if(failure==='create')throw Object.assign(Error(),{status:409});
          copy=content;
        }else{
          if(failure==='source')throw Object.assign(Error(),{status:409});
          original=content;
        }
        return {version:'new'};
      },
      accept:()=>{accepted=true;},
    });
    assert.equal(result,failure==='none'?'saved':failure==='create'?'exists':'copy');
    assert.equal(accepted,failure==='none');
    assert.equal(original,serializeCanvas(failure==='none'?parent:src));
    assert.deepEqual(writes,['B.canvas:',...(['source','none'].includes(failure)?['A.canvas:old']:[])]);
    if(failure!=='create')assert.equal(copy,serializeCanvas(child));
  }
});

test('PDF pages retain their aspect ratios, order and pinned subpaths',()=>{
  const pages=layoutPages('Doc.pdf',[{x:0,y:0,width:900,height:1200},{x:0,y:0,width:1200,height:900}],
    {x:500,y:40},-1,()=>crypto.randomUUID());
  assert.deepEqual(pages.map(n=>[pdfPage(n),pinned(n),n.ratio,n.y]),[[1,true,.75,40],[2,true,4/3,1300]]);
  assert.equal(pages[1].subpath,'#page=2&pinned=true');
});

import {activeStyles,appearanceOf,boardClasses,importAppearance,mergeAppearance,paletteColor,readAppearance} from '../src/lib/canvasAppearance';
import {canvasApi,openCanvasChannel} from '../src/lib/canvasEvents';

test('style rules respect board classes, reject unsafe keys and leave unknown extensions intact',()=>{
  const data=readCanvas(JSON.stringify({...board,metadata:{frontmatter:{cssclasses:['project','x y','theme-dark','project',42]}}}));
  const style={target:'node',key:'priority-level',value:'high',light:'#0055aa',dark:'#aaccff',label:'Priority',boardClass:'project',width:4};
  const {customStyles}=readAppearance({customStyles:[style,{...style,key:'__proto__'},{...style,key:'shape'},{...style,key:'onClick',light:'url(bad.png)'}]});
  const classes=boardClasses(data);
  assert.deepEqual(classes,['project']);
  const active=activeStyles(customStyles,classes,'node');
  const item={...data.nodes[0],styleAttributes:{priorityLevel:'high',custom:['keep']}};
  assert.deepEqual(appearanceOf(item,active,'light'),{color:'#0055aa',width:4,attributes:{'data-priority-level':'high'}});
  assert.equal(appearanceOf(item,active,'dark').color,'#aaccff');
  assert.equal(appearanceOf(item,activeStyles(customStyles,[],'node'),'dark').color,undefined);
  assert.deepEqual(item.styleAttributes.custom,['keep']);
});

test('Advanced Canvas imports only supported styles, templates and numbered colors',()=>{
  const settings=readAppearance({colors:['#112233','bad','#334455']});
  const css=importAppearance(`/* @advanced-canvas-edge-style
key: importance
label: Importance
options:
  - value: null
    label: Default
  - value: urgent
    label: Urgent
*/
body { --canvas-color-8: 30, 60, 90; --canvas-color-11: #abc123; --canvas-color-10: url(bad); }
body { display: none; }`,true);
  assert.deepEqual(css.colors,{8:'#1e3c5a',11:'#abc123'});
  assert.deepEqual(css.styles,[{key:'importance',label:'Urgent',target:'edge',value:'urgent'}]);
  const next=mergeAppearance(settings,css);
  assert.deepEqual(next.colors,['#112233','#1e3c5a','#334455','','#abc123']);
  assert.equal(paletteColor('9',next.colors),'#334455');
  assert.equal(paletteColor('10',next.colors),undefined);
  const json=importAppearance(JSON.stringify({
    customNodeStyleAttributes:[{key:'status',options:[{label:'Ready',value:'ready'}]}],
    nodeTemplates:[{type:'text',label:'Test',color:'11',styleAttributes:{shape:'diamond',status:'ready',unknown:'x',border:'bad'}}],
  }),false);
  assert.deepEqual(json.templates[0].styleAttributes,{shape:'diamond',status:'ready',textAlign:'left'});
  assert.equal(json.templates[0].color,'11');
  assert.throws(()=>importAppearance('body{position:fixed}',true));
});

test('canvas event handles are scoped to a board and vault, isolated from edits and released on dispose',()=>{
  const client=canvasApi('scope',()=>true),other=canvasApi('other',()=>true);
  const log:string[]=[];
  let seen=0;
  other.api.on('open',()=>{seen++;});
  client.api.on('open',({board})=>{
    log.push(board.path);
    board.on('change',event=>log.push(event.reason+':'+event.nodes.updated.join()));
    board.on('close',()=>log.push('close'));
  });
  const source=readCanvas(JSON.stringify(board));
  const first=openCanvasChannel('scope','A.canvas',source);
  const handle=client.api.getActive()!;
  const views:number[]=[];
  handle.on('viewport',({viewport})=>{views.push(viewport.scale);viewport.scale=0;});
  first.viewport({tx:1,ty:2,scale:2});
  first.viewport({tx:1,ty:2,scale:2});
  assert.deepEqual(views,[2]);
  assert.equal(handle.viewport()?.scale,2);
  handle.snapshot()!.nodes[0].x=100;
  assert.equal(source.nodes[0].x,0);
  first.change({...source,nodes:[{...source.nodes[0],x:20}]},'edit');
  const second=openCanvasChannel('scope','B.canvas',source);
  assert.equal(handle.snapshot(),null);
  assert.equal(handle.viewport(),null);
  assert.throws(()=>handle.on('selection',()=>{}));
  second.change({...source,nodes:[{...source.nodes[0],x:40}]},'undo');
  client.dispose();
  second.close();
  assert.equal(seen,0);
  assert.deepEqual(log,['A.canvas','edit:a','close','B.canvas','undo:a']);
  other.dispose();
});

test('directional commands match desktop bounds and resize around the top-left corner',()=>{
  const base={...node,x:0,y:0,width:220,height:160};
  const target={...base,id:'b',x:450};
  const diagonal={...base,id:'c',x:280,y:170};
  const overlap={...base,id:'d',x:140};
  assert.equal(neighbor([base,diagonal,overlap,target],base,'right'),target);
  assert.equal(neighbor([base,diagonal],base,'right'),undefined);
  const resized=resizeInDirection(resizeInDirection(base,'left',20),'up',20);
  assert.deepEqual([resized.x,resized.y,resized.width,resized.height],[0,0,200,140]);
  assert.equal(resizeInDirection({...base,width:60},'left',20).width,60);
});

test('floating endpoints follow the opposite side and persist moved connections only',()=>{
  const base={...node,width:220,height:160,x:0,y:0};
  const b={...base,id:'b',x:480,y:0};
  const edge={id:'e',fromNode:base.id,toNode:b.id,fromSide:'right' as const,toSide:'right' as const,toFloating:true};
  const data={nodes:[base,b],edges:[edge]};
  assert.equal(edgeAnchors(edge,base,b).toSide,'left');
  assert.equal(updateFloatingSides(data,{...data,nodes:[{...base,text:'edit'},b]}).edges[0].toSide,'right');
  const moved=updateFloatingSides(data,{...data,nodes:[base,{...b,x:-480}]});
  assert.equal(moved.edges[0].toSide,'right');
  const movedAgain=updateFloatingSides(moved,data);
  assert.equal(movedAgain.edges[0].toSide,'left');
});
