type Item = {id:string;type:string;x:number;y:number;width:number;height:number;collapsed?:boolean;label?:string};
type Connection = {fromNode:string;toNode:string;fromSide?:string;toSide?:string;fromFloating?:boolean;toFloating?:boolean};

export function contains(group:Item,node:Item) {
  return group.type==='group' && group.id!==node.id &&
    group.x<=node.x && group.y<=node.y &&
    group.x+group.width>=node.x+node.width && group.y+group.height>=node.y+node.height &&
    (node.type!=='group' || group.width>node.width || group.height>node.height);
}

/** Group membership follows the full, saved bounds. Overlapping groups use the smallest enclosing group. */
export function groupParents<T extends Item>(nodes:T[]) {
  const groups=nodes.filter(n=>n.type==='group').sort((a,b)=>a.width*a.height-b.width*b.height);
  const parents=new Map<string,T>();
  for (const node of nodes) {
    const parent=groups.find(g=>contains(g,node));
    if(parent) parents.set(node.id,parent);
  }
  return parents;
}

export function ancestors<T extends Item>(parents:Map<string,T>,id:string) {
  const result:T[]=[];
  let parent=parents.get(id);
  while(parent) {
    result.push(parent);
    parent=parents.get(parent.id);
  }
  return result;
}

export function withMembers<T extends Item>(nodes:T[],ids:Set<string>) {
  const groups=nodes.filter(n=>ids.has(n.id)&&n.type==='group');
  if(!groups.length) return ids;
  return new Set(nodes.filter(n=>ids.has(n.id)||groups.some(g=>contains(g,n))).map(n=>n.id));
}

/** The projection is used only for display, hit testing and routing. */
export function projectGroups<T extends Item,E extends Connection>(nodes:T[],edges:E[],reveal?:string|string[]) {
  if(!nodes.some(n=>n.type==='group' && n.collapsed)) return {nodes,edges,hidden:new Map<string,string>()};
  const parents=groupParents(nodes);
  const targets=typeof reveal==='string'?[reveal]:reveal??[];
  const expanded=new Set(targets.flatMap(id=>ancestors(parents,id).map(g=>g.id)));
  const hidden=new Map<string,string>();
  const visible:T[]=[];
  for(const node of nodes) {
    const outer=ancestors(parents,node.id).reverse().find(g=>g.collapsed && !expanded.has(g.id));
    if(outer) hidden.set(node.id,outer.id);
    else if(node.type==='group' && node.collapsed) {
      visible.push({...node,collapsed:!expanded.has(node.id),
        ...(expanded.has(node.id)?{}:{width:Math.min(node.width,Math.max(120,50+(typeof node.label==='string'?node.label.length:0)*9)),height:Math.min(42,node.height)})});
    } else visible.push(node);
  }
  const links:E[]=[];
  for(const edge of edges) {
    const from=hidden.get(edge.fromNode),to=hidden.get(edge.toNode);
    if(!from && !to) links.push(edge);
    else if((from??edge.fromNode)!==(to??edge.toNode)) {
      links.push({...edge,
        ...(from?{fromNode:from,fromFloating:true}:{}),
        ...(to?{toNode:to,toFloating:true}:{}),
      });
    }
  }
  return {nodes:visible,edges:links,hidden};
}
