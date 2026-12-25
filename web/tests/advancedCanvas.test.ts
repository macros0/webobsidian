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

import {route, edgeAnchors, outline, shapes, arrows, marker} from '../../server/src/services/canvasGeometry';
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
import {transformSelection} from '../src/lib/canvasCommands';
import {autoEdges,linkedNotes} from '../src/lib/canvasLinks';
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

test('presentation orders numeric branches, follows cycles and resumes on a valid slide',()=>{
  const data=parseCanvas(JSON.stringify({...board,nodes:[node,{...node,id:'b'},{...node,id:'c'}],edges:[
    {id:'ten',fromNode:'a',toNode:'c',label:'10',fromSide:'top',fromEnd:'arrow'},
    {id:'two',fromNode:'a',toNode:'b',label:'2'},
    {id:'cycle',fromNode:'b',toNode:'a'},
    {id:'plain',fromNode:'a',toNode:'b',toEnd:'none'},
    {id:'broken',fromNode:'a',toNode:'missing',label:'1'},
  ]}));
  assert.deepEqual(slideChoices(data,'a').map(edge=>edge.id),['two','ten']);
  const start=startSlide(data)!;
  const second=stepSlide(data,start,'next');
  const loop=stepSlide(data,second,'next');
  const end=stepSlide(data,loop,'next');
  assert.deepEqual(end.map(step=>step.node),['a','b','a','c']);
  assert.deepEqual(stepSlide(data,end,'previous'),loop);
  assert.deepEqual(stepSlide(data,start,{edge:'ten'}).at(-1)?.node,'c');
  assert.equal(stepSlide(data,start,{side:'top'}).at(-1)?.node,'c');
  assert.equal(stepSlide(data,end,'next').at(-1)?.node,'a');
  assert.equal(stepSlide(data,end,{side:'right'}),end);
  assert.equal(startSlide(data,end),end);
  assert.deepEqual(startSlide({...data,nodes:[node]},end),start);
  assert.equal(startSlide({...data,metadata:{startNode:'missing'}}),undefined);
});
