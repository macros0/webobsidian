// The web editor, minimaps and public shares use the same SVG geometry.
import {projectGroups} from "./canvasGroups.js";
import {alignment, arrows, canvasImage as IMG_RE, imageSizeFallback, lineStyle, marker, outline, route} from './canvasGeometry.js';
import { renderNoteHtml, escapeHtml } from './renderhtml.js';
import * as vault from './vault.js';
import {canvasAttachmentReferences} from './publicAttachments.js';

type Side = 'top' | 'right' | 'bottom' | 'left';
interface Rect { x: number; y: number; width: number; height: number; }
interface CNode extends Rect {
  collapsed?:boolean;
  id: string;
  type: 'text' | 'file' | 'link' | 'group';
  color?: string;
  text?: string;
  styleAttributes?:Record<string,unknown>;
  zIndex?:number;
  textAlign?: 'left' | 'center' | 'right';
  file?: string;
  subpath?: string;
  url?: string;
  label?: string;
}
export interface CanvasRenderOptions {
 expandFiles?:boolean;
 shareId?:string;
 renderFile?:(file:string,subpath:string)=>Promise<{html:string;shareId?:string;pdf?:boolean}|null>;
 renderText?:(text:string)=>Promise<string>;
}
interface CEdge {
  styleAttributes?:Record<string,unknown>;
  fromFloating?:boolean;
  toFloating?:boolean;
  label?:string;
  id: string;
  fromNode: string; fromSide?: Side; fromEnd?: 'none' | 'arrow';
  toNode: string; toSide?: Side; toEnd?: 'none' | 'arrow';
  color?: string;
}

const PRESET: Record<string, string> = {
  '1': '#fb464c', '2': '#e9973f', '3': '#e0de71', '4': '#44cf6e', '5': '#53dfdd', '6': '#a882ff',
};
const MD_RE = /\.(md|markdown)$/i;

