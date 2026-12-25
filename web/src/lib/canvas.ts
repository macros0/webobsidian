/** JSON Canvas and Advanced JSON Canvas share the same node and edge arrays. */
import {anchor as sideAnchor, imageSizeFallback} from '../../../server/src/services/canvasGeometry';
export {sideAnchor};

export type CanvasSide = 'top' | 'right' | 'bottom' | 'left';
export type CanvasEnd = 'none' | 'arrow';
/** color = preset "1".."6" (Obsidian's palette) or a "#RRGGBB" hex string. */
export type CanvasColor = string;

const originalImageSize = Symbol('original image dimensions');
interface NodeBase {
  [originalImageSize]?: {id:string; width:number; height:number; displayWidth:number; displayHeight:number};
  styleAttributes?: Record<string, unknown>;
  dynamicHeight?: boolean;
  ratio?: number;
  zIndex?: number;
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: CanvasColor;
}
export interface TextNode extends NodeBase {
  type: 'text';
  text: string;
  /** WebObsidian extension (not in the JSON Canvas spec): horizontal text
   *  alignment for the card. Round-trips through our serializer; the real
   *  Obsidian app ignores/strips it. Absent = left. */
  textAlign?: 'left' | 'center' | 'right';
}
export interface FileNode extends NodeBase {
  type: 'file';
  file: string;
  subpath?: string;
  portal?: boolean;
  interdimensionalEdges?: CanvasEdge[];
}
export interface LinkNode extends NodeBase {
  type: 'link';
  url: string;
}
export interface GroupNode extends NodeBase {
  collapsed?:boolean;
  type: 'group';
  label?: string;
  background?: string;
  backgroundStyle?: 'cover' | 'ratio' | 'repeat';
}
export type CanvasNode = TextNode | FileNode | LinkNode | GroupNode;

export interface CanvasEdge {
  styleAttributes?: Record<string, unknown>;
  fromFloating?: boolean;
  toFloating?: boolean;
  id: string;
  fromNode: string;
  fromSide?: CanvasSide;
  fromEnd?: CanvasEnd;
  toNode: string;
  toSide?: CanvasSide;
  toEnd?: CanvasEnd;
  color?: CanvasColor;
  label?: string;
}

