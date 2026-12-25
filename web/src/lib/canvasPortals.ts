import {nodesBBox,readCanvas,type CanvasData,type CanvasEdge,type CanvasNode,type FileNode,type Rect} from './canvas';
import {projectGroups,withMembers} from '../../../server/src/services/canvasGroups';

export type PortalTree = {
  status:'ready'|'missing'|'cycle'|'limit';
  data?:CanvasData;
  children:Map<string,PortalTree>;
};
export const isPortal=(node:CanvasNode):node is FileNode & {portal:true}=>node.type==='file' && node.portal===true && /\.canvas$/i.test(node.file);
const prefix='acportal||';
export const portalId=(id:string,target:string)=>prefix+id+'||'+target;
export const portalOwner=(id:string)=>id.startsWith(prefix)?id.slice(prefix.length).split('||')[0]:undefined;

export function portalEdges(node:CanvasNode):CanvasEdge[] {
  if(node.type!=='file'||!Array.isArray(node.interdimensionalEdges))return [];
  return node.interdimensionalEdges.filter(e=>e && typeof e.id==='string' && typeof e.fromNode==='string' &&
    typeof e.toNode==='string' && (e.label===undefined || typeof e.label==='string'));
}

export function changeEdges(data:CanvasData,fn:(edge:CanvasEdge)=>CanvasEdge|undefined):CanvasData {
  const update=(edges:CanvasEdge[])=>edges.flatMap(edge=>fn(edge)??[]);
  return {...data,edges:update(data.edges),nodes:data.nodes.map(node=>{
    if(node.type!=='file'||!Array.isArray(node.interdimensionalEdges))return node;
    return {...node,interdimensionalEdges:update(node.interdimensionalEdges)};
  })};
}

export function duplicatePortalEdges(node:FileNode,ids:Map<string,string>,newId:()=>string) {
  const local=(id:string)=>{
    const owner=portalOwner(id);
    return owner?portalId(ids.get(owner)!,id.slice(prefix.length+owner.length+2)):ids.get(id)!;
  };
  return portalEdges(node).filter(e=>ids.has(portalOwner(e.fromNode)??e.fromNode)&&ids.has(portalOwner(e.toNode)??e.toNode))
    .map(e=>({...e,id:newId(),fromNode:local(e.fromNode),toNode:local(e.toNode)}));
}

export function connectEdge(data:CanvasData,edge:CanvasEdge):CanvasData {
  const from=portalOwner(edge.fromNode),to=portalOwner(edge.toNode);
  if(from && to)return data;
  const owner=from??to;
  if(!owner)return {...data,edges:[...data.edges,edge]};
  return {...data,nodes:data.nodes.map(node=>node.id===owner && isPortal(node)
    ?{...node,interdimensionalEdges:[...portalEdges(node),edge]}:node)};
}

