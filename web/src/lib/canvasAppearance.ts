import {yamlLanguage} from '@codemirror/lang-yaml';
import {type CanvasData,type CanvasNode,type CanvasEdge,resolveColor} from './canvas';
import {alignment,arrows,borders,lines,methods,shapes} from '../../../server/src/services/canvasGeometry';

export type StyleTarget='node'|'edge';
export type CanvasStyle={
  target:StyleTarget; key:string; value:string; label:string; boardClass?:string;
  light?:string; dark?:string; width?:number; nodeTypes?:string[];
};
export type Template={
  name:string; styleAttributes:Record<string,unknown>; color?:string; dynamicHeight?:boolean;
  target?:StyleTarget; nodeType?:CanvasNode['type'];
};
export type Palette={name:string;colors:string[]};
export type Appearance={colors:string[];customStyles:CanvasStyle[];templates:Template[];palettes:Palette[];palette:string};
export type Theme='light'|'dark';

const validName=/^[a-zA-Z_\p{L}][\p{L}\p{N}_-]{0,63}$/u;
const validKey=/^[a-z][a-zA-Z0-9]{0,47}$/;
const reserved=new Set(['constructor','prototype','shape','textAlign','border','path','arrow','pathfindingMethod',
  'start','id','type','color','collapsed','isPortalLoaded','role','ready','theme','node','edge','selected']);
export const isHex=(v:unknown):v is string=>typeof v==='string' && /^#[0-9a-f]{6}$/i.test(v);
const object=(value:unknown):value is Record<string,unknown>=>!!value && typeof value==='object'&&!Array.isArray(value);
const safeLabel=(value:unknown)=>typeof value==='string'?value.trim().slice(0,80):'';

export function boardClasses(data:CanvasData) {
  const raw=(data.metadata?.frontmatter as Record<string,unknown>|undefined)?.cssclasses;
  const values=Array.isArray(raw)?raw:typeof raw==='string'?raw.split(/\s+/):[];
  return [...new Set(values.filter((v):v is string=>typeof v==='string' && validName.test(v) &&
    !/^(?:canvas-|theme-|is-|mod-)/.test(v)))];
}

export function styleKey(value:string) {
  return value.trim().replace(/-([a-z])/g,(_,letter)=>letter.toUpperCase());
}

export function normalizeStyle(input:unknown):CanvasStyle|undefined {
  if(!object(input) || (input.target!=='node'&&input.target!=='edge'))return;
  const key=styleKey(safeLabel(input.key)),value=safeLabel(input.value);
  const label=safeLabel(input.label),boardClass=safeLabel(input.boardClass);
  if(!validKey.test(key)||reserved.has(key)||!validName.test(value)||!label||boardClass&&!validName.test(boardClass))return;
  const result:CanvasStyle={target:input.target,key,value,label};
  if(boardClass)result.boardClass=boardClass;
  if(isHex(input.light))result.light=input.light;
  if(isHex(input.dark))result.dark=input.dark;
  if(typeof input.width==='number' && input.width>=1 && input.width<=8)result.width=input.width;
  if(Array.isArray(input.nodeTypes))result.nodeTypes=input.nodeTypes.filter(type=>['text','file','group','link'].includes(type));
  return result;
}

export const styleId=(style:CanvasStyle)=>[style.target,style.boardClass??'',style.key,style.value].join(':');
export function activeStyles(styles:CanvasStyle[],classes:string[],target:StyleTarget) {
  const result=new Map<string,CanvasStyle>();
  for(const s of styles) {
    if(s.target!==target||s.boardClass&&!classes.includes(s.boardClass))continue;
    const key=s.key+':'+s.value;
    if(s.boardClass||!result.has(key))result.set(key,s);
  }
  return [...result.values()];
}

export function appearanceOf(item:CanvasNode|CanvasEdge,styles:CanvasStyle[],theme:Theme) {
  const attributes:Record<string,string>={};
  let color:string|undefined,width:number|undefined;
  for(const style of styles) {
    if(style.nodeTypes && 'type' in item && !style.nodeTypes.includes(item.type))continue;
    if(item.styleAttributes?.[style.key]!==style.value)continue;
    attributes['data-'+style.key.replace(/[A-Z]/g,c=>'-'+c.toLowerCase())]=style.value;
    color=style[theme]??color;
    width=style.width??width;
  }
  return {attributes,color,width};
}

export function knownAttributes(item:CanvasNode|CanvasEdge,styles:CanvasStyle[]) {
  const attrs:Record<string,unknown>={};
  const source=item.styleAttributes;
  const fields:Record<string,string[]>='type' in item?{shape:shapes,border:borders,textAlign:['left','center','right']}:
    {path:lines,arrow:arrows,pathfindingMethod:methods};
  for(const [key,allowed] of Object.entries(fields)){
    if(source?.[key]===null || typeof source?.[key]==='string' && allowed.includes(source[key]))attrs[key]=source[key];
  }
  if('type' in item && item.type==='text' && attrs.textAlign!==null)attrs.textAlign=alignment(item);
  for(const style of styles)if(source?.[style.key]===style.value)attrs[style.key]=style.value;
  return attrs;
}

export function paletteColor(value:string|undefined,colors:string[]) {
  return resolveColor(value)??(value && /^\d+$/.test(value)?colors[Number(value)-7]||undefined:undefined);
}

export function readColors(raw:unknown) {
  return Array.isArray(raw)?raw.slice(0,250).map(value=>isHex(value)?value:''):[];
}