const omitted = Symbol('optional canvas arrays');
const skipped = Symbol('unreadable canvas entries');
type SkippedEntry = {index:number; value:unknown};
type SkippedEntries = {nodes:SkippedEntry[]; edges:SkippedEntry[]};
export interface CanvasData {
  [omitted]?:Set<string>;
  [skipped]?:SkippedEntries;
  metadata?: {version?: string; startNode?: string; [key: string]: unknown};
  [key: string]: unknown;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

export const EMPTY_CANVAS: CanvasData = { nodes: [], edges: [] };

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function validEntry(item: unknown, key:'nodes'|'edges', ids:Set<string>): item is Record<string,unknown> & {id:string} {
  if (!isObject(item) || typeof item.id !== 'string' || !item.id || ids.has(item.id) ||
      ('styleAttributes' in item && !isObject(item.styleAttributes)) ||
      ('color' in item && typeof item.color!=='string') ||
      ('label' in item && typeof item.label!=='string')) return false;
  if (key === 'edges') {
    return typeof item.fromNode === 'string' && typeof item.toNode === 'string' &&
      [item.fromSide,item.toSide].every(side => side === undefined ||
        typeof side === 'string' && ['top','right','bottom','left'].includes(side));
  }
  if (typeof item.width !== 'number' || typeof item.height !== 'number' ||
      ![item.x,item.y,item.width,item.height].every(Number.isFinite) ||
      item.width < 0 || item.height < 0 ||
      ('collapsed' in item && typeof item.collapsed!=='boolean') ||
      ('ratio' in item && (typeof item.ratio!=='number' || item.ratio<=0))) return false;
  const field = item.type === 'text' ? 'text' : item.type === 'file' ? 'file' : item.type === 'link' ? 'url' : null;
  if (field ? typeof item[field] !== 'string' : item.type !== 'group') return false;
  if (item.width === 0 || item.height === 0) {
    const size = imageSizeFallback({type:item.type, file:item.file, width:item.width, height:item.height});
    if (!size) return false;
    Object.assign(item, {
      [originalImageSize]: {id:item.id, width:item.width, height:item.height,
        displayWidth:size.width, displayHeight:size.height},
      ...size,
    });
  }
  return true;
}

export function skippedCardCount(data:CanvasData) {
  return data[skipped]?.nodes.length ?? 0;
}

export function readCanvas(raw: string, {recoverEntries = false} = {}): CanvasData {
  const doc = JSON.parse(raw.replace(/^\uFEFF/, ''));
  // Check arbitrary metadata iteratively so deeply nested extensions stay readable.
  const pending:unknown[]=[doc];
  while(pending.length) {
    const value=pending.pop();
    if (typeof value==='number' && (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value))) {
      throw Error('Unsafe number');
    }
    if (value && typeof value==='object') {
      for (const field of Object.values(value)) pending.push(field);
    }
  }
  if (!isObject(doc) || !['nodes','edges','metadata'].some(key => Object.hasOwn(doc,key)) ||
      ('metadata' in doc && !isObject(doc.metadata))) throw Error('Invalid canvas');
  const ids = new Set<string>();
  const rejected:SkippedEntries = {nodes:[], edges:[]};
  const hiddenIds = new Set<string>();
  for (const key of ['nodes','edges'] as const) {
    if (!(key in doc)) continue;
    const items = doc[key];
    if (!Array.isArray(items)) throw Error(key);
    doc[key] = items.filter((item,index) => {
      if (validEntry(item,key,ids) && !(key==='edges' &&
          (hiddenIds.has(item.fromNode as string) || hiddenIds.has(item.toNode as string)))) {
        ids.add(item.id);
        if (key==='nodes') hiddenIds.delete(item.id);
        return true;
      }
      if (!recoverEntries) throw Error(key);
      rejected[key].push({index,value:item});
      if (key==='nodes' && isObject(item) && typeof item.id==='string' && !ids.has(item.id)) hiddenIds.add(item.id);
      return false;
    });
  }
  if (rejected.nodes.length || rejected.edges.length) Object.assign(doc,{[skipped]:rejected});
  // Preserve the absence of optional arrays, including after object spreads.
  const missing=new Set<string>();
  for (const key of ['nodes','edges']) {
    if (!(key in doc)) {missing.add(key);doc[key]=[];}
  }
  if(missing.size) Object.assign(doc,{[omitted]:missing});
  return doc as CanvasData;
}

/** Read-only previews can safely fall back to an empty diagram. */
export function parseCanvas(raw: string): CanvasData {
  try { return readCanvas(raw,{recoverEntries:true}); } catch { return { nodes: [], edges: [] }; }
}

export function serializeCanvas(data: CanvasData): string {
  const result:Record<string,unknown>={...data};
  // Preserve the stored size until the user resizes this image or creates a copy.
  if (data.nodes.some(node => node[originalImageSize])) {
    result.nodes = data.nodes.map(node => {
      const size = node[originalImageSize];
      if (!size || node.id !== size.id || node.width !== size.displayWidth || node.height !== size.displayHeight) return node;
      return {...node, width:size.width, height:size.height};
    });
  }
  for (const key of ['nodes','edges'] as const) {
    // Keep hidden records at their original positions through edits, undo and redo.
    const rejected = data[skipped]?.[key];
    if (rejected?.length) {
      const entries:unknown[] = [...(result[key] as unknown[])];
      for (const {index,value} of rejected) entries.splice(index,0,value);
      result[key] = entries;
    }
    if (!data[key]?.length && data[omitted]?.has(key)) delete result[key];
  }
  return JSON.stringify(result, null, '\t');
}

/** 16-hex-char id, same shape Obsidian generates. `seed` keeps it deterministic. */
export function genId(seed: number): string {
  let s = (seed ^ 0x9e3779b9) >>> 0;
  let out = '';
  for (let i = 0; i < 16; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    out += ((s >>> 8) & 0xf).toString(16);
  }
  return out;
}

/** Obsidian's 6 preset accent colors (preset index "1".."6"). */
export const PRESET_COLORS: Record<string, string> = {
  '1': '#fb464c', // red
  '2': '#e9973f', // orange
  '3': '#e0de71', // yellow
  '4': '#44cf6e', // green
  '5': '#53dfdd', // cyan
  '6': '#a882ff', // purple
};