function resolveColor(c?: string): string | null {
  if (!c) return null;
  return PRESET[c] ?? (/^#[0-9a-f]{6}$/i.test(c) ? c : null);
}

/** Coerce a JSON-supplied geometry field to a finite number. Untrusted `.canvas`
 *  files (imported/downloaded then shared) may carry strings here — leaving them
 *  unescaped in `style="left:${x}px"` is an attribute-injection vector. */
function num(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** Only allow safe URL schemes for hrefs taken from untrusted .canvas link nodes.
 *  CSP blocks javascript: execution, but drop the scheme rather than render it. */
function safeHref(url: string): string {
  return /^(?:https?:|mailto:)/i.test(url.trim()) ? url.trim() : '';
}

function bbox(nodes: CNode[]): Rect | null {
  if (!nodes.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width); maxY = Math.max(maxY, n.y + n.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

async function renderNode(n: CNode, fileUrl: (p: string) => string, options:CanvasRenderOptions): Promise<string> {
  const expandFiles=options.expandFiles!==false;
  const col = resolveColor(n.color);
  const form = outline(n);
  const advanced = n.type !== 'group' && (form.shape !== 'rectangle' || form.border !== 'solid');
  const decoration = advanced ? `<svg class="canvas-outline" aria-hidden="true" width="100%" height="100%"><path d="${form.path}" stroke-dasharray="${form.dash??''}"/><path d="${form.detail}" fill="none"/></svg>` : '';
  const style = `left:${n.x}px;top:${n.y}px;width:${n.width}px;height:${n.height}px;` +
    (col ? `--c:${escapeHtml(col)};border-color:${escapeHtml(col)};` : '');
  if (n.type === 'group') {
    const label = n.label ? `<div class="canvas-group-label">${escapeHtml(n.label)}</div>` : '';
    return `<div class="canvas-node canvas-group${n.collapsed?' canvas-collapsed':''}" style="${style}">${label}</div>`;
  }
  const appearance = advanced ? ` canvas-shaped canvas-shape-${form.shape} canvas-border-${form.border}` : '';
  if (n.type === 'text') {
    const align = alignment(n);
    const text=typeof n.text==='string'?n.text:'';
    const body = text.trim() ? await (options.renderText?options.renderText(text):renderNoteHtml(text, fileUrl)) : '';
    return `<div class="canvas-node canvas-text${appearance}" style="${style}">${decoration}<div class="canvas-text-body markdown-preview" style="text-align:${align}">${body}</div></div>`;
  }
  if (n.type === 'link') {
    const url = n.url ?? '';
    return `<div class="canvas-node canvas-link${appearance}" style="${style}">${decoration}<a class="canvas-link-body" href="${escapeHtml(safeHref(url))}" target="_blank" rel="noopener nofollow"><span class="url">${escapeHtml(url)}</span></a></div>`;
  }
  // file node
  const file = typeof n.file==='string'?n.file:'';
  if(options.renderFile){
    const result=await options.renderFile(file,typeof n.subpath==='string'?n.subpath:'');
    const scope=result?.shareId?` data-public-share="${escapeHtml(result.shareId)}"`:'';
    const name=(file.split('/').pop()??file).replace(MD_RE,'');
    const fallback=`<div class="canvas-file-note"><div class="canvas-file-head"><span class="title">${escapeHtml(name)}</span></div><div class="canvas-file-body canvas-file-generic">${escapeHtml(name)}</div></div>`;
    return `<div class="canvas-node canvas-file${appearance}${result?.pdf?' canvas-pdf-card':''}" data-canvas-node="${escapeHtml(String(n.id??''))}"${scope} style="${style}">${decoration}${result?.html??fallback}</div>`;
  }
  if (expandFiles && IMG_RE.test(file)) {
    return `<div class="canvas-node canvas-file${appearance}" style="${style}">${decoration}<div class="canvas-file-img"><img src="${escapeHtml(fileUrl(file))}" alt="${escapeHtml(file)}" /></div></div>`;
  }
  const name = (file.split('/').pop() ?? file).replace(MD_RE, '');
  let body = '';
  if (expandFiles && MD_RE.test(file)) {
    const md = await vault.readFileText(file).catch(() => null);
    body = md ? await renderNoteHtml(md, fileUrl) : '';
  }
  return `<div class="canvas-node canvas-file${appearance}" style="${style}">${decoration}<div class="canvas-file-note"><div class="canvas-file-head"><span class="title">${escapeHtml(name)}</span></div><div class="canvas-file-body markdown-preview">${body}</div></div></div>`;
}

/**
 * Render a `.canvas` document to a self-contained static HTML block. `fileUrl`
 * resolves a vault path (image / embed) to a public URL.
 */
export async function renderCanvasHtml(raw: string, fileUrl: (p: string) => string,options:CanvasRenderOptions={}): Promise<string> {
  let data: { nodes?: CNode[]; edges?: CEdge[] };
  try { data = JSON.parse(raw); } catch { data = {}; }
  // Normalise geometry up front: every downstream use (style attrs, bbox, the
  // `shifted` arithmetic) then operates on numbers, not attacker-supplied strings.
  const allNodes: CNode[] = (Array.isArray(data.nodes) ? data.nodes : []).filter(n=>n&&typeof n==='object').map((n) => ({
    ...n,
    x: num(n.x),
    y: num(n.y),
    width: num(n.width),
    height: num(n.height),
    ...imageSizeFallback(n),
  }));
  const {nodes,edges}=projectGroups(allNodes,Array.isArray(data.edges) ? data.edges.filter(Boolean) : []);
  const bb = bbox(nodes);
  if (!bb) return '<div class="canvas-static-empty">This canvas is empty.</div>';

  const pad = 48;
  const ox = pad - bb.x, oy = pad - bb.y;
  const W = Math.round(bb.width + pad * 2), H = Math.round(bb.height + pad * 2);

  // Shift every node into local (padded) coordinates.
  const shifted = nodes.map((n) => ({ ...n, x: n.x + ox, y: n.y + oy }));
  const byId = new Map(shifted.map((n) => [n.id, n]));

  // Groups behind everything, then other nodes (matches the editor's z-order).
  const ordered = [...shifted.filter((n) => n.type === 'group'), ...shifted.filter((n) => n.type !== 'group').sort((a,b)=>(a.zIndex??Infinity)-(b.zIndex??Infinity))];
  // A shared note budget is request-local; serial rendering cannot reserve it
  // concurrently for many large file cards.
  const rendered:string[]=[];for(const node of ordered)rendered.push(await renderNode(node,fileUrl,options));
  const nodeHtml=rendered.join('\n');

  const edgeSvg = edges.map((e) => {
    if (!e) return "";
    const a = byId.get(e.fromNode), b = byId.get(e.toNode);
    if (!a || !b) return '';
    const {d,mid} = route(e,a,b,shifted);
    const {dash,arrow} = lineStyle(e);
    const col = resolveColor(e.color) ?? 'var(--canvas-edge, #888)';
    const markerEnd = (e.toEnd ?? 'arrow') === 'arrow' ? ` marker-end="url(#cv-${arrow})"` : '';
    const markerStart = e.fromEnd === 'arrow' ? ` marker-start="url(#cv-${arrow})"` : '';
    const label = typeof e.label==='string' ? `<text class="canvas-edge-caption" x="${mid.x}" y="${mid.y}" text-anchor="middle">${escapeHtml(e.label)}</text>` : '';
    return `<path d="${d}" fill="none" stroke="${col}" stroke-dasharray="${dash??''}" stroke-width="2"${markerEnd}${markerStart} />${label}`;
  }).join('\n');

  return `<div class="canvas-public-viewport" id="cv-viewport">
<div class="canvas-static" id="cv-world"${options.shareId?` data-public-share="${escapeHtml(options.shareId)}"`:''} data-w="${W}" data-h="${H}" style="width:${W}px;height:${H}px">
<svg class="canvas-edges" style="overflow:visible;position:absolute;left:0;top:0;width:1px;height:1px">
<defs>${arrows.map(arrow=>{
  const {path,fill}=marker(arrow);
  return `<marker id="cv-${arrow}" markerWidth="14" markerHeight="14" refX="11" refY="6" orient="auto-start-reverse" markerUnits="userSpaceOnUse"><path d="${path}" fill="${fill}" stroke="context-stroke" /></marker>`;
}).join('')}</defs>
${edgeSvg}
</svg>
${nodeHtml}
</div>
<div class="canvas-public-controls">
<button id="cv-zout" type="button" title="Zoom out" aria-label="Zoom out">&minus;</button>
<button id="cv-fit" type="button" title="Fit to screen" aria-label="Fit to screen">&#9974;</button>
<button id="cv-zin" type="button" title="Zoom in" aria-label="Zoom in">+</button>
</div>
</div>`;
}

/** Inline pan/zoom controller for the public canvas (CSP nonce required). Drives
 *  the #cv-world transform: drag = pan, wheel/pinch = zoom-to-cursor, fit on load. */
export function canvasViewerScript(nonce: string): string {
  return `<script nonce="${nonce}">
(function(){
  var vp=document.getElementById('cv-viewport'),world=document.getElementById('cv-world');
  if(!vp||!world)return;
  var W=parseFloat(world.dataset.w)||world.offsetWidth,H=parseFloat(world.dataset.h)||world.offsetHeight;
  var scale=1,tx=0,ty=0;
  function clampS(s){return Math.min(4,Math.max(0.05,s));}
  function apply(){world.style.transform='translate('+tx+'px,'+ty+'px) scale('+scale+')';}
  function fit(){var r=vp.getBoundingClientRect(),pad=56;scale=clampS(Math.min((r.width-pad)/W,(r.height-pad)/H,1.5));tx=(r.width-W*scale)/2;ty=(r.height-H*scale)/2;apply();}
  function zoomAt(px,py,f){var ns=clampS(scale*f),k=ns/scale;tx=px-(px-tx)*k;ty=py-(py-ty)*k;scale=ns;apply();}
  function control(target){return target.closest('a,button,input,select,textarea,audio,video,[role="button"],.pdf-reader,.canvas-public-controls');}
  function scrollBody(target){var el=target.closest('.canvas-file-body,.canvas-text-body');return el&&el.scrollHeight>el.clientHeight+1;}
  vp.addEventListener('wheel',function(e){if(control(e.target)||scrollBody(e.target))return;e.preventDefault();var r=vp.getBoundingClientRect();zoomAt(e.clientX-r.left,e.clientY-r.top,Math.exp(-e.deltaY*0.0015));},{passive:false});
  var pts={},dragId=null,lx=0,ly=0,pinch=null;
  vp.addEventListener('pointerdown',function(e){if(e.button!==0||control(e.target)||e.target.closest('.canvas-file-body,.canvas-text-body'))return;vp.setPointerCapture(e.pointerId);pts[e.pointerId]={x:e.clientX,y:e.clientY};var ids=Object.keys(pts);if(ids.length===1){dragId=e.pointerId;lx=e.clientX;ly=e.clientY;}else if(ids.length===2){dragId=null;var a=pts[ids[0]],b=pts[ids[1]];pinch={d:Math.hypot(a.x-b.x,a.y-b.y)||1};}});
  vp.addEventListener('pointermove',function(e){if(!pts[e.pointerId])return;pts[e.pointerId]={x:e.clientX,y:e.clientY};var ids=Object.keys(pts);if(pinch&&ids.length>=2){var a=pts[ids[0]],b=pts[ids[1]],nd=Math.hypot(a.x-b.x,a.y-b.y)||1,r=vp.getBoundingClientRect();zoomAt((a.x+b.x)/2-r.left,(a.y+b.y)/2-r.top,nd/pinch.d);pinch.d=nd;}else if(dragId===e.pointerId){tx+=e.clientX-lx;ty+=e.clientY-ly;lx=e.clientX;ly=e.clientY;apply();}});
  function up(e){delete pts[e.pointerId];try{vp.releasePointerCapture(e.pointerId);}catch(_){}if(Object.keys(pts).length<2)pinch=null;if(e.pointerId===dragId)dragId=null;}
  vp.addEventListener('pointerup',up);vp.addEventListener('pointercancel',up);
  function c(id,f){var el=document.getElementById(id);if(el)el.addEventListener('click',function(){var r=vp.getBoundingClientRect();f(r);});}
  c('cv-zin',function(r){zoomAt(r.width/2,r.height/2,1.2);});
  c('cv-zout',function(r){zoomAt(r.width/2,r.height/2,1/1.2);});
  c('cv-fit',function(){fit();});
  window.addEventListener('resize',fit);
  fit();
})();
</script>`;
}

/** Plain-text excerpt of a canvas (its text nodes) for the meta description. */
export function canvasDescription(raw: string, max = 160): string {
  let data: { nodes?: CNode[] };
  try { data = JSON.parse(raw); } catch { return ''; }
  const parts = projectGroups(data.nodes ?? [],[]).nodes
    .filter((n) => n.type === 'text' && (n.text ?? '').trim())
    .map((n) => (n.text ?? '').replace(/[#*_~`>|[\]]/g, ' ').replace(/\s+/g, ' ').trim());
  const body = parts.join(' · ').trim();
  return body.length > max ? `${body.slice(0, max - 1).trimEnd()}…` : body;
}

/** Direct non-note file cards and text-card embeds only. Note descendants keep
 *  their own publication scope and never extend the board's attachment grant. */
export async function canvasEmbedTargets(raw:string):Promise<string[]>{
  return [...new Set(canvasAttachmentReferences(raw).map(reference=>reference.target))];
}

/** First image file-node of a canvas, for og:image. */
export function canvasFirstImage(raw: string): string | null {
  let data: { nodes?: CNode[] };
  try { data = JSON.parse(raw); } catch { return null; }
  for (const n of projectGroups(data.nodes ?? [],[]).nodes) {
    if (n.type === 'file' && n.file && IMG_RE.test(n.file)) return n.file;
  }
  return null;
}