export function readAppearance(raw:Record<string,unknown>):Appearance {
  const customStyles=Array.isArray(raw.customStyles)?raw.customStyles.map(normalizeStyle).filter((s):s is CanvasStyle=>!!s):[];
  const templates=Array.isArray(raw.templates)?raw.templates.filter((v):v is Template=>
    object(v) && typeof v.name==='string' && object(v.styleAttributes) && (v.target===undefined||v.target==='node'||v.target==='edge')):[];
  const palettes=Array.isArray(raw.palettes)?raw.palettes.filter((p):p is Palette=>object(p) && !!safeLabel(p.name))
    .map(p=>({name:safeLabel(p.name),colors:readColors(p.colors)})):[];
  const palette=palettes.some(p=>p.name===raw.palette)?String(raw.palette):'';
  return {colors:readColors(raw.colors),customStyles,templates,palettes,palette};
}

function styleDefinition(raw:string) {
  // Read only the scalar fields and lists used in the plugin's CSS comments.
  const node=yamlLanguage.parser.parse(raw).topNode.getChild('Document')?.getChild('BlockMapping');
  if(!node)return;
  type Syntax=typeof node;
  const field=(mapping:Syntax,name:string)=>mapping.getChildren('Pair')
    .find(pair=>pair.getChild('Key') && raw.slice(pair.firstChild!.from,pair.firstChild!.to)===name)?.lastChild;
  const scalar=(value:Syntax|null|undefined)=>{
    if(!value||!['Literal','QuotedLiteral'].includes(value.name))return;
    return raw.slice(value.from,value.to).trim().replace(/^(["'])(.*)\1$/,'$2');
  };
  const list=(name:string)=>{
    const seq=field(node,name);
    return seq?.getChildren('Item').map(item=>item.firstChild)??[];
  };
  const options=list('options').flatMap(item=>{
    if(!item||item.name!=='BlockMapping')return [];
    const value=scalar(field(item,'value'));
    return value && value!=='null'?[{value,label:scalar(field(item,'label'))}]:[];
  });
  const nodeTypes=list('nodeTypes').map(scalar).filter(Boolean);
  return {key:scalar(field(node,'key')),options,nodeTypes:nodeTypes.length?nodeTypes:undefined};
}

function addStyles(styles:CanvasStyle[],target:StyleTarget,defs:unknown) {
  if(!Array.isArray(defs))return;
  for(const field of defs) {
    if(!object(field)||!Array.isArray(field.options))continue;
    for(const option of field.options) {
      if(!object(option)||option.value===null)continue;
      const style=normalizeStyle({target,key:field.key,label:option.label,value:option.value,nodeTypes:field.nodeTypes});
      if(style)styles.push(style);
    }
  }
}

export function importAppearance(raw:string,css:boolean) {
  const colors:Record<number,string>={};
  const styles:CanvasStyle[]=[],templates:Template[]=[];
  if(css){
    for(const match of raw.matchAll(/\/\*\s*@advanced-canvas-(node|edge)-style\s*\n([\s\S]*?)\*\//g)){
      addStyles(styles,match[1] as StyleTarget,[styleDefinition(match[2])]);
    }
    const source=raw.replace(/\/\*[\s\S]*?\*\//g,'');
    for(const match of source.matchAll(/--canvas-color-(\d+)\s*:\s*(#[\da-f]{6}|\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3})\s*(?=;|}|$)/gi)){
      const id=Number(match[1]);
      if(id<7||id>256)continue;
      if(match[2].startsWith('#'))colors[id]=match[2];
      else {
        const rgb=match[2].split(',').map(Number);
        if(rgb.every(n=>n<=255))colors[id]='#'+rgb.map(n=>n.toString(16).padStart(2,'0')).join('');
      }
    }
  } else {
    const data=JSON.parse(raw.replace(/^\uFEFF/,''));
    if(!object(data))throw Error('format');
    addStyles(styles,'node',data.customNodeStyleAttributes);
    addStyles(styles,'edge',data.customEdgeStyleAttributes);
    const list=Array.isArray(data.nodeTemplates)?data.nodeTemplates:[];
    for(const item of list) {
      if(!object(item)||!['text','file','group','link'].includes(String(item.type)))continue;
      const type=item.type as CanvasNode['type'];
      const attrs=object(item.styleAttributes)?item.styleAttributes:{};
      const color=typeof item.color==='string' && (resolveColor(item.color)||/^\d{1,3}$/.test(item.color))?item.color:undefined;
      const name=safeLabel(item.label)||String(templates.length+1);
      templates.push({name,nodeType:type,target:'node',color,
        styleAttributes:knownAttributes({type,styleAttributes:attrs} as CanvasNode,styles)});
    }
    if(object(data.colors))for(const [id,value] of Object.entries(data.colors)){
      if(/^\d+$/.test(id)&&Number(id)>=7&&Number(id)<=256&&isHex(value))colors[Number(id)]=value;
    }
  }
  if(!templates.length&&!styles.length&&!Object.keys(colors).length)throw Error('format');
  return {colors,styles,templates};
}

export function mergeAppearance(current:Appearance,input:ReturnType<typeof importAppearance>) {
  const colors=current.colors.slice();
  for(const [id,value] of Object.entries(input.colors))colors[Number(id)-7]=value;
  const styles=new Map(current.customStyles.map(style=>[styleId(style),style]));
  for(const style of input.styles)if(!styles.has(styleId(style)))styles.set(styleId(style),style);
  const templates=current.templates.slice();
  for(const template of input.templates)if(!templates.some(existing=>existing.name===template.name && existing.target!=='edge'))templates.push(template);
  return {colors:Array.from(colors,v=>v??''),customStyles:[...styles.values()],templates};
}