/** Resolve a node/edge color to a concrete CSS color, or null for default. */
export function resolveColor(color?: CanvasColor): string | null {
  if (!color) return null;
  if (PRESET_COLORS[color]) return PRESET_COLORS[color];
  return /^#[0-9a-f]{6}$/i.test(color) ? color : null;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Bounding box covering every node (canvas coords). null when empty. */
export function nodesBBox(nodes: CanvasNode[]): Rect | null {
  if (!nodes.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width);
    maxY = Math.max(maxY, n.y + n.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

// ---- Alignment snapping (ported from Obsidian Canvas: getSnapping/O3/P3) ----
// While dragging nodes, Obsidian snaps the moving rects' edges & centers to the
// edges & centers of the other (static) nodes, and draws guide lines through the
// matched points. `objectSnapDistance` is 15px at scale 1 (caller scales it).

type Pt = { x: number; y: number };

/** A node's snap points: its 4 corners + center (Obsidian's P3). */
function snapPoints(r: Rect): Pt[] {
  const { x, y, width: w, height: h } = r;
  return [
    { x, y }, { x: x + w, y }, { x, y: y + h }, { x: x + w, y: y + h },
    { x: x + w / 2, y: y + h / 2 },
  ];
}

/** A drawn alignment guide: a line at `coord` on one axis, spanning [min,max]
 *  on the other axis (over the matched points). */
export interface SnapGuide {
  coord: number; // x for a vertical guide, y for a horizontal one
  min: number;
  max: number;
}
export interface SnapResult {
  dx: number;
  dy: number;
  x: SnapGuide | null; // vertical guide (an x-axis alignment)
  y: SnapGuide | null; // horizontal guide (a y-axis alignment)
}

const EMPTY_SNAP: SnapResult = { dx: 0, dy: 0, x: null, y: null };

/** Best snap along one axis: the smallest shift (≤ dist) that lines a moving
 *  point up with a static point. Returns the shift + the guide-line extent. */
function axisSnap(src: Pt[], dst: Pt[], dist: number, axis: 'x' | 'y'): { delta: number; guide: SnapGuide } | null {
  let bestDelta = 0, bestAbs = Infinity, bestCoord = 0, found = false;
  for (const s of src) {
    for (const d of dst) {
      const diff = d[axis] - s[axis];
      const a = Math.abs(diff);
      if (a <= dist && a < bestAbs) { bestAbs = a; bestDelta = diff; bestCoord = d[axis]; found = true; }
    }
  }
  if (!found) return null;
  const other: 'x' | 'y' = axis === 'x' ? 'y' : 'x';
  let min = Infinity, max = -Infinity;
  const near = (v: number) => Math.abs(v - bestCoord) < 0.5;
  for (const d of dst) if (near(d[axis])) { min = Math.min(min, d[other]); max = Math.max(max, d[other]); }
  for (const s of src) if (near(s[axis] + bestDelta)) { min = Math.min(min, s[other]); max = Math.max(max, s[other]); }
  return { delta: bestDelta, guide: { coord: bestCoord, min, max } };
}

/**
 * Compute the alignment-snap shift for `moving` rects against `statics` rects.
 * `dist` is the snap threshold in canvas units (Obsidian: ceil(15 / scale)).
 * Returns the per-axis delta to add to the drag + the guide lines to draw.
 */
export function snapMove(moving: Rect[], statics: Rect[], dist: number): SnapResult {
  if (!moving.length || !statics.length || dist <= 0) return EMPTY_SNAP;
  const src = moving.flatMap(snapPoints);
  const dst = statics.flatMap(snapPoints);
  const sx = axisSnap(src, dst, dist, 'x');
  const sy = axisSnap(src, dst, dist, 'y');
  return { dx: sx?.delta ?? 0, dy: sy?.delta ?? 0, x: sx?.guide ?? null, y: sy?.guide ?? null };
}

/** Which side of a node a point (canvas coords) is nearest to. */
export function nearestSide(n: Rect, px: number, py: number): CanvasSide {
  const sides: CanvasSide[] = ['top', 'right', 'bottom', 'left'];
  let best: CanvasSide = 'top';
  let bestD = Infinity;
  for (const s of sides) {
    const a = sideAnchor(n, s);
    const d = Math.hypot(a.x - px, a.y - py);
    if (d < bestD) { bestD = d; best = s; }
  }
  return best;
}
