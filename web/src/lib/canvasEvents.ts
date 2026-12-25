import type {CanvasData,CanvasNode,CanvasEdge} from './canvas';
import {portalEdges} from './canvasPortals';

type Selection={nodes:string[];edges:string[]};
type Viewport={tx:number;ty:number;scale:number};
type Changes={added:string[];updated:string[];removed:string[]};
type Reason='edit'|'undo'|'redo'|'external'|'extract'|'pdf';
type EventMap={
  open:{board:CanvasBoard};
  close:{board:CanvasBoard};
  change:{board:CanvasBoard;reason:Reason;nodes:Changes;edges:Changes;metadata:boolean};
  viewport:{board:CanvasBoard;viewport:Viewport};
  selection:{board:CanvasBoard;selection:Selection};
};
type EventName=keyof EventMap;
type Listener<K extends EventName>=(event:EventMap[K])=>void;
type EventRef={off:()=>void};
type CanvasBoard={
  readonly path:string;
  snapshot:()=>CanvasData|null;
  selection:()=>Selection;
  viewport:()=>Viewport|null;
  on:<K extends Exclude<EventName,'open'>>(name:K,listener:Listener<K>)=>EventRef;
};
type Subscription={
  name:EventName;
  board?:CanvasBoard;
  invoke:(event:EventMap[EventName])=>void;
  off:()=>void;
};
type Client={
  active:()=>boolean;
  scope:string;
  fail?:(error:unknown)=>void;
  subscriptions:Set<Subscription>;
};
const clients=new Set<Client>();
const boards=new Map<string,Channel>();

function changes(before:(CanvasNode|CanvasEdge)[],after:(CanvasNode|CanvasEdge)[]):Changes {
  const prior=new Map(before.map(item=>[item.id,item]));
  const added:string[]=[],updated:string[]=[];
  for(const item of after){
    const old=prior.get(item.id);
    if(!old)added.push(item.id);
    else if(old!==item && JSON.stringify(old)!==JSON.stringify(item))updated.push(item.id);
    prior.delete(item.id);
  }
  return {added,updated,removed:[...prior.keys()]};
}

function edges(data:CanvasData) {
  return [...data.edges,...data.nodes.flatMap(portalEdges)];
}

function subscribe<K extends EventName>(client:Client,name:K,listener:Listener<K>,board?:CanvasBoard):EventRef {
  if(!client.active() || !clients.has(client) || board && boards.get(client.scope)?.path!==board.path)throw Error('Inactive canvas');
  const sub:Subscription={
    name,board,
    invoke:event=>listener(event as EventMap[K]),
    off:()=>client.subscriptions.delete(sub),
  };
  client.subscriptions.add(sub);
  return {off:sub.off};
}

function handle(channel:Channel,client:Client):CanvasBoard {
  const live=()=>clients.has(client)&&client.active()&&channel.live;
  const board:CanvasBoard=Object.freeze({
    path:channel.path,
    snapshot:()=>live()?structuredClone(channel.data):null,
    selection:()=>live()?structuredClone(channel.selected):{nodes:[],edges:[]},
    viewport:()=>live() && channel.view?{...channel.view}:null,
    on:<K extends Exclude<EventName,'open'>>(name:K,listener:Listener<K>)=>{
      if(!live())throw Error('Inactive canvas');
      return subscribe(client,name,listener,board);
    },
  });
  return board;
}

class Channel {
  live=true;
  selected:Selection={nodes:[],edges:[]};
  view:Viewport|null=null;
  private handles=new Map<Client,CanvasBoard>();
  constructor(readonly scope:string,readonly path:string,public data:CanvasData){}
  board(client:Client) {
    let board=this.handles.get(client);
    if(!board){board=handle(this,client);this.handles.set(client,board);}
    return board;
  }
  forget(client:Client){this.handles.delete(client);}
  emit<K extends EventName>(name:K,detail:Omit<EventMap[K],'board'>) {
    for(const client of clients){
      if(client.scope!==this.scope||!client.active())continue;
      for(const sub of [...client.subscriptions]){
        if(!client.subscriptions.has(sub)||sub.name!==name||sub.board && sub.board!==this.board(client))continue;
        const fail=(error:unknown)=>{sub.off();if(client.active()&&clients.has(client))client.fail?.(error);};
        try {
          const event={...structuredClone(detail),board:this.board(client)} as EventMap[K];
          void Promise.resolve(sub.invoke(event)).catch(fail);
        } catch(error){fail(error);}
      }
    }
  }
  change(next:CanvasData,reason:Reason) {
    if(!this.live||next===this.data)return;
    const previous=this.data;
    this.data=next;
    if(![...clients].some(c=>c.scope===this.scope && [...c.subscriptions].some(sub=>sub.name==='change')))return;
    this.emit('change',{reason,nodes:changes(previous.nodes,next.nodes),edges:changes(edges(previous),edges(next)),
      metadata:previous.metadata!==next.metadata && JSON.stringify(previous.metadata)!==JSON.stringify(next.metadata)});
  }
  select(nodes:Set<string>,edges:Set<string>) {
    if(!this.live)return;
    const next={nodes:[...nodes],edges:[...edges]};
    if(JSON.stringify(next)===JSON.stringify(this.selected))return;
    this.selected=next;
    this.emit('selection',{selection:next});
  }
  viewport(view:Viewport) {
    if(!this.live||this.view?.tx===view.tx && this.view.ty===view.ty && this.view.scale===view.scale)return;
    this.view={...view};
    this.emit('viewport',{viewport:this.view});
  }
  close(){
    if(!this.live)return;
    this.live=false;
    boards.delete(this.scope);
    this.emit('close',{});
    for(const [client,board] of this.handles){
      for(const sub of client.subscriptions)if(sub.board===board)sub.off();
    }
    this.handles.clear();
    this.data={nodes:[],edges:[]};
    this.selected={nodes:[],edges:[]};
    this.view=null;
  }
}

export function openCanvasChannel(scope:string,path:string,data:CanvasData,view?:Viewport) {
  boards.get(scope)?.close();
  const channel=new Channel(scope,path,data);
  if(view)channel.view={...view};
  boards.set(scope,channel);
  channel.emit('open',{});
  return channel;
}

export function canvasApi(scope:string,active:()=>boolean,fail?:(error:unknown)=>void) {
  const client:Client={scope,active,fail,subscriptions:new Set()};
  clients.add(client);
  const api=Object.freeze({
    on:<K extends EventName>(name:K,listener:Listener<K>)=>subscribe(client,name,listener),
    getActive:()=>clients.has(client)&&active()?boards.get(scope)?.board(client)??null:null,
  });
  return {api,dispose(){
    clients.delete(client);
    client.subscriptions.clear();
    boards.get(scope)?.forget(client);
  }};
}