export async function loadPortals(root:string,nodes:CanvasNode[],read:(file:string)=>Promise<string>,signal?:AbortSignal) {
  const files=new Map<string,Promise<CanvasData>>();
  const normalize=(file:string)=>file.replaceAll('\\','/').replace(/^\.\//,'').normalize('NFC').toLowerCase();
  let remaining=4000;
  async function visit(file:string,parents:Set<string>):Promise<PortalTree>{
    const key=normalize(file);
    const children=new Map<string,PortalTree>();
    if(parents.has(key))return {status:'cycle',children};
    if(signal?.aborted || parents.size>4 || remaining<=0 || (files.size>=64 && !files.has(key)))return {status:'limit',children};
    try {
      let pending=files.get(key);
      if(!pending){
        pending=read(file).then(raw=>readCanvas(raw,{recoverEntries:true}));
        files.set(key,pending);
      }
      const data=await pending;
      remaining-=data.nodes.length+data.edges.length+1;
      if(remaining<0)return {status:'limit',children};
      const next=new Set([...parents,key]);
      for(const node of data.nodes)if(isPortal(node))children.set(node.id,await visit(node.file,next));
      return {status:'ready',children,data};
    } catch {return {status:'missing',children};}
  }
  const result=new Map<string,PortalTree>();
  const parents=new Set([normalize(root)]);
  for(const node of nodes) {
    if(signal?.aborted)break;
    if(isPortal(node))result.set(node.id,await visit(node.file,parents));
  }
  return result;
}

export type PortalScene = {
  nodes:CanvasNode[];
  edges:CanvasEdge[];
  status:Map<string,PortalTree['status']>;
  scale:Map<string,number>;
  owners:Map<string,string>;
};

function portalLayer(tree:PortalTree) {
  const projection=projectGroups(tree.data!.nodes,tree.data!.edges);
  // A cyclic reference can carry an inflated frame from another editor. Its
  // preview is a placeholder, independent of the last saved size of that frame.
  const nodes=projection.nodes.map(node=>tree.children.get(node.id)?.status==='cycle'
    ?{...node,width:200,height:200}:node);
  return {...projection,nodes};
}

export function portalDimensions(tree:PortalTree) {
  const bounds=tree.data && nodesBBox(portalLayer(tree).nodes);
  return bounds?portalFrame(bounds):undefined;
}

export function projectPortals(nodes:CanvasNode[],trees:Map<string,PortalTree>):PortalScene {
  const scene:PortalScene={nodes:[],edges:[],status:new Map(),scale:new Map(),owners:new Map()};
  function project(frame:FileNode,tree:PortalTree,owner:string,factor:number) {
    scene.status.set(frame.id,tree.status);
    if(!tree.data)return;
    const layer=portalLayer(tree);
    const bounds=nodesBBox(layer.nodes);
    if(!bounds)return;
    const pad=Math.min(50*factor,frame.width/4,frame.height/4),header=pad;
    const scale=Math.min((frame.width-2*pad)/bounds.width,(frame.height-pad-header)/bounds.height);
    if(!Number.isFinite(scale)||scale<=0)return;
    const x=frame.x+(frame.width-bounds.width*scale)/2;
    const y=frame.y+header+(frame.height-header-pad-bounds.height*scale)/2;
    const local=(id:string)=>frame.id.startsWith(prefix)?frame.id+'||'+id:portalId(frame.id,id);
    for(const node of layer.nodes) {
      const id=local(node.id);
      const child={...node,id,x:x+(node.x-bounds.x)*scale,y:y+(node.y-bounds.y)*scale,
        width:node.width*scale,height:node.height*scale};
      scene.nodes.push(child);
      scene.owners.set(id,owner);
      scene.scale.set(id,scale);
      const nested=tree.children.get(node.id);
      if(nested && isPortal(child))project(child,nested,owner,scale);
    }
    const edges=[...layer.edges,...layer.nodes.filter(isPortal).flatMap(portalEdges)];
    for(const edge of edges) {
      const endpoint=(id:string)=>id.startsWith(prefix)?local(id.slice(prefix.length)):local(id);
      scene.edges.push({...edge,id:local(edge.id),fromNode:endpoint(edge.fromNode),toNode:endpoint(edge.toNode)});
    }
  }
  for(const node of nodes) {
    const tree=trees.get(node.id);
    if(tree && isPortal(node))project(node,tree,node.id,1);
  }
  return scene;
}

export function portalFrame(box:Rect):Rect {
  return {x:box.x-50,y:box.y-50,width:Math.max(200,box.width+100),height:Math.max(200,box.height+100)};
}

export function extractSelection(data:CanvasData,selected:Set<string>,source:string,target:string,id:string) {
  const ids=withMembers(data.nodes,selected);
  const nodes=data.nodes.filter(n=>ids.has(n.id));
  const bounds=nodesBBox(nodes);
  if(!bounds)throw Error('selection');
  const moved=(endpoint:string)=>ids.has(portalOwner(endpoint)??endpoint);
  const inside:CanvasEdge[]=[],crossing:CanvasEdge[]=[],outside:CanvasEdge[]=[];
  const prefixTarget=(endpoint:string)=>portalId(id,endpoint.startsWith(prefix)?endpoint.slice(prefix.length):endpoint);
  const external=(edge:CanvasEdge):CanvasEdge=>({...edge,
    fromNode:moved(edge.fromNode)?prefixTarget(edge.fromNode):edge.fromNode,
    toNode:moved(edge.toNode)?prefixTarget(edge.toNode):edge.toNode});
  for(const edge of data.edges) {
    const from=moved(edge.fromNode),to=moved(edge.toNode);
    if(from && to)inside.push(edge);
    else if(from||to)crossing.push(external(edge));
    else outside.push(edge);
  }
  const childNodes:CanvasNode[]=[],parentNodes:CanvasNode[]=[];
  for(const node of data.nodes) {
    const isMoved=ids.has(node.id);
    const list=isMoved?childNodes:parentNodes;
    if(node.type!=='file'||!node.interdimensionalEdges){list.push(node);continue;}
    const retained:CanvasEdge[]=[];
    for(const edge of portalEdges(node)) {
      const from=moved(edge.fromNode),to=moved(edge.toNode);
      if(from===to)retained.push(edge);
      else if(isMoved)crossing.push(external(edge));
      else retained.push(external(edge));
    }
    list.push({...node,interdimensionalEdges:retained});
  }
  const portal:FileNode={id,type:'file',file:target,portal:true,...portalFrame(bounds),interdimensionalEdges:crossing};
  const start=data.metadata?.startNode;
  const moveStart=start && ids.has(start);
  const version=data.metadata?.version??'1.0-1.0';
  const child:CanvasData={nodes:childNodes,edges:inside,metadata:{version,
    ...(moveStart?{startNode:start}:{}),webobsidianParent:{file:source,node:id}}};
  const parent:CanvasData={...data,nodes:[...parentNodes,portal],edges:outside,
    metadata:{...data.metadata,version,...(moveStart?{startNode:id}:{})}};
  return {parent,child,portal};
}

export function parentLink(data:CanvasData) {
  const parent=data.metadata?.webobsidianParent as {file?:unknown;node?:unknown}|undefined;
  if(typeof parent?.file==='string' && /\.canvas$/i.test(parent.file) && typeof parent.node==='string') {
    return {file:parent.file,node:parent.node};
  }
}
