import {openCanvasChannel} from '../lib/canvasEvents';
import {activeStyles,appearanceOf,boardClasses,paletteColor} from '../lib/canvasAppearance';
import {CanvasPortal} from './CanvasPortal';
import {CanvasPdfPage} from './CanvasPdfPage';
import {CanvasExtractDialog} from './CanvasExtractDialog';
import {changeEdges,connectEdge,duplicatePortalEdges,extractSelection,isPortal,loadPortals,parentLink,portalEdges,portalFrame,portalOwner,projectPortals,type PortalTree} from '../lib/canvasPortals';
import {isPdf,layoutPages,pageSizes,pdfPage,pinned} from '../lib/canvasPdf';
import {extractActiveCanvas} from '../lib/store';
import {CanvasPresentation} from './CanvasPresentation';
import {CanvasExportDialog} from './CanvasExportDialog';
import {startSlide,stepSlide,type SlideAction,type SlideHistory} from '../lib/canvasPresentation';
import {CanvasProperties} from './CanvasProperties';
import {autoEdges,linkedNotes} from '../lib/canvasLinks';
import {useIndexStatus} from '../lib/indexStatus';
import {CanvasSearch} from './CanvasSearch';
import {neighbor,transformSelection,resizeInDirection,type CanvasCommand} from '../lib/canvasCommands';
import {projectGroups,withMembers} from '../../../server/src/services/canvasGroups';
import {CanvasStyleMenu} from './CanvasStyleMenu';
import {useCanvasSettings} from '../lib/canvasSettings';
import {alignment, arrows, edgeAnchors, lineStyle, marker, outline, route} from '../../../server/src/services/canvasGeometry';
import {t as uiText, useLanguage} from "../lib/i18n/runtime";
import { useEffect, useLayoutEffect, useRef, useState, useCallback, useMemo } from 'react';
import { useStore, type ContextMenuItem } from '../lib/store';
import { api, type TreeNode } from '../lib/api';
import { useIsMobile } from '../lib/useIsMobile';
import Icon from './Icon';
import Preview from './Preview';
import {
  parseCanvas, readCanvas,
  serializeCanvas,
  PRESET_COLORS,
  nodesBBox,
  sideAnchor,

  nearestSide,
  snapMove,
  type CanvasData,
  type CanvasNode,
  type FileNode,
  type CanvasEdge,
  type CanvasSide,
  type TextNode,
  type SnapGuide,
  type Rect,
} from '../lib/canvas';

type Sel = { nodes: Set<string>; edges: Set<string> };
const EMPTY_SEL: Sel = { nodes: new Set(), edges: new Set() };
type TextAlign = 'left' | 'center' | 'right';

const SIDES: CanvasSide[] = ['top', 'right', 'bottom', 'left'];
const IMG_RE = /\.(png|jpe?g|gif|svg|webp|bmp|ico)$/i;
const MD_RE = /\.(md|markdown)$/i;
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
// Obsidian's object-snap distance is 15px at 100%; it grows as you zoom out.
const SNAP_BASE = 15;
/** Snapping is on by default; holding Alt (Ctrl on macOS) frees the drag. */
const snapEnabled = (e: { altKey: boolean; ctrlKey: boolean }) => (IS_MAC ? !e.ctrlKey : !e.altKey);

type Drag =
  | { mode: 'pan'; sx: number; sy: number; tx: number; ty: number; moved: boolean }
  | { mode: 'move'; cx: number; cy: number; orig: Map<string, { x: number; y: number }>; moved: boolean }
  | { mode: 'resize'; id: string; handle: string; rect0: { x: number; y: number; width: number; height: number }; cx: number; cy: number }
  | { mode: 'marquee'; cx: number; cy: number; additive: boolean }
  | { mode: 'connect'; fromNode: string; fromSide: CanvasSide }
  | { mode: 'reconnect'; edgeId: string; end: 'from' | 'to' }
  | null;

/** Markdown / image / link body rendered inside a file node. */
function FileNodeBody({ file }: { file: string }) {
  const languageRevision = useLanguage().revision;

  const [md, setMd] = useState<string | null>(null);
  const isImg = IMG_RE.test(file);
  const isMd = MD_RE.test(file);
  useEffect(() => {
    if (!isMd) return;
    let cancelled = false;
    api
      .read(file)
      .then((r) => !cancelled && setMd(typeof r === 'string' ? r : r.content))
      .catch(() => !cancelled && setMd(null));
    return () => {
      cancelled = true;
    };
  }, [file, isMd]);

  if (isImg) {
    return (
      <div className="canvas-file-img">
        <img src={api.rawUrl(file)} alt={file} draggable={false} />
      </div>
    );
  }
  const name = file.split('/').pop() ?? file;
  return (
    <div className="canvas-file-note">
      <div className="canvas-file-head">
        <Icon name="file-text" size={13} />
        <span className="title">{name.replace(MD_RE, '')}</span>
      </div>
      <div className="canvas-file-body markdown-preview">
        {isMd ? (md != null ? <Preview source={md} sourcePath={file} /> : <div className="canvas-loading">{uiText("webobsidian.loading-33ce41")}</div>) : (
          <div className="canvas-file-generic">
            <Icon name="file" size={28} />
            <span>{name}</span>
          </div>
        )}
      </div>
    </div>
  );
}

export default function CanvasView() {
  const raw = useStore(s => s.content);
  const path = useStore(s => s.activePath);
  const parsed = useMemo(() => {
    try { return readCanvas(raw); }
    catch (err) {return err instanceof SyntaxError ? 'json' : 'schema';}
  }, [raw]);
  if (typeof parsed === 'string') return <div className="canvas-invalid" role="alert">
    {uiText('canvas.invalid')} {uiText('canvas.'+parsed)}<textarea readOnly value={raw} aria-label={uiText('canvas.source')} />
  </div>;
  return <CanvasEditor key={path} documentData={parsed} />;
}

function CanvasEditor({documentData}:{documentData:CanvasData}) {
  const languageRevision = useLanguage().revision;

  const activePath = useStore((s) => s.activePath);
  const storeContent = useStore((s) => s.content);
  const setContent = useStore((s) => s.setContent);
  const save = useStore((s) => s.save);
  const openFile = useStore((s) => s.openFile);
  const tree = useStore((s) => s.tree);
  const notify = useStore((s) => s.notify);
  const openContextMenu = useStore((s) => s.openContextMenu);
  const isMobile = useIsMobile();

  const [data, setData] = useState<CanvasData>(documentData);
  const channel=useRef<ReturnType<typeof openCanvasChannel>>();
  const [view, setView] = useState({ tx: 60, ty: 60, scale: 1 });
  const [sel, setSel] = useState<Sel>(EMPTY_SEL);
  const [editingNode, setEditingNode] = useState<string | null>(null);
  const [editingEdge, setEditingEdge] = useState<string | null>(null);
  const [hoverNode, setHoverNode] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  // Alignment guide lines shown while dragging nodes (Obsidian's canvas-snaps).
  const [snap, setSnap] = useState<{ x: SnapGuide | null; y: SnapGuide | null } | null>(null);
  const [connectTo, setConnectTo] = useState<{ x: number; y: number; node: string | null; side?: CanvasSide } | null>(null);
  const [connecting, setConnecting] = useState(false); // dragging a connection → show all node anchors
  const [notePicker, setNotePicker] = useState(false);
  const [noteFilter, setNoteFilter] = useState('');
  const {settings,scope} = useCanvasSettings();
  const [showStyle, setShowStyle] = useState(false);
  const [reading,setReading]=useState(false);
  const [properties,setProperties]=useState(false);
  const navigation=useStore(s=>s.noteNavigation);
  const revision=useIndexStatus().status?.revision;
  const [lockPan,setLockPan]=useState(false);
  const [lockZoom,setLockZoom]=useState(false);
  const [focus,setFocus]=useState(false);
  const [reveal,setReveal]=useState<string|string[]>();
  const [search,setSearch]=useState<{view:typeof view;sel:Sel;reveal:typeof reveal}|null>(null);
  const [rename,setRename]=useState<string>();
  const [presentation,setPresentation]=useState<{
    history:SlideHistory; view:typeof view; sel:Sel; reveal:typeof reveal; focus:boolean;
  }|null>(null);
  const lastSlides=useRef<SlideHistory>();
  const [exporting,setExporting]=useState<'all'|'selection'|null>(null);
  const slide=presentation?.history.at(-1)?.node;
  const [extracting,setExtracting]=useState(false);
  const [pdfBusy,setPdfBusy]=useState(false);
  const pdfPosition=useRef(new Map<string,number>());
  const [trees,setTrees]=useState(new Map<string,PortalTree>());
  const readonly=reading || !!search || !!presentation || !!exporting || extracting || pdfBusy;
  const blocked=useRef(false);
  blocked.current=readonly;
  const visible=useMemo(()=>{
    const nodes=slide?data.nodes.map(n=>n.id===slide && n.type==='group' && n.collapsed?{...n,collapsed:false}:n):data.nodes;
    const projection=projectGroups(nodes,data.edges,slide??reveal);
    if(!slide)return projection;
    const ids=withMembers(projection.nodes,new Set([slide]));
    return {...projection,nodes:projection.nodes.filter(n=>ids.has(n.id)),
      edges:projection.edges.filter(e=>ids.has(e.fromNode)&&ids.has(e.toNode))};
  },[data.nodes,data.edges,reveal,slide]);
  const portalSignature=JSON.stringify(data.nodes.filter(isPortal).map(n=>[n.id,n.file]));
  useEffect(()=>{
    const abort=new AbortController();
    setTrees(new Map());
    if(settings.portals && activePath && portalSignature!=='[]'){
      void loadPortals(activePath,data.nodes,async path=>(await api.read(path,scope||undefined)).content,abort.signal)
        .then(result=>{if(!abort.signal.aborted)setTrees(result);});
    }
    return ()=>abort.abort();
  },[activePath,portalSignature,revision,scope,settings.portals]);
  const scene=useMemo(()=>projectPortals(visible.nodes,trees),[visible.nodes,trees]);
  const parent=parentLink(data);
  const compact=!presentation && view.scale*100<settings.detailZoom;
  const focused=focus && settings.focusTools && sel.nodes.size===1;
  useEffect(()=>{
    if(sel.nodes.size!==1 || !settings.focusTools) setFocus(false);
  },[sel.nodes.size,settings.focusTools]);
  const [showColors, setShowColors] = useState(false);
  const [showDir, setShowDir] = useState(false);
  // When an edge endpoint is dragged onto empty canvas: offer to create a node there.
  const [edgeDrop, setEdgeDrop] = useState<{ sx: number; sy: number; cx: number; cy: number; edgeId: string; end: 'from' | 'to' } | null>(null);
  // Right-click formatting menu while editing a text card.
  const [textMenu, setTextMenu] = useState<{ x: number; y: number } | null>(null);
  const editTaRef = useRef<HTMLTextAreaElement | null>(null);
  // "Add link" note-search dropdown (inserts a [[wikilink]] into the editing card).
  const [linkPicker, setLinkPicker] = useState<{ x: number; y: number } | null>(null);
  const [linkFilter, setLinkFilter] = useState('');
  const linkInsertPos = useRef<{ start: number; end: number } | null>(null);
  // Pending edge endpoint to attach to a note chosen from the picker.
  const pendingConnect = useRef<{ edgeId: string; end: 'from' | 'to'; cx: number; cy: number } | null>(null);
  const [histV, setHistV] = useState(0); // bump to re-render undo/redo button state

  const vpRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const drag = useRef<Drag>(null);
  const cancelDrag = () => {
    if (beforeDrag.current) setData(beforeDrag.current);
    beforeDrag.current = null;
    drag.current = null;
    setSnap(null);
    setConnecting(false);
    setConnectTo(null);
  };
  const beforeDrag = useRef<CanvasData | null>(null);
  const undoStack = useRef<string[]>([]);
  const redoStack = useRef<string[]>([]);
  const space = useRef(false);

  const lastWritten = useRef(storeContent);
  const dataRef = useRef(data);
  dataRef.current = data;
  const viewRef = useRef(view);
  viewRef.current = view;
  const selRef = useRef(sel);
  selRef.current = sel; // always-current selection for menu/handler callbacks
  const editingNodeRef = useRef<string | null>(null);
  editingNodeRef.current = editingNode; // current edit target for blur/tap-outside commit
  const lastTap = useRef<{ id: string; t: number } | null>(null); // touch double-tap detector
  const fittedFor = useRef<string | null>(null); // canvas we've already zoom-fitted

  // Commit the text card currently being edited and exit edit mode. Idempotent:
  // multiple calls in the same tick (e.g. tap-outside + blur on desktop) no-op after
  // the first. The doc-level listener below makes saving reliable on Android Chrome,
  // where dismissing the soft keyboard often does NOT fire the textarea's blur event.
  const commitTextEdit = (raw?: string) => {
    const id = editingNodeRef.current;
    if (!id) return;
    const text = raw ?? editTaRef.current?.value ?? '';
    const textarea = editTaRef.current;
    const node = dataRef.current.nodes.find(n=>n.id===id);
    let height = node?.height;
    if (node?.dynamicHeight && !node.ratio && textarea && node.type==='text' && text!==node.text) {
      textarea.style.height='0px';
      textarea.style.flex='none';
      height=Math.max(60,textarea.scrollHeight+8);
    }
    editingNodeRef.current = null; // guard re-entry before React re-renders
    updateNodes((x) => (x.id === id ? ({ ...x, text, height } as CanvasNode) : x));
    setTextMenu(null);
    setEditingNode(null);
  };

  // Type/file/link node activation (double-tap / double-click target action).
  const activateNode = (id: string) => {
    const n = dataRef.current.nodes.find((x) => x.id === id);
    if (!n) return;
    if (n.type === 'text' && !readonly) setEditingNode(id);
    else if (n.type === 'file') openCard(n);
    else if (n.type === 'link') window.open((n as any).url, '_blank', 'noopener');
  };

  const openBoard=(file:string,fragment?:string)=>void openFile(file,{noteFragment:fragment});
  const openCard=(node:FileNode)=>{
    if(/\.pdf$/i.test(node.file))void openFile(node.file,{pdfFragment:pinned(node)?node.subpath?.replace(/^#/,''):'page='+(pdfPosition.current.get(node.id)??pdfPage(node))});
    else if(/\.canvas$/i.test(node.file))openBoard(node.file,node.subpath?.replace(/^#/,''));
    else void openFile(node.file);
  };

  const newId = () => {
    const bytes=crypto.getRandomValues(new Uint8Array(8));
    return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  };

  useLayoutEffect(()=>{
    if(!activePath||!scope)return;
    const board=openCanvasChannel(scope,activePath,dataRef.current,viewRef.current);
    channel.current=board;
    return ()=>{board.close();channel.current=undefined;};
  },[activePath,scope]);
  useEffect(()=>{channel.current?.select(sel.nodes,sel.edges);},[sel,scope]);
  useEffect(()=>{channel.current?.viewport(view);},[view,scope]);

  // Adopt external content (file switch / remote update) we didn't write ourselves.
  useEffect(() => {
    if (storeContent !== lastWritten.current) {
      drag.current = null;
      beforeDrag.current = null;
      setSearch(null);
      setPresentation(null);
      setExporting(null);
      setExtracting(false);
      lastSlides.current=undefined;
      setProperties(false);
      setReveal(undefined);
      setRename(undefined);
      undoStack.current = [];
      redoStack.current = [];
      setData(documentData);
      channel.current?.change(documentData,'external');
      lastWritten.current = storeContent;
      setSel(EMPTY_SEL);
      setEditingNode(null);
      setEditingEdge(null);
    }
  }, [storeContent, documentData]);

  // Reset selection/history when opening a different canvas file. View is set by
  // the zoom-to-fit effect below (so a freshly opened canvas fits the viewport).
  useEffect(() => {
    setSel(EMPTY_SEL);
    undoStack.current = [];
    redoStack.current = [];
    fittedFor.current = null;
    setHistV((v) => v + 1);
  }, [activePath]);

  // Zoom-to-fit once per opened canvas (after its data is parsed + viewport sized).
  // Guard: do nothing until the canvas actually has nodes — otherwise the rAF could
  // fire before content loads, fit an empty bbox (→ 100%), and mark the canvas as
  // fitted so the real data (one tick later) never re-fits. We only mark `fittedFor`
  // after a real fit, so the effect re-runs (via the `data` dep) until nodes exist.
  useEffect(() => {
    if (!activePath || fittedFor.current === activePath || navigation?.fragment) return;
    if (data.nodes.length === 0) return;
    const id = requestAnimationFrame(() => {
      if (!vpRef.current || !dataRef.current.nodes.length) return;
      fittedFor.current = activePath;
      zoomFit();
    });
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath, data]);

  // Two-finger pinch-to-zoom + two-finger pan (touch). Capture-phase listeners run
  // before React's node/viewport handlers, so a second finger always starts a pinch
  // (cancelling any single-finger drag) regardless of what's under the fingers.
  useEffect(() => {
    const vp = vpRef.current;
    if (!vp) return;
    if(presentation || exporting || extracting || pdfBusy)return;
    const pts = new Map<number, { x: number; y: number }>();
    let start: { dist: number; cx: number; cy: number; tx: number; ty: number; scale: number } | null = null;
    const snapshot = () => {
      const a = [...pts.values()];
      const r = vp.getBoundingClientRect();
      const dist = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) || 1;
      const cx = (a[0].x + a[1].x) / 2 - r.left;
      const cy = (a[0].y + a[1].y) / 2 - r.top;
      const v = viewRef.current;
      start = { dist, cx, cy, tx: v.tx, ty: v.ty, scale: v.scale };
    };
    const down = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) {
        cancelDrag();
        setConnecting(false);
        e.stopPropagation();
        snapshot();
      }
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' || !pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (start && pts.size >= 2) {
        e.preventDefault();
        e.stopPropagation();
        const a = [...pts.values()];
        const r = vp.getBoundingClientRect();
        const dist = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) || 1;
        const mx = (a[0].x + a[1].x) / 2 - r.left;
        const my = (a[0].y + a[1].y) / 2 - r.top;
        const scale = Math.min(4, Math.max(0.1, start.scale * (dist / start.dist)));

        const zoom = reading && lockZoom ? start.scale : scale;
        const ratio=zoom/start.scale;
        setView({scale:zoom,tx:(reading && lockPan?start.cx:mx)-(start.cx-start.tx)*ratio,
          ty:(reading && lockPan?start.cy:my)-(start.cy-start.ty)*ratio});
      }
    };
    const up = (e: PointerEvent) => {
      pts.delete(e.pointerId);
      if (pts.size < 2) start = null;
    };
    vp.addEventListener('pointerdown', down, { capture: true });
    vp.addEventListener('pointermove', move, { capture: true, passive: false });
    vp.addEventListener('pointerup', up, { capture: true });
    vp.addEventListener('pointercancel', up, { capture: true });
    return () => {
      vp.removeEventListener('pointerdown', down, { capture: true } as any);
      vp.removeEventListener('pointermove', move, { capture: true } as any);
      vp.removeEventListener('pointerup', up, { capture: true } as any);
      vp.removeEventListener('pointercancel', up, { capture: true } as any);
    };
  }, [reading,lockPan,lockZoom,presentation,exporting,extracting,pdfBusy]);

  // Reliable "tap/click outside → save the editing card" for ALL platforms.
  // Android Chrome frequently does NOT fire a textarea blur when the soft keyboard is
  // dismissed, so editing was lost. A capture-phase document pointerdown commits the
  // card whenever the press lands outside the textarea and its helper menus/pickers.
  useEffect(() => {
    if (!editingNode) return;
    const onDocDown = (e: PointerEvent) => {
      const ta = editTaRef.current;
      const t = e.target as HTMLElement | null;
      if (!ta || !t) return;
      if (t === ta || ta.contains(t)) return; // inside the textarea — keep editing
      // Helper UIs that legitimately steal focus while editing must not commit.
      if (t.closest('.canvas-textmenu, .canvas-linkpicker, .canvas-notepicker')) return;
      commitTextEdit();
    };
    document.addEventListener('pointerdown', onDocDown, true);
    return () => document.removeEventListener('pointerdown', onDocDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingNode]);

  // Apply a canvas state to the store (marks dirty) WITHOUT touching history.
  const applyData = useCallback(
    (next: CanvasData,reason:'edit'|'extract'|'undo'|'redo'|'pdf'='edit') => {
      dataRef.current = next;
      setData(next);
      const s = serializeCanvas(next);
      lastWritten.current = s;
      if(reason==='extract')useStore.setState({content:s,dirty:false});
      else setContent(s);
      channel.current?.change(next,reason);
    },
    [setContent, languageRevision],
  );

  // Commit a user edit: record the prior state for undo, then apply.
  const commit = useCallback(
    (next: CanvasData,mode:'edit'|'saved'|'pdf'='edit') => {
      if(blocked.current && mode==='edit') return;
      const previous = beforeDrag.current ?? dataRef.current;
      const snapshot = serializeCanvas(previous);
      beforeDrag.current = null;
      if (snapshot === serializeCanvas(next)) return;
      if (next.nodes.some(n=>isPortal(n)||n.styleAttributes || n.ratio || n.dynamicHeight || n.zIndex!==undefined || n.type==='group' && n.collapsed) ||
          next.edges.some(e=>e.styleAttributes || e.fromFloating || e.toFloating)) {
        if (!next.metadata?.version) next={...next,metadata:{...next.metadata,version:'1.0-1.0'}};
      }
      undoStack.current.push(snapshot);
      if (undoStack.current.length > 200) undoStack.current.shift();
      redoStack.current = [];
      setHistV((v) => v + 1);
      applyData(next,mode==='saved'?'extract':mode);
    },
    [applyData, languageRevision],
  );

  const undo = useCallback(() => {
    if (blocked.current || !undoStack.current.length) return;
    redoStack.current.push(serializeCanvas(dataRef.current));
    applyData(parseCanvas(undoStack.current.pop()!),'undo');
    setSel(EMPTY_SEL);
    setEditingNode(null);
    setEditingEdge(null);
    setHistV((v) => v + 1);
  }, [applyData, languageRevision]);

  const redo = useCallback(() => {
    if (blocked.current || !redoStack.current.length) return;
    undoStack.current.push(serializeCanvas(dataRef.current));
    applyData(parseCanvas(redoStack.current.pop()!),'redo');
    setSel(EMPTY_SEL);
    setEditingNode(null);
    setEditingEdge(null);
    setHistV((v) => v + 1);
  }, [applyData, languageRevision]);

  useEffect(() => {
    if (!useStore.getState().dirty || storeContent !== lastWritten.current) return;
    const id = window.setTimeout(() => { void save().catch(() => {}); }, 900);
    return () => window.clearTimeout(id);
  }, [storeContent, save]);

  // Track spacebar (hold-to-pan) + delete/escape.
  useEffect(() => {
    const isTyping = (t: EventTarget | null) =>
      t instanceof HTMLElement && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.isContentEditable);
    const down = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (presentation || exporting || extracting || pdfBusy || properties || e.defaultPrevented || useStore.getState().paletteOpen || useStore.getState().settingsOpen) return;
      if(e.target instanceof HTMLElement && e.target!==document.body && !vpRef.current?.contains(e.target)) return;
      if (mod && !e.shiftKey && e.key.toLowerCase()==='f') {
        e.preventDefault();
        openSearch();
        return;
      }
      if(e.key==='Escape' && search) {closeSearch();return;}
      if(e.key==='Escape' && isTyping(e.target)) return;
      if(e.key==='Escape' && focus) {setFocus(false);return;}
      if(!search && !isTyping(e.target) && !mod && ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)) {
        e.preventDefault();
        const action=e.altKey?'clone':e.shiftKey?'expand':'navigate';
        command((action+'-'+e.key.slice(5).toLowerCase()) as CanvasCommand);
        return;
      }
      if(readonly && (mod && ['z','y'].includes(e.key.toLowerCase()) || ['Backspace','Delete'].includes(e.key))) return;
      if (mod && (e.key === 'z' || e.key === 'Z')) {
        // ⌘Z / ⌘⇧Z — undo / redo (only when the canvas is focused / not typing).
        if (isTyping(e.target)) return;
        e.preventDefault();
        e.shiftKey ? redo() : undo();
        return;
      }
      if (mod && (e.key === 'y' || e.key === 'Y')) {
        if (isTyping(e.target)) return;
        e.preventDefault();
        redo();
        return;
      }
      if (e.code === 'Space' && !isTyping(e.target)) {
        space.current = true;
        if (vpRef.current) vpRef.current.style.cursor = 'grab';
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && !isTyping(e.target) && !editingNode) {
        deleteSelection();
        e.preventDefault();
      } else if (e.key === 'Escape') {
        setEditingNode(null);
        setEditingEdge(null);
        setSel(EMPTY_SEL);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        space.current = false;
        if (vpRef.current) vpRef.current.style.cursor = '';
      }
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingNode,sel,search,focus,readonly,visible,settings,properties,presentation,exporting,extracting,pdfBusy]);

  const toCanvas = (clientX: number, clientY: number) => {
    const r = vpRef.current!.getBoundingClientRect();
    const v = viewRef.current;
    return { x: (clientX - r.left - v.tx) / v.scale, y: (clientY - r.top - v.ty) / v.scale };
  };

  const connectionTarget=(cx:number,cy:number,from:string)=>{
    const hit=nodeAt(cx,cy);
    if(!hit || !isPortal(hit) || portalOwner(from))return hit;
    return [...scene.nodes].reverse().find(n=>scene.owners.get(n.id)===hit.id && !isPortal(n) &&
      cx>=n.x && cx<=n.x+n.width && cy>=n.y && cy<=n.y+n.height)??hit;
  };

  const nodeAt = (cx: number, cy: number): CanvasNode | null => {
    const ns = [...visible.nodes].sort((a,b)=>(a.zIndex??Infinity)-(b.zIndex??Infinity));
    // topmost first; groups are at the back so check non-groups first
    for (let i = ns.length - 1; i >= 0; i--) {
      const n = ns[i];
      if (n.type === 'group') continue;
      if (cx >= n.x && cx <= n.x + n.width && cy >= n.y && cy <= n.y + n.height) return n;
    }
    for (let i = ns.length - 1; i >= 0; i--) {
      const n = ns[i];
      if (n.type !== 'group') continue;
      if (cx >= n.x && cx <= n.x + n.width && cy >= n.y && cy <= n.y + n.height) return n;
    }
    return null;
  };

  // ---- Mutations -----------------------------------------------------------
  const updateNodes = (fn: (n: CanvasNode) => CanvasNode) =>
    commit({ ...dataRef.current, nodes: dataRef.current.nodes.map(fn) });

  const deleteSelection = () => {
    const d = dataRef.current;
    const s = selRef.current;
    if (!s.nodes.size && !s.edges.size) return;
    const removed=(id:string)=>s.nodes.has(portalOwner(id)??id);
    const next=changeEdges(d,e=>s.edges.has(e.id)||removed(e.fromNode)||removed(e.toNode)?undefined:e);
    next.nodes=next.nodes.filter(n=>!s.nodes.has(n.id));
    if (next.metadata?.startNode && s.nodes.has(next.metadata.startNode)) {
      next.metadata = {...next.metadata};
      delete next.metadata.startNode;
    }
    commit(next);
    setSel(EMPTY_SEL);
  };

  const setColor = (color: string | undefined) => {
    const d = dataRef.current;
    const s = selRef.current;
    const nodes = d.nodes.map((n) => (s.nodes.has(n.id) ? { ...n, color } : n));
    commit(changeEdges({...d,nodes},e=>s.edges.has(e.id)?{...e,color}:e));
    setShowColors(false);
  };

  // Set the text alignment of the selected text card(s). While editing, keep the
  // textarea's current (uncommitted) value so the commit doesn't revert typing.
  const setTextAlign = (align: TextAlign) => {
    const editId = editingNodeRef.current;
    const curText = editId ? editTaRef.current?.value : undefined;
    const targets = new Set<string>(editId ? [editId] : selRef.current.nodes);
    if (!targets.size) return;
    commit({
      ...dataRef.current,
      nodes: dataRef.current.nodes.map((n) => {
        if (n.type !== 'text' || !targets.has(n.id)) return n;
        const next: TextNode = { ...n, styleAttributes:{...n.styleAttributes,textAlign:align} };
        if (n.textAlign) next.textAlign=align;
        if (n.id === editId && curText != null) next.text = curText;
        return next;
      }),
    });
  };

  // Duplicate the selected nodes (+ edges fully within the selection) with an offset.
  const duplicateSelection = () => {
    const d = dataRef.current;
    const s = selRef.current;
    if (!s.nodes.size) return;
    const ids=withMembers(d.nodes,s.nodes);
    const idMap=new Map([...ids].map(id=>[id,newId()]));
    const dups=d.nodes.filter(n=>ids.has(n.id)).map(n=>({
      ...n,id:idMap.get(n.id)!,x:n.x+40,y:n.y+40,
      ...(n.type==='file' && n.interdimensionalEdges?{interdimensionalEdges:duplicatePortalEdges(n,idMap,newId)}:{}),
    }));
    const dupEdges = d.edges
      .filter((e) => ids.has(e.fromNode) && ids.has(e.toNode))
      .map((e) => ({ ...e, id: newId(), fromNode: idMap.get(e.fromNode)!, toNode: idMap.get(e.toNode)! }));
    commit({ ...d, nodes: [...d.nodes, ...dups], edges: [...d.edges, ...dupEdges] });
    setSel({ nodes: new Set([...s.nodes].map(id=>idMap.get(id)!)), edges: new Set() });
  };

  // z-order = array order (later = on top). Move selection to front / back.
  const reorder = (d:CanvasData,nodes:CanvasNode[])=>{
    commit({...d,nodes:d.nodes.some(n=>n.zIndex!==undefined)?nodes.map((n,zIndex)=>({...n,zIndex})):nodes});
  };
  const bringToFront = () => {
    const d = dataRef.current, s = selRef.current;
    reorder(d,[...d.nodes.filter(n=>!s.nodes.has(n.id)),...d.nodes.filter(n=>s.nodes.has(n.id))]);
  };
  const sendToBack = () => {
    const d = dataRef.current, s = selRef.current;
    reorder(d,[...d.nodes.filter(n=>s.nodes.has(n.id)),...d.nodes.filter(n=>!s.nodes.has(n.id))]);
  };

  // Align the selected nodes' edges/centers (multi-select).
  const alignSelection = (kind: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom') => {
    const d = dataRef.current, s = selRef.current;
    const ns = d.nodes.filter((n) => s.nodes.has(n.id));
    if (ns.length < 2) return;
    const minX = Math.min(...ns.map((n) => n.x)), maxX = Math.max(...ns.map((n) => n.x + n.width));
    const minY = Math.min(...ns.map((n) => n.y)), maxY = Math.max(...ns.map((n) => n.y + n.height));
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    const adj = (n: CanvasNode): Partial<CanvasNode> => {
      switch (kind) {
        case 'left': return { x: Math.round(minX) };
        case 'right': return { x: Math.round(maxX - n.width) };
        case 'hcenter': return { x: Math.round(cx - n.width / 2) };
        case 'top': return { y: Math.round(minY) };
        case 'bottom': return { y: Math.round(maxY - n.height) };
        case 'vcenter': return { y: Math.round(cy - n.height / 2) };
      }
    };
    commit({ ...d, nodes: d.nodes.map((n) => (s.nodes.has(n.id) ? { ...n, ...adj(n) } as CanvasNode : n)) });
  };

  // Right-click a node → Obsidian-style context menu with many actions.
  const openNodeMenu = (e: React.MouseEvent, node: CanvasNode) => {
    e.preventDefault();
    e.stopPropagation();
    if(readonly) return;
    // If the node isn't part of the current selection, select just it.
    let selNodes = selRef.current.nodes;
    if (!selNodes.has(node.id)) {
      selNodes = new Set([node.id]);
      setSel({ nodes: selNodes, edges: new Set() });
      selRef.current = { nodes: selNodes, edges: new Set() };
    }
    const multi = selNodes.size > 1;
    const colorNames: Record<string, string> = { '1': 'Red', '2': 'Orange', '3': 'Yellow', '4': 'Green', '5': 'Cyan', '6': 'Purple' };
    const colorSub: ContextMenuItem[] = [
      { get label() {return uiText("webobsidian.default-808d7d");}, onClick: () => setColor(undefined) },
      ...Object.keys(PRESET_COLORS).map((k) => ({ label: colorNames[k] ?? uiText("webobsidian.color-value0-e68c76", {value0: k}), onClick: () => setColor(k) })),
      ...settings.colors.flatMap((color,i)=>color?[{label:(i+7)+' · '+color,onClick:()=>setColor(String(i+7))}]:[]),
    ];
    const items: ContextMenuItem[] = [
      {label:uiText('canvas.copyCard'),icon:'link',onClick:()=>copyCard(node.id)},
      ...(settings.presentations?[{label:uiText('canvas.wrapSlide'),onClick:()=>command('wrapSlide')}]:[]),
      ...(!multi && settings.presentations?[{label:uiText('canvas.setStart'),onClick:()=>command('setStart')}]:[]),
      ...(settings.imageExport?[{label:uiText('canvas.exportSelection'),onClick:()=>command('exportSelection')}]:[]),
      ...(settings.portals?[{label:uiText('canvas.extract'),onClick:()=>command('extract')}]:[]),
      ...(!multi && settings.portals && node.type==='file' && /\.canvas$/i.test(node.file)?[
        {label:uiText(isPortal(node)?'canvas.closePortal':'canvas.openPortal'),onClick:()=>togglePortal(node)},
      ]:[]),
      ...(!multi && settings.pdfPages && isPdf(node)?[
        {label:uiText(pinned(node)?'canvas.unpinPage':'canvas.pinPage'),onClick:()=>void pdfAction(node,pinned(node)?'unpin':'pin')},
        {label:uiText('canvas.layoutPages'),onClick:()=>void pdfAction(node,'layout')},
        ...(pinned(node)?[{label:uiText('canvas.annotate'),onClick:()=>annotatePage(node)}]:[]),
      ]:[]),
      ...(node.type==='file' ? [
        {label:uiText('canvas.pullIncoming'),onClick:()=>void pullNotes('pullIncoming')},
        {label:uiText('canvas.pullOutgoing'),onClick:()=>void pullNotes('pullOutgoing')},
      ]:[]),
      ...(settings.groupTools ? [
        {label:uiText('canvas.group'),onClick:createGroup},
        ...(node.type==='group'?[{label:uiText('canvas.renameGroup'),onClick:()=>setRename(node.id)},
          {label:uiText(node.collapsed?'canvas.expandGroup':'canvas.collapseGroup'),onClick:()=>toggleGroup(node.id)}]:[]),
      ]:[]),
      ...(multi?[{label:uiText('canvas.flipX'),onClick:()=>command('flipX')},
        {label:uiText('canvas.flipY'),onClick:()=>command('flipY')},
        ...(selNodes.size===2?[{label:uiText('canvas.swap'),onClick:()=>command('swap')}]:[])]:[]),
      ...(node.type === 'text' ? [{ get label() {return uiText("interface.menu.edit");}, icon: 'pencil', onClick: () => setEditingNode(node.id) }] : []),
      ...(node.type === 'file' ? [{ get label() {return uiText("webobsidian.open-cf9b77");}, icon: 'arrow-up-right', onClick: () => openCard(node) }] : []),
      ...(node.type === 'link' ? [{ get label() {return uiText("webobsidian.open-link-d2de1a");}, icon: 'globe', onClick: () => window.open((node as any).url, '_blank', 'noopener') }] : []),
      { get label() {return uiText("plugins.canvas.action-set-color");}, icon: 'palette', submenu: colorSub },
      { get label() {return uiText("webobsidian.duplicate-972d57");}, icon: 'file-plus', onClick: duplicateSelection },
      { get label() {return uiText("plugins.canvas.action-zoom-to-selection");}, icon: 'zoom-in', onClick: zoomToSelection },
      { label: '', separator: true },
      { get label() {return uiText("webobsidian.bring-to-front-1f65ed");}, onClick: bringToFront },
      { get label() {return uiText("webobsidian.send-to-back-e259d4");}, onClick: sendToBack },
      ...(multi
        ? [{
            get label() {return uiText("plugins.canvas.action-align");}, icon: 'columns', submenu: [
              { get label() {return uiText("webobsidian.align-left-b442b4");}, onClick: () => alignSelection('left') },
              { get label() {return uiText("webobsidian.align-center-horizontally-0f49ab");}, onClick: () => alignSelection('hcenter') },
              { get label() {return uiText("webobsidian.align-right-9bb446");}, onClick: () => alignSelection('right') },
              { get label() {return uiText("plugins.canvas.action-align-top");}, onClick: () => alignSelection('top') },
              { get label() {return uiText("webobsidian.align-center-vertically-685eac");}, onClick: () => alignSelection('vcenter') },
              { get label() {return uiText("plugins.canvas.action-align-bottom");}, onClick: () => alignSelection('bottom') },
            ],
          }]
        : []),
      { label: '', separator: true },
      { get label() {return uiText("webobsidian.remove-e96390");}, icon: 'trash', danger: true, onClick: deleteSelection },
    ];
    openContextMenu({ x: e.clientX, y: e.clientY, items });
  };

  // Set arrow direction on the selected edges (Obsidian's dropdown):
  // non = no arrows, uni = arrow at the `to` end, bi = arrows at both ends.
  const setEdgeDirection = (kind: 'non' | 'uni' | 'bi') => {
    const ends =
      kind === 'non' ? { fromEnd: 'none' as const, toEnd: 'none' as const }
      : kind === 'bi' ? { fromEnd: 'arrow' as const, toEnd: 'arrow' as const }
      : { fromEnd: 'none' as const, toEnd: 'arrow' as const };
    commit(changeEdges(dataRef.current,e=>selRef.current.edges.has(e.id)?{...e,...ends}:e));
    setShowDir(false);
  };

  const removeEdgeLabel = () => {
    commit(changeEdges(dataRef.current,e=>selRef.current.edges.has(e.id)?{...e,label:undefined}:e));
  };

  // Wrap the current selection in the editing textarea with markdown markers.
  // (Buttons preventDefault on mousedown so the textarea keeps focus.)
  const applyFormat = (before: string, after = before, blockPrefix = false) => {
    const ta = editTaRef.current;
    if (!ta) return;
    const s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
    if (blockPrefix) {
      // Insert prefix at the start of the line containing the caret.
      const lineStart = v.lastIndexOf('\n', s - 1) + 1;
      ta.value = v.slice(0, lineStart) + before + v.slice(lineStart);
      ta.focus();
      ta.selectionStart = ta.selectionEnd = e + before.length;
    } else {
      const selected = v.slice(s, e);
      ta.value = v.slice(0, s) + before + selected + after + v.slice(e);
      ta.focus();
      ta.selectionStart = s + before.length;
      ta.selectionEnd = e + before.length + selected.length;
    }
  };

  // Toggle a symmetric inline marker (bold/italic/…) around the selection:
  // wraps if absent, unwraps if the markers are already inside or just outside it.
  const toggleWrap = (mark: string) => {
    const ta = editTaRef.current;
    if (!ta) return;
    const s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
    const sel = v.slice(s, e);
    const m = mark.length;
    if (sel.length >= 2 * m && sel.startsWith(mark) && sel.endsWith(mark)) {
      const inner = sel.slice(m, sel.length - m);
      ta.value = v.slice(0, s) + inner + v.slice(e);
      ta.focus();
      ta.selectionStart = s; ta.selectionEnd = s + inner.length;
    } else if (v.slice(s - m, s) === mark && v.slice(e, e + m) === mark) {
      ta.value = v.slice(0, s - m) + sel + v.slice(e + m);
      ta.focus();
      ta.selectionStart = s - m; ta.selectionEnd = e - m;
    } else {
      ta.value = v.slice(0, s) + mark + sel + mark + v.slice(e);
      ta.focus();
      ta.selectionStart = s + m; ta.selectionEnd = e + m + sel.length;
    }
  };

  // Obsidian editor hotkeys, on the plain textarea (parity with the main editor's
  // obsidianKeymap): ⌘B bold · ⌘I italic · ⌘K add link · ⌘L task · ⌘/ comment.
  const onTextKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') { (e.target as HTMLTextAreaElement).blur(); return; }
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'b') { e.preventDefault(); toggleWrap('**'); }
    else if (k === 'i') { e.preventDefault(); toggleWrap('*'); }
    else if (k === 'k') { e.preventDefault(); openLinkPicker(); }
    else if (k === 'l') { e.preventDefault(); setLinePrefix('- [ ] '); }
    else if (k === '/') { e.preventDefault(); toggleWrap('%%'); }
  };

  // Replace the block prefix (heading/list/quote) on the caret's line.
  const setLinePrefix = (prefix: string) => {
    const ta = editTaRef.current;
    if (!ta) return;
    const v = ta.value, s = ta.selectionStart;
    const lineStart = v.lastIndexOf('\n', s - 1) + 1;
    let lineEnd = v.indexOf('\n', s);
    if (lineEnd < 0) lineEnd = v.length;
    let line = v.slice(lineStart, lineEnd);
    line = line.replace(/^(\s*)(#{1,6}\s+|>\s+|-\s\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+)/, '$1');
    const newLine = prefix + line;
    ta.value = v.slice(0, lineStart) + newLine + v.slice(lineEnd);
    ta.focus();
    ta.selectionStart = ta.selectionEnd = s + (newLine.length - (lineEnd - lineStart));
  };

  // Insert text at the caret, replacing any selection.
  const insertAtCaret = (text: string) => {
    const ta = editTaRef.current;
    if (!ta) return;
    const s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
    ta.value = v.slice(0, s) + text + v.slice(e);
    ta.focus();
    ta.selectionStart = ta.selectionEnd = s + text.length;
  };

  // Strip inline markdown markers from the selection.
  const clearFormatting = () => {
    const ta = editTaRef.current;
    if (!ta) return;
    const s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
    const sel = v.slice(s, e).replace(/(\*\*|__|~~|==|\*|_|`|\$|%%)/g, '');
    ta.value = v.slice(0, s) + sel + v.slice(e);
    ta.focus();
    ta.selectionStart = s; ta.selectionEnd = s + sel.length;
  };

  const doClipboard = (kind: 'cut' | 'copy') => { try { document.execCommand(kind); } catch { /* ignore */ } };
  const doPaste = async () => { try { insertAtCaret(await navigator.clipboard.readText()); } catch { /* ignore */ } };

  // "Add link" → open a note-search dropdown anchored at the caret.
  const openLinkPicker = () => {
    const ta = editTaRef.current;
    if (!ta) return;
    linkInsertPos.current = { start: ta.selectionStart, end: ta.selectionEnd };
    const r = ta.getBoundingClientRect();
    setLinkFilter('');
    setLinkPicker({ x: r.left, y: Math.min(r.bottom, window.innerHeight - 300) });
  };

  // Insert [[name]] at the saved caret and keep editing.
  const insertWikilink = (path: string, name: string) => {
    const ta = editTaRef.current;
    const pos = linkInsertPos.current;
    if (!ta || !pos) return;
    const base = name.replace(/\.md$/i, '');
    const link = `[[${base}]]`;
    ta.value = ta.value.slice(0, pos.start) + link + ta.value.slice(pos.end);
    ta.focus();
    ta.selectionStart = ta.selectionEnd = pos.start + link.length;
    setLinkPicker(null);
    void path;
  };

  // Obsidian editor context-menu structure (mined from obsidian.asar i18n).
  const textMenuItems = (): FmtItem[] => [
    { get label() {return uiText("interface.formatting.insert-link");}, act: openLinkPicker },
    { get label() {return uiText("interface.formatting.insert-external-link");}, act: () => applyFormat('[', '](https://)') },
    { sep: true },
    { get label() {return uiText("interface.formatting.label-formatting");}, sub: [
      { get label() {return uiText("webobsidian.bold-19e074");}, act: () => toggleWrap('**') },
      { get label() {return uiText("interface.formatting.toggle-italics");}, act: () => toggleWrap('*') },
      { get label() {return uiText("webobsidian.strikethrough-a93b9a");}, act: () => toggleWrap('~~') },
      { get label() {return uiText("webobsidian.highlight-e1da92");}, act: () => toggleWrap('==') },
      { get label() {return uiText("webobsidian.code-adac69");}, act: () => toggleWrap('`') },
      { get label() {return uiText("webobsidian.math-3edf0d");}, act: () => toggleWrap('$') },
      { get label() {return uiText("webobsidian.comment-153d7a");}, act: () => toggleWrap('%%') },
      { sep: true },
      { get label() {return uiText("webobsidian.clear-formatting-6c8a26");}, act: clearFormatting },
    ] },
    { get label() {return uiText("interface.formatting.label-paragraph");}, sub: [
      { get label() {return uiText("interface.formatting.toggle-bullet-list");}, act: () => setLinePrefix('- ') },
      { get label() {return uiText("interface.formatting.toggle-numbered-list");}, act: () => setLinePrefix('1. ') },
      { get label() {return uiText("interface.formatting.toggle-checklist");}, act: () => setLinePrefix('- [ ] ') },
      { sep: true },
      ...[1, 2, 3, 4, 5, 6].map((l) => ({ get label() {return uiText("webobsidian.heading-value0-390a28", {value0: l});}, act: () => setLinePrefix('#'.repeat(l) + ' ') })),
      { get label() {return uiText("webobsidian.body-718a7e");}, act: () => setLinePrefix('') },
      { sep: true },
      { get label() {return uiText("webobsidian.quote-309028");}, act: () => setLinePrefix('> ') },
    ] },
    { get label() {return uiText("plugins.canvas.action-align");}, sub: [
      { get label() {return uiText("webobsidian.align-left-b442b4");}, act: () => setTextAlign('left') },
      { get label() {return uiText("webobsidian.align-center-97b689");}, act: () => setTextAlign('center') },
      { get label() {return uiText("webobsidian.align-right-9bb446");}, act: () => setTextAlign('right') },
    ] },
    { get label() {return uiText("interface.formatting.label-insert");}, sub: [
      { get label() {return uiText("webobsidian.table-0424f6");}, act: () => insertAtCaret('\n| Column 1 | Column 2 |\n| --- | --- |\n|  |  |\n') },
      { get label() {return uiText("webobsidian.callout-f1647a");}, act: () => insertAtCaret('> [!note]\n> ') },
      { get label() {return uiText("interface.formatting.insert-code-block");}, act: () => applyFormat('```\n', '\n```') },
      { get label() {return uiText("interface.formatting.insert-math-block");}, act: () => applyFormat('$$\n', '\n$$') },
      { get label() {return uiText("interface.formatting.insert-horizontal-rule");}, act: () => insertAtCaret('\n\n---\n\n') },
      { get label() {return uiText("webobsidian.footnote-40e31a");}, act: () => insertAtCaret('[^1]') },
    ] },
    { sep: true },
    { get label() {return uiText("interface.menu.cut");}, act: () => doClipboard('cut') },
    { get label() {return uiText("interface.menu.copy");}, act: () => doClipboard('copy') },
    { get label() {return uiText("interface.menu.paste");}, act: () => { void doPaste(); } },
    { get label() {return uiText("webobsidian.select-all-913aff");}, act: () => editTaRef.current?.select() },
  ];

  const place = (value:number) => settings.snap ? Math.round(value/settings.grid)*settings.grid : Math.round(value);
  const newText = (cx:number,cy:number):TextNode => ({
    id:newId(),type:'text',text:'',x:place(cx-settings.textWidth/2),y:place(cy-settings.textHeight/2),
    width:settings.textWidth,height:settings.textHeight,
    ...(settings.dynamicHeight?{dynamicHeight:true}:{}),
  });
  const newFile = (file:string,cx:number,cy:number):CanvasNode => {
    const width=IMG_RE.test(file)?300:settings.fileWidth;
    const height=IMG_RE.test(file)?200:settings.fileHeight;
    return {id:newId(),type:'file',file,x:place(cx-width/2),y:place(cy-height/2),width,height};
  };
  const addTextNode = (cx: number, cy: number) => {
    const node = newText(cx,cy);
    commit({ ...dataRef.current, nodes: [...dataRef.current.nodes, node] });
    setSel({ nodes: new Set([node.id]), edges: new Set() });
    setEditingNode(node.id);
  };

  /** Canvas coords at the center of the visible viewport. */
  const viewCenter = () => {
    const r = vpRef.current!.getBoundingClientRect();
    return { x: (r.width / 2 - view.tx) / view.scale, y: (r.height / 2 - view.ty) / view.scale };
  };

  /** Drop a file node (note embed or image) at a canvas point. */
  const addFileNode = (file: string, cx: number, cy: number) => {
    const node = newFile(file,cx,cy);
    commit({ ...dataRef.current, nodes: [...dataRef.current.nodes, node] });
    setSel({ nodes: new Set([node.id]), edges: new Set() });
  };

  /** Attach an edge endpoint to a freshly created node, side facing the fixed end. */
  const attachEnd = (edges: CanvasEdge[], nodes: CanvasNode[], edgeId: string, end: 'from' | 'to', newId2: string) => {
    const ed = edges.find((x) => x.id === edgeId);
    const fixedId = ed ? (end === 'from' ? ed.toNode : ed.fromNode) : null;
    const fixed = nodes.find((n) => n.id === fixedId);
    const target = nodes.find((n) => n.id === newId2)!;
    const side = fixed ? nearestSide(target, centerOf(fixed).x, centerOf(fixed).y) : 'left';
    return edges.map((x) =>
      x.id === edgeId
        ? end === 'from'
          ? { ...x, fromNode: newId2, fromSide: side }
          : { ...x, toNode: newId2, toSide: side }
        : x,
    );
  };

  /** Drop a new text card at (cx,cy) and connect the dragged edge end to it. */
  const addConnectedTextNode = (cx: number, cy: number, edgeId: string, end: 'from' | 'to') => {
    const node = newText(cx,cy);
    const nodes = [...dataRef.current.nodes, node];
    const edges = attachEnd(dataRef.current.edges, nodes, edgeId, end, node.id);
    commit({ ...dataRef.current, nodes, edges });
    setSel({ nodes: new Set([node.id]), edges: new Set() });
    setEditingNode(node.id);
  };

  /** Drop a file node at (cx,cy) and connect the dragged edge end to it. */
  const addConnectedFileNode = (file: string, cx: number, cy: number, edgeId: string, end: 'from' | 'to') => {
    const node = newFile(file,cx,cy);
    const nodes = [...dataRef.current.nodes, node];
    const edges = attachEnd(dataRef.current.edges, nodes, edgeId, end, node.id);
    commit({ ...dataRef.current, nodes, edges });
    setSel({ nodes: new Set([node.id]), edges: new Set() });
  };

  // Compute a resized rect from a resize drag + current canvas point (used by move + up).
  const resizeRect = (dr: { id:string; handle: string; rect0: { x: number; y: number; width: number; height: number }; cx: number; cy: number }, c: { x: number; y: number }) => {
    const dx = c.x - dr.cx, dy = c.y - dr.cy;
    const r = { ...dr.rect0 };
    const minW = 60, minH = 40;
    if (dr.handle.includes('e')) r.width = Math.max(minW, dr.rect0.width + dx);
    if (dr.handle.includes('s')) r.height = Math.max(minH, dr.rect0.height + dy);
    if (dr.handle.includes('w')) { const w = Math.max(minW, dr.rect0.width - dx); r.x = dr.rect0.x + (dr.rect0.width - w); r.width = w; }
    if (dr.handle.includes('n')) { const h = Math.max(minH, dr.rect0.height - dy); r.y = dr.rect0.y + (dr.rect0.height - h); r.height = h; }
    const ratio = dataRef.current.nodes.find(n=>n.id===dr.id)?.ratio;
    if (ratio && ratio>0 && Number.isFinite(ratio)) {
      const byWidth = /[ew]/.test(dr.handle);
      r.width = Math.max(minW,minH*ratio,byWidth?r.width:r.height*ratio);
      r.height = r.width/ratio;
      if(dr.handle.includes('w')) r.x=dr.rect0.x+dr.rect0.width-r.width;
      if(dr.handle.includes('n')) r.y=dr.rect0.y+dr.rect0.height-r.height;
    }
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  };

  const onImagePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if(blocked.current) return;
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const { path } = await api.upload(f, undefined, activePath ?? '');
      const c = viewCenter();
      addFileNode(path, c.x, c.y);
      notify(uiText("webobsidian.inserted-value0-dac12f", {value0: path}));
    } catch (err: any) {
      notify(err?.message ?? uiText("webobsidian.upload-failed-ad0d06"));
    }
  };

  const noteList = useMemo(() => flattenFiles(tree), [tree, languageRevision]);
  const filteredNotes = useMemo(() => {
    const q = noteFilter.trim().toLowerCase();
    const list = q ? noteList.filter((f) => f.path.toLowerCase().includes(q)) : noteList;
    return list.slice(0, 50);
  }, [noteList, noteFilter, languageRevision]);

  const filteredLinks = useMemo(() => {
    const q = linkFilter.trim().toLowerCase();
    const list = q ? noteList.filter((f) => f.path.toLowerCase().includes(q)) : noteList;
    return list.slice(0, 50);
  }, [noteList, linkFilter, languageRevision]);

  // ---- Pointer handling on the viewport ------------------------------------
  const onViewportPointerDown = (e: React.PointerEvent) => {
    if(presentation || exporting || extracting || pdfBusy || reading && lockPan) return;
    // Middle- or right-drag pans from anywhere (Obsidian parity), even over a node.
    if (e.button === 1 || e.button === 2) {
      try { vpRef.current?.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      drag.current = { mode: 'pan', sx: e.clientX, sy: e.clientY, tx: view.tx, ty: view.ty, moved: false };
      if (vpRef.current) vpRef.current.style.cursor = 'grabbing';
      return;
    }
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('.canvas-node, .canvas-handle, .canvas-port, .canvas-edge-hit, .canvas-edge-endpoint, .canvas-toolbar, .canvas-menu, .canvas-notepicker, .canvas-dropmenu, .canvas-textmenu, .canvas-edge-label')) {
      return; // handled by the element's own onPointerDown
    }
    if (edgeDrop) setEdgeDrop(null);
    if (textMenu) setTextMenu(null);
    if (linkPicker) {
      // Dismiss the link dropdown → commit the card and finish editing.
      setLinkPicker(null);
      commitTextEdit();
    }
    try { vpRef.current?.setPointerCapture(e.pointerId); } catch { /* synthetic/inactive pointer */ }
    // Plain left-drag on empty canvas = PAN (per user preference); Shift+drag (mouse)
    // = marquee select. Pan also via Space-drag and middle/right-drag (handled above);
    // a single finger pans on touch (two fingers pinch/zoom).
    if (e.shiftKey && !space.current && e.pointerType !== 'touch') {
      const c = toCanvas(e.clientX, e.clientY);
      drag.current = { mode: 'marquee', cx: c.x, cy: c.y, additive: true };
    } else {
      drag.current = { mode: 'pan', sx: e.clientX, sy: e.clientY, tx: view.tx, ty: view.ty, moved: false };
      if (vpRef.current && e.pointerType !== 'touch') vpRef.current.style.cursor = 'grabbing';
    }
  };

  const beginNodeDrag = (e: React.PointerEvent, id: string) => {
    // Let clicks on internal links / anchors follow through (don't start a drag,
    // which would capture the pointer and swallow the click). Viewport pan is
    // still suppressed because the target is inside .canvas-node.
    if ((e.target as HTMLElement).closest('[data-wikilink], a')) return;
    // Let middle/right buttons bubble to the viewport so a pan can start over a node.
    if (e.button !== 0) return;
    e.stopPropagation();
    // Touch double-tap → activate (edit text / open file / open link). Android Chrome
    // does not reliably synthesize dblclick from two taps, so detect it ourselves.
    if (e.pointerType === 'touch') {
      const last = lastTap.current;
      if (last && last.id === id && e.timeStamp - last.t < 350) {
        lastTap.current = null;
        activateNode(id);
        return;
      }
      lastTap.current = { id, t: e.timeStamp };
    }
    // NOTE: do NOT setPointerCapture here — capturing on pointerdown retargets the
    // subsequent click/dblclick to the viewport, which would break double-click-to-edit.
    // We capture lazily on the first real move (see onViewportPointerMove 'move').
    if (space.current) {
      try { vpRef.current?.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      drag.current = { mode: 'pan', sx: e.clientX, sy: e.clientY, tx: view.tx, ty: view.ty, moved: false };
      return;
    }
    // selection logic
    let nextNodes: Set<string>;
    if (e.shiftKey) {
      nextNodes = new Set(sel.nodes);
      nextNodes.has(id) ? nextNodes.delete(id) : nextNodes.add(id);
    } else if (sel.nodes.has(id)) {
      nextNodes = sel.nodes;
    } else {
      nextNodes = new Set([id]);
    }
    const nextSel = { nodes: nextNodes, edges: e.shiftKey ? sel.edges : new Set<string>() };
    setSel(nextSel);
    if(readonly) return;
    const ids=withMembers(dataRef.current.nodes,nextNodes);
    const orig = new Map<string, { x: number; y: number }>();
    for (const n of dataRef.current.nodes) if (ids.has(n.id)) orig.set(n.id, { x: n.x, y: n.y });
    const c = toCanvas(e.clientX, e.clientY);
    beforeDrag.current = dataRef.current;
    drag.current = { mode: 'move', cx: c.x, cy: c.y, orig, moved: false };
  };

  const beginResize = (e: React.PointerEvent, id: string, handle: string) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    try { vpRef.current?.setPointerCapture(e.pointerId); } catch { /* synthetic/inactive pointer */ }
    const n = dataRef.current.nodes.find((x) => x.id === id);
    if (!n) return;
    const c = toCanvas(e.clientX, e.clientY);
    beforeDrag.current = dataRef.current;
    drag.current = { mode: 'resize', id, handle, rect0: { x: n.x, y: n.y, width: n.width, height: n.height }, cx: c.x, cy: c.y };
  };

  const beginConnect = (e: React.PointerEvent, id: string, side: CanvasSide) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    try { vpRef.current?.setPointerCapture(e.pointerId); } catch { /* synthetic/inactive pointer */ }
    drag.current = { mode: 'connect', fromNode: id, fromSide: side };
    const c = toCanvas(e.clientX, e.clientY);
    setConnectTo({ x: c.x, y: c.y, node: null });
    setConnecting(true);
  };

  // Grab an existing edge's endpoint and drag it out (reconnect / extend), like Obsidian.
  const beginReconnect = (e: React.PointerEvent, edgeId: string, end: 'from' | 'to') => {
    e.stopPropagation();
    if (e.button !== 0) return;
    try { vpRef.current?.setPointerCapture(e.pointerId); } catch { /* synthetic/inactive pointer */ }
    drag.current = { mode: 'reconnect', edgeId, end };
    const c = toCanvas(e.clientX, e.clientY);
    setConnectTo({ x: c.x, y: c.y, node: null });
    setConnecting(true);
  };

  /** The node id at the OTHER end of an edge (the one that stays fixed). */
  const fixedEndNode = (edgeId: string, end: 'from' | 'to') => {
    const ed = dataRef.current.edges.find((x) => x.id === edgeId);
    return ed ? (end === 'from' ? ed.toNode : ed.fromNode) : null;
  };

  const onViewportPointerMove = (e: React.PointerEvent) => {
    const dr = drag.current;
    if (!dr) return;
    if (dr.mode === 'pan') {
      const ddx = e.clientX - dr.sx, ddy = e.clientY - dr.sy;
      if (Math.abs(ddx) > 2 || Math.abs(ddy) > 2) dr.moved = true;
      setView((v) => ({ ...v, tx: dr.tx + ddx, ty: dr.ty + ddy }));
      return;
    }
    const c = toCanvas(e.clientX, e.clientY);
    if (dr.mode === 'move') {
      let dx = c.x - dr.cx;
      let dy = c.y - dr.cy;
      // Shift while moving locks to the dominant axis (Obsidian parity).
      if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
        // Capture on the first real move so the drag survives the cursor leaving a
        // node — but NOT on pointerdown, so a plain click/dblclick still targets the node.
        if (!dr.moved) { try { vpRef.current?.setPointerCapture(e.pointerId); } catch { /* ignore */ } }
        dr.moved = true;
      }
      // Alignment snapping: line the moving rects' edges/centers up with the other
      // nodes, and draw guide lines (skipped while Alt/Ctrl frees the drag).
      let gx: SnapGuide | null = null, gy: SnapGuide | null = null;
      if (dr.moved && settings.snap && snapEnabled(e)) {
        const first=dr.orig.values().next().value;
        if(first) {dx=place(first.x+dx)-first.x;dy=place(first.y+dy)-first.y;}
      } else if (dr.moved && snapEnabled(e)) {
        const moving: Rect[] = [];
        const statics: Rect[] = [];
        for (const n of dataRef.current.nodes) {
          const o = dr.orig.get(n.id);
          if (o) moving.push({ x: o.x + dx, y: o.y + dy, width: n.width, height: n.height });
          else if (n.type !== 'group') statics.push({ x: n.x, y: n.y, width: n.width, height: n.height });
        }
        const dist = Math.ceil(SNAP_BASE / viewRef.current.scale);
        const s = snapMove(moving, statics, dist);
        dx += s.dx; dy += s.dy; gx = s.x; gy = s.y;
      }
      setSnap(gx || gy ? { x: gx, y: gy } : null);
      setData((d) => ({
        ...d,
        nodes: d.nodes.map((n) => {
          const o = dr.orig.get(n.id);
          return o ? { ...n, x: Math.round(o.x + dx), y: Math.round(o.y + dy) } : n;
        }),
      }));
    } else if (dr.mode === 'resize') {
      const r = resizeRect(dr, c);
      setData((d) => ({ ...d, nodes: d.nodes.map((n) => (n.id === dr.id ? { ...n, ...r } : n)) }));
    } else if (dr.mode === 'marquee') {
      setMarquee({
        x: Math.min(dr.cx, c.x),
        y: Math.min(dr.cy, c.y),
        w: Math.abs(c.x - dr.cx),
        h: Math.abs(c.y - dr.cy),
      });
    } else if (dr.mode === 'connect') {
      const over = connectionTarget(c.x,c.y,dr.fromNode);
      const node = over && over.id !== dr.fromNode ? over.id : null;
      setConnectTo({ x: c.x, y: c.y, node, side: node ? nearestSide(over!, c.x, c.y) : undefined });
    } else if (dr.mode === 'reconnect') {
      const over = nodeAt(c.x, c.y);
      const fixed = fixedEndNode(dr.edgeId, dr.end);
      const node = over && over.id !== fixed ? over.id : null;
      setConnectTo({ x: c.x, y: c.y, node, side: node ? nearestSide(over!, c.x, c.y) : undefined });
    }
  };

  const onViewportPointerUp = (e: React.PointerEvent) => {
    const dr = drag.current;
    drag.current = null;
    setSnap(null); // drop any alignment guides
    try { vpRef.current?.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    if (vpRef.current) vpRef.current.style.cursor = space.current ? 'grab' : '';
    if (!dr) return;
    if (dr.mode === 'move' && !dr.moved) {
      if (beforeDrag.current) setData(beforeDrag.current);
      beforeDrag.current = null;
    }
    if (dr.mode === 'pan') {
      // A click on empty canvas (no real drag) clears the selection.
      if (!dr.moved) {
        setSel(EMPTY_SEL);
        setEditingNode(null);
        setEditingEdge(null);
        if (notePicker) setNotePicker(false);
      }
    } else if (dr.mode === 'move' && dr.moved) {
      commit(dataRef.current); // persist new positions
    } else if (dr.mode === 'resize') {
      // Commit the freshly-computed rect (don't rely on possibly-stale dataRef).
      const c = toCanvas(e.clientX, e.clientY);
      const r = resizeRect(dr, c);
      commit({ ...dataRef.current, nodes: dataRef.current.nodes.map((n) => (n.id === dr.id ? { ...n, ...r } : n)) });
    } else if (dr.mode === 'marquee') {
      const m = marquee;
      setMarquee(null);
      if (!m || (m.w < 3 && m.h < 3)) {
        // A plain left-click on empty canvas (no drag) clears the selection.
        if (!dr.additive) {
          setSel(EMPTY_SEL);
          setEditingNode(null);
          setEditingEdge(null);
          if (notePicker) setNotePicker(false);
        }
        return;
      }
      const hit = visible.nodes.filter(
        (n) => n.x < m.x + m.w && n.x + n.width > m.x && n.y < m.y + m.h && n.y + n.height > m.y,
      );
      setSel((prev) => {
        const nodes = dr.additive ? new Set(prev.nodes) : new Set<string>();
        hit.forEach((n) => nodes.add(n.id));
        return { nodes, edges: dr.additive ? prev.edges : new Set() };
      });
    } else if (dr.mode === 'connect') {
      setConnectTo(null);
      setConnecting(false);
      // Compute the drop target from the event directly (React state lags one frame).
      const c = toCanvas(e.clientX, e.clientY);
      const over=connectionTarget(c.x,c.y,dr.fromNode);
      if (over && over.id!==dr.fromNode && portalOwner(dr.fromNode)!==over.id) {
        const toSide = nearestSide(over, c.x, c.y); // snap to the anchor nearest the cursor
        const edge: CanvasEdge = {
          id: newId(),
          fromNode: dr.fromNode,
          fromSide: dr.fromSide,
          toNode: over.id,
          toSide,
          toEnd: 'arrow',
        };
        commit(connectEdge(dataRef.current,edge));
        setSel({ nodes: new Set(), edges: new Set([edge.id]) });
      }
    } else if (dr.mode === 'reconnect') {
      setConnectTo(null);
      setConnecting(false);
      const c = toCanvas(e.clientX, e.clientY);
      const over = nodeAt(c.x, c.y);
      const fixed = fixedEndNode(dr.edgeId, dr.end);
      if (over && over.id !== fixed) {
        const side = nearestSide(over, c.x, c.y);
        commit({
          ...dataRef.current,
          edges: dataRef.current.edges.map((ed) =>
            ed.id === dr.edgeId
              ? dr.end === 'from'
                ? { ...ed, fromNode: over.id, fromSide: side }
                : { ...ed, toNode: over.id, toSide: side }
              : ed,
          ),
        });
        setSel({ nodes: new Set(), edges: new Set([dr.edgeId]) });
      } else {
        // Dropped on empty canvas → offer to create a node here, connected.
        setEdgeDrop({ sx: e.clientX, sy: e.clientY, cx: c.x, cy: c.y, edgeId: dr.edgeId, end: dr.end });
      }
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    if(presentation || exporting || extracting || pdfBusy || reading && lockZoom) return;
    // Plain wheel zooms toward the cursor, like Obsidian Canvas.
    const r = vpRef.current!.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    setView((v) => {
      const factor = Math.exp(-e.deltaY * 0.0015);
      const scale = Math.min(4, Math.max(0.1, v.scale * factor));
      const k = scale / v.scale;
      return { scale, tx: px - (px - v.tx) * k, ty: py - (py - v.ty) * k };
    });
  };

  const zoomBy = (factor: number) => {
    const r = vpRef.current!.getBoundingClientRect();
    const px = r.width / 2, py = r.height / 2;
    setView((v) => {
      const scale = Math.min(4, Math.max(0.1, v.scale * factor));
      const k = scale / v.scale;
      return { scale, tx: px - (px - v.tx) * k, ty: py - (py - v.ty) * k };
    });
  };

  const zoomFit = () => {
    const bb = nodesBBox(visible.nodes);
    const r = vpRef.current!.getBoundingClientRect();
    if (!bb) {
      setView({ tx: r.width / 2, ty: r.height / 2, scale: 1 });
      return;
    }
    const pad = 80;
    const scale = Math.max(0.1, Math.min((r.width - pad) / bb.width, (r.height - pad) / bb.height, 1));
    const tx = r.width / 2 - (bb.x + bb.width / 2) * scale;
    const ty = r.height / 2 - (bb.y + bb.height / 2) * scale;
    setView({ tx, ty, scale });
  };

  const resetZoom = () => {
    const r = vpRef.current!.getBoundingClientRect();
    setView((v) => {
      const px = r.width / 2, py = r.height / 2;
      const k = 1 / v.scale;
      return { scale: 1, tx: px - (px - v.tx) * k, ty: py - (py - v.ty) * k };
    });
  };

  /** Canvas-space bbox of the current selection (selected nodes + edge endpoints). */
  const selectionBBox = () => {
    const d = visible;
    const byId = nodeById;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, any = false;
    const add = (x: number, y: number, w = 0, h = 0) => {
      any = true;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h);
    };
    d.nodes.forEach((n) => sel.nodes.has(n.id) && add(n.x, n.y, n.width, n.height));
    displayEdges.forEach((e) => {
      if (!sel.edges.has(e.id)) return;
      const a = byId.get(e.fromNode), b = byId.get(e.toNode);
      if (!a || !b) return;
      const {from:p1,to:p2}=edgeAnchors(e,a,b);
      add(p1.x, p1.y); add(p2.x, p2.y);
    });
    return any ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : null;
  };

  const zoomToSelection = () => zoomBounds(selectionBBox());
  const zoomBounds = (bb:Rect|null) => {
    const r = vpRef.current!.getBoundingClientRect();
    if (!bb) return;
    const pad = 120;
    const scale = Math.min(2, Math.max(0.1, Math.min((r.width - pad) / Math.max(bb.width, 1), (r.height - pad) / Math.max(bb.height, 1))));
    setView({
      scale,
      tx: r.width / 2 - (bb.x + bb.width / 2) * scale,
      ty: r.height / 2 - (bb.y + bb.height / 2) * scale,
    });
  };

  const onBackgroundDoubleClick = (e: React.MouseEvent) => {
    if(readonly) return;
    if ((e.target as HTMLElement).closest('.canvas-node, .canvas-toolbar, .canvas-menu, .canvas-notepicker')) return;
    const c = toCanvas(e.clientX, e.clientY);
    addTextNode(c.x, c.y);
  };

  // Accept note/image drops from the file tree (it sets text/wo-path to the path).
  const onDrop = (e: React.DragEvent) => {
    if(readonly) {e.preventDefault();return;}
    const path =
      e.dataTransfer.getData('text/wo-path') ||
      e.dataTransfer.getData('text/plain') ||
      e.dataTransfer.getData('text/uri-list');
    if (!path) return;
    e.preventDefault();
    const c = toCanvas(e.clientX, e.clientY);
    const node = newFile(path,c.x,c.y);
    commit({ ...dataRef.current, nodes: [...dataRef.current.nodes, node] });
    setSel({ nodes: new Set([node.id]), edges: new Set() });
  };

  // ---- Render --------------------------------------------------------------
  const worldStyle: React.CSSProperties = {
    transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})`,
    transformOrigin: '0 0',
  };
  const gridStyle: React.CSSProperties = {
    backgroundSize: `${settings.grid * view.scale}px ${settings.grid * view.scale}px`,
    backgroundPosition: `${view.tx}px ${view.ty}px`,
  };

  const classes=useMemo(()=>boardClasses(data),[data.metadata]);
  const nodeStyles=useMemo(()=>activeStyles(settings.customStyles,classes,'node'),[settings.customStyles,classes]);
  const edgeStyles=useMemo(()=>activeStyles(settings.customStyles,classes,'edge'),[settings.customStyles,classes]);
  const theme=useStore(state=>state.theme);
  const dark=['theme-dark','theme-ctp-mocha','theme-ctp-frappe','theme-ctp-macchiato'].includes(theme);
  const colorFor=(color?:string)=>paletteColor(color,settings.colors);
  const nodeAppearance=(node:CanvasNode)=>{
    const style=appearanceOf(node,nodeStyles,dark?'dark':'light');
    return {...style,color:style.color??colorFor(node.color)};
  };
  const nodeById=useMemo(()=>new Map([...visible.nodes,...scene.nodes].map(n=>[n.id,n])),[visible.nodes,scene.nodes]);
  const displayEdges=useMemo(()=>{
    const projected=(settings.portals?visible.nodes.filter(isPortal):[]).flatMap(portalEdges).map(edge=>{
      const endpoint=(id:string)=>nodeById.has(id)?id:portalOwner(id)??visible.hidden.get(id)??id;
      return {...edge,fromNode:endpoint(edge.fromNode),toNode:endpoint(edge.toNode)};
    });
    return [...visible.edges,...projected.filter(e=>nodeById.has(e.fromNode)&&nodeById.has(e.toNode))];
  },[visible,nodeById,settings.portals]);
  const savedEdges=useMemo(()=>new Map(data.edges.map(e=>[e.id,e])),[data]);
  type CachedRoute = {
    a:CanvasNode; b:CanvasNode; edge:CanvasEdge; boxes:CanvasNode[]; result:ReturnType<typeof route>;
  };
  const routeCache = useRef(new Map<string,CachedRoute>());
  const routes = useMemo(()=>{
    const next = new Map<string,ReturnType<typeof route>>();
    const cache = new Map<string,CachedRoute>();
    const preview = drag.current?.mode==='move' || drag.current?.mode==='resize';
    for (const edge of displayEdges) {
      const a=nodeById.get(edge.fromNode), b=nodeById.get(edge.toNode);
      if(!a || !b) continue;
      const previous=routeCache.current.get(edge.id);
      const reusable=previous && previous.a===a && previous.b===b && previous.edge===edge &&
        (edge.styleAttributes?.pathfindingMethod!=='a-star' || previous.boxes===visible.nodes);
      const result=reusable ? previous.result : route(edge,a,b,visible.nodes,preview);
      next.set(edge.id,result);
      if(!preview) cache.set(edge.id,{a,b,edge,boxes:visible.nodes,result});
    }
    if(!preview) routeCache.current=cache;
    return next;
  },[nodeById,displayEdges,visible.nodes]);
  const selectedNodes = visible.nodes.filter(n=>sel.nodes.has(n.id));
  const selectedEdges = displayEdges.filter(e=>sel.edges.has(e.id));
  const selectEdges = (direction:'incoming'|'outgoing'|'both') => {
    const edges = displayEdges.filter(e=>{
      const from=sel.nodes.has(portalOwner(e.fromNode)??e.fromNode);
      const to=sel.nodes.has(portalOwner(e.toNode)??e.toNode);
      const incoming=to && (e.toEnd??'arrow')==='arrow' || from && e.fromEnd==='arrow';
      const outgoing=from && (e.toEnd??'arrow')==='arrow' || to && e.fromEnd==='arrow';
      return direction==='both' ? from||to : direction==='incoming'?incoming:outgoing;
    });
    if(edges.length) setSel({nodes:new Set(),edges:new Set(edges.map(e=>e.id))});
  };
  const canStyle = sel.nodes.size ? !sel.edges.size && (settings.connections || settings.styles) : settings.connections;
  useEffect(()=>{setShowStyle(false);setShowColors(false);setShowDir(false);},[sel]);

  const createGroup = () => {
    if(blocked.current || !settings.groupTools) return;
    const d=dataRef.current;
    const bounds=nodesBBox(d.nodes.filter(n=>selRef.current.nodes.has(n.id)));
    const center=viewCenter();
    const box=bounds?{x:bounds.x-40,y:bounds.y-40,width:bounds.width+80,height:bounds.height+80}:
      {x:place(center.x-200),y:place(center.y-150),width:400,height:300};
    const group:CanvasNode={id:newId(),type:'group',...box,label:uiText('plugins.bases.label-group')};
    commit({...d,nodes:[group,...d.nodes]});
    setSel({nodes:new Set([group.id]),edges:new Set()});
    setRename(group.id);
  };

  const toggleGroup = (id:string) => {
    if(!settings.groupTools || blocked.current) return;
    setReveal(undefined);
    updateNodes(n=>n.id===id && n.type==='group'?{...n,collapsed:n.collapsed?undefined:true}:n);
    setSel({nodes:new Set([id]),edges:new Set()});
  };

  const changeMode = () => {
    cancelDrag();
    if(editingNodeRef.current) commitTextEdit();
    setEditingEdge(null);
    setRename(undefined);
    setProperties(false);
    setNotePicker(false);
    setEdgeDrop(null);
    setLinkPicker(null);
    setTextMenu(null);
    useStore.getState().closeContextMenu();
  };

  const openSearch = () => {
    if(search) {vpRef.current?.querySelector<HTMLInputElement>('.canvas-search input')?.focus();return;}
    changeMode();
    setSearch({view:viewRef.current,sel:selRef.current,reveal});
  };

  const closeSearch = () => {
    if(!search) return;
    setReveal(search.reveal);
    setSel(search.sel);
    setView(search.view);
    setSearch(null);
  };

  const showMatch = (match?:{id:string;edge:boolean;target:string}) => {
    if(!search) return;
    setReveal(match?.target);
    if(!match) {setReveal(search.reveal);setView(search.view);setSel(search.sel);return;}
    const target=data.nodes.find(n=>n.id===match.target);
    if(!target) return;
    setSel({nodes:new Set(match.edge?[]:[match.id]),edges:new Set(match.edge?[match.id]:[])});
    if(match.edge) {
      const edge=data.edges.find(e=>e.id===match.id);
      if(edge) {
        const other=data.nodes.find(n=>n.id===edge.toNode);
        if(other) {
          setReveal([target.id,other.id]);
          zoomBounds(nodesBBox([target,other]));
          return;
        }
      }
    }
    zoomBounds(target);
  };

  useEffect(()=>{
    if(navigation?.path!==activePath || !navigation?.fragment) return;
    if(search) setSearch(null);
    const target=dataRef.current.nodes.find(n=>n.id===navigation.fragment);
    if(!target) {notify(uiText('canvas.missingCard'));zoomFit();return;}
    fittedFor.current=activePath;
    setReveal(target.id);
    setSel({nodes:new Set([target.id]),edges:new Set()});
    zoomBounds(target);
  },[navigation,activePath]);

  const copyCard = (id:string) => {
    if(!activePath) return;
    const link=`[[${activePath}#${id}]]`;
    void navigator.clipboard?.writeText(link).then(()=>notify(uiText('canvas.copied'))).catch(()=>notify(link));
    if(!navigator.clipboard) notify(link);
  };

  const pullNotes=async(direction:'pullIncoming'|'pullOutgoing')=>{
    if(!activePath || blocked.current) return;
    const current=dataRef.current;
    const selection=selRef.current.nodes;
    const sources=selection.size?current.nodes.flatMap(n=>n.type==='file' && selection.has(n.id)?[n.file]:[]):[activePath];
    if(!sources.length) return notify(uiText('canvas.selectFile'));
    try {
      const {links}=await api.canvasLinks(sources);
      if(current!==dataRef.current || blocked.current || useStore.getState().activePath!==activePath) return;
      const existing=new Set(current.nodes.flatMap(n=>n.type==='file'?[n.file]:[]));
      const paths=linkedNotes(links,direction,activePath).filter(path=>!existing.has(path));
      if(!paths.length) return notify(uiText('canvas.noLinks'));
      const box=nodesBBox(current.nodes);
      const left=box?box.x+box.width+60:viewCenter().x;
      const top=box?.y??viewCenter().y;
      const added=paths.map((path,i)=>newFile(path,left+settings.fileWidth/2+(i%3)*(settings.fileWidth+40),
        top+settings.fileHeight/2+Math.floor(i/3)*(settings.fileHeight+40)));
      commit({...current,nodes:[...current.nodes,...added]});
      setSel({nodes:new Set(added.map(n=>n.id)),edges:new Set()});
      zoomBounds(nodesBBox(added));
    } catch {notify(uiText('canvas.linksFailed'));}
  };

  const syncEdges=async(manual:boolean)=>{
    if(blocked.current || !activePath) return;
    const current=dataRef.current;
    const paths=[...new Set(current.nodes.flatMap(n=>n.type==='file'?[n.file]:[]))];
    if(!paths.length) {if(manual)notify(uiText('canvas.selectFile'));return;}
    try {
      const {links}=await api.canvasLinks(paths);
      if(current!==dataRef.current || blocked.current || useStore.getState().activePath!==activePath || drag.current) return;
      const edges=autoEdges(current,links);
      if(edges.length!==current.edges.length || edges.some((e,i)=>e!==current.edges[i])) commit({...current,edges});
      else if(manual) notify(uiText('canvas.linksCurrent'));
    } catch {if(manual)notify(uiText('canvas.linksFailed'));}
  };
  const fileSignature=JSON.stringify(data.nodes.flatMap(n=>n.type==='file'?[[n.id,n.file]]:[]));
  useEffect(()=>{
    if(settings.autoLinks && !readonly) void syncEdges(false);
  },[settings.autoLinks,readonly,fileSignature,revision]);

  const stopPresentation=useCallback(()=>{
    if(!presentation)return;
    lastSlides.current=presentation.history;
    setView(presentation.view);
    setReveal(presentation.reveal);
    setSel(presentation.sel);
    setFocus(presentation.focus);
    setPresentation(null);
  },[presentation]);

  const toggleFullscreen=()=>{
    const vp=vpRef.current;
    if(!vp)return;
    if(document.fullscreenElement===vp)void document.exitFullscreen().catch(()=>{});
    else void vp.requestFullscreen?.().catch(()=>{});
  };

  const startPresentation=(resume:boolean)=>{
    if(!settings.presentations)return;
    const history=startSlide(data,resume?lastSlides.current:undefined);
    if(!history)return notify(uiText('canvas.missingStart'));
    const snapshot=search??{view:viewRef.current,sel:selRef.current,reveal};
    changeMode();
    setSearch(null);
    setPresentation({...snapshot,history,focus});
    setSel(EMPTY_SEL);
    setFocus(false);
    setHoverNode(null);
    if(settings.fullscreen)toggleFullscreen();
  };

  const moveSlide=(action:SlideAction)=>{
    setPresentation(current=>current?{...current,history:stepSlide(data,current.history,action)}:null);
  };

  useEffect(()=>{
    if(!presentation)return;
    const vp=vpRef.current;
    let entered=document.fullscreenElement===vp;
    const onChange=()=>{
      if(document.fullscreenElement===vp)entered=true;
      else if(entered)stopPresentation();
    };
    document.addEventListener('fullscreenchange',onChange);
    return ()=>document.removeEventListener('fullscreenchange',onChange);
  },[presentation,stopPresentation]);

  const presenting=!!presentation;
  useLayoutEffect(()=>{
    if(!presenting)return;
    const vp=vpRef.current;
    const world=vp?.querySelector<HTMLElement>('.canvas-world');
    if(world)world.inert=true;
    return ()=>{
      if(world)world.inert=false;
      if(vp && document.fullscreenElement===vp)void document.exitFullscreen().catch(()=>{});
    };
  },[presenting]);

  useLayoutEffect(()=>{
    if(!slide)return;
    const vp=vpRef.current!;
    const node=data.nodes.find(n=>n.id===slide);
    if(!node){stopPresentation();return;}
    const fit=()=>{
      const width=vp.clientWidth,height=vp.clientHeight;
      const scale=Math.max(.01,Math.min(3,(width-48)/node.width,(height-116)/node.height));
      setView({scale,tx:width/2-(node.x+node.width/2)*scale,ty:(height-60)/2-(node.y+node.height/2)*scale});
    };
    fit();
    const observer=new ResizeObserver(fit);
    observer.observe(vp);
    return ()=>observer.disconnect();
  },[slide,data.nodes,stopPresentation]);

  const addSlide=(wrap:boolean)=>{
    const board=dataRef.current;
    const selection=wrap?nodesBBox(board.nodes.filter(n=>sel.nodes.has(n.id))):null;
    if(wrap&&!selection)return notify(uiText('canvas.selectOne'));
    const bounds=nodesBBox(board.nodes);
    const center=viewCenter();
    const ratio=16/9;
    const width=selection?Math.ceil(Math.max(selection.width+40,(selection.height+40)*ratio)):1200;
    const height=selection?Math.ceil(width/ratio):675;
    const node:CanvasNode={id:newId(),type:'group',label:uiText('canvas.slide'),width,height,ratio,
      x:selection?selection.x-20:Math.round(bounds?bounds.x+bounds.width+120:center.x-600),
      y:selection?selection.y-20:Math.round(bounds?bounds.y:center.y-337)};
    const metadata={...board.metadata,version:board.metadata?.version??'1.0-1.0',
      startNode:startSlide(board)?board.metadata?.startNode:node.id};
    commit({...board,metadata,nodes:[node,...board.nodes]});
    setSel({nodes:new Set([node.id]),edges:new Set()});
    zoomBounds(node);
  };

  const togglePortal=async(node:FileNode)=>{
    if(!settings.portals || readonly)return;
    const opening=!isPortal(node);
    let next={...node,portal:opening};
    if(opening && activePath!==node.file) {
      try {
        const target=readCanvas((await api.read(node.file,scope||undefined)).content);
        const box=nodesBBox(target.nodes);
        if(box){
          const frame=portalFrame(box);
          next={...next,width:frame.width,height:frame.height};
        }
      } catch { /* The portal displays the missing file state and can still be closed. */ }
    }
    if(blocked.current||useStore.getState().activePath!==activePath||!dataRef.current.nodes.includes(node))return;
    updateNodes(n=>n===node?next:n);
  };

  const extract=async(path:string)=>{
    const source=activePath!;
    const {parent,child,portal}=extractSelection(dataRef.current,selRef.current.nodes,source,path,newId());
    const result=await extractActiveCanvas(source,path,child,parent,()=>{
      commit(parent,'saved');
      setSel({nodes:new Set([portal.id]),edges:new Set()});
      zoomBounds(portal);
    });
    if(result==='saved')notify(uiText('canvas.extract.saved')+' '+path);
    return result;
  };

  const annotatePage=(node:FileNode)=>{
    if(readonly || !pinned(node))return;
    const note=newText(node.x+node.width/2,node.y+node.height/2);
    note.width=Math.min(note.width,node.width*.7);
    note.height=Math.min(note.height,node.height*.7);
    note.x=Math.round(node.x+(node.width-note.width)/2);
    note.y=Math.round(node.y+(node.height-note.height)/2);
    note.color='3';
    commit({...dataRef.current,nodes:[...dataRef.current.nodes,note]});
    setSel({nodes:new Set([note.id]),edges:new Set()});
    setEditingNode(note.id);
  };

  const pdfAction=async(node:FileNode,action:'pin'|'unpin'|'layout',page=pdfPosition.current.get(node.id)??pdfPage(node))=>{
    if(!settings.pdfPages || readonly)return;
    if(action==='unpin'){
      const params=new URLSearchParams(node.subpath?.replace(/^#/,''));
      params.delete('pinned');
      updateNodes(n=>n===node?{...node,subpath:'#'+params.toString(),ratio:undefined}:n);
      return;
    }
    const board=dataRef.current;
    setPdfBusy(true);
    try {
      const sizes=await pageSizes(node.file,scope,action==='pin'?page:undefined);
      if(useStore.getState().activePath!==activePath||board!==dataRef.current||useStore.getState().locked)return;
      if(action==='pin'){
        const pageSize=sizes[0];
        const scale=Math.min(node.width/pageSize.width,node.height/pageSize.height);
        const width=pageSize.width*scale,height=pageSize.height*scale;
        const params=new URLSearchParams(node.subpath?.replace(/^#/,''));
        params.set('page',String(page));
        params.set('pinned','true');
        const next={...node,width,height,ratio:width/height,subpath:'#'+params.toString()};
        commit({...board,nodes:board.nodes.map(n=>n===node?next:n)},'pdf');
        zoomBounds(next);
      } else {
        const bounds=nodesBBox(board.nodes)!;
        const zIndex=Math.min(0,...board.nodes.map(n=>n.zIndex??0))-1;
        const pages=layoutPages(node.file,sizes,{x:node.x+node.width/2,y:bounds.y+bounds.height+60},zIndex,newId);
        commit({...board,nodes:[...pages,...board.nodes]},'pdf');
        setSel({nodes:new Set(pages.map(n=>n.id)),edges:new Set()});
        zoomBounds(nodesBBox(pages));
      }
    } catch {notify(uiText('canvas.pdfFailed'));}
    finally {setPdfBusy(false);}
  };

  const command = (action:CanvasCommand) => {
    if(exporting||extracting||pdfBusy)return;
    if(presentation){
      if(action==='endPresentation')stopPresentation();
      if(action==='nextSlide'||action==='previousSlide')moveSlide(action==='nextSlide'?'next':'previous');
      return;
    }
    if(action==='startPresentation'||action==='continuePresentation')return startPresentation(action==='continuePresentation');
    if(action==='exportImage'||action==='exportSelection'){
      if(!settings.imageExport)return;
      if(!data.nodes.length)return notify(uiText('canvas.emptyImage'));
      if(action==='exportSelection'&&!sel.nodes.size&&!sel.edges.size)return notify(uiText('canvas.selectOne'));
      changeMode();
      setExporting(action==='exportSelection'?'selection':'all');
      return;
    }
    if(action==='properties') {if(search)closeSearch();changeMode();setProperties(!properties);return;}
    if(action==='copyCard') return selectedNodes.length===1?copyCard(selectedNodes[0].id):notify(uiText('canvas.selectOne'));
    if(action==='find') return openSearch();
    if(action==='readonly') {changeMode();setReading(!reading);return;}
    if(action==='focus') {
      if(!settings.focusTools) return;
      if(!focused && selectedNodes.length!==1) return notify(uiText('canvas.selectOne'));
      setFocus(!focused);
      return;
    }
    if(action==='fit') return zoomFit();
    if(action==='zoomSelection') return zoomToSelection();
    if(action==='allEdges') return setSel({nodes:new Set(),edges:new Set(displayEdges.map(e=>e.id))});
    if(action==='incoming'||action==='outgoing'||action==='both') return selectEdges(action);
    if(action.startsWith('navigate-')) {
      const source=selectedNodes[0];
      if(!source) return notify(uiText('canvas.selectOne'));
      const next=neighbor(visible.nodes,source,action.slice(9) as 'up'|'down'|'left'|'right');
      if(next) {setSel({nodes:new Set([next.id]),edges:new Set()});zoomBounds(next);}
      return;
    }
    if(readonly) return notify(uiText('canvas.readBlocked'));
    if(action==='extract'){
      if(!settings.portals||!activePath)return;
      if(!selRef.current.nodes.size)return notify(uiText('canvas.selectOne'));
      changeMode();
      setExtracting(true);
      return;
    }
    if(action==='portal'||action==='pinPage'||action==='unpinPage'||action==='layoutPages'||action==='annotate'){
      const node=dataRef.current.nodes.find(n=>selRef.current.nodes.has(n.id));
      if(!node||selRef.current.nodes.size!==1)return notify(uiText('canvas.selectOne'));
      if(action==='portal'){
        if(node.type==='file' && /\.canvas$/i.test(node.file))togglePortal(node);
        else notify(uiText('canvas.chooseBoard'));
        return;
      }
      if(!isPdf(node))return notify(uiText('canvas.choosePdf'));
      if(action==='annotate')return annotatePage(node);
      void pdfAction(node,action==='layoutPages'?'layout':action==='pinPage'?'pin':'unpin');
      return;
    }
    if(action==='addSlide'||action==='wrapSlide'||action==='setStart'){
      if(!settings.presentations)return;
      changeMode();
      if(action!=='setStart')return addSlide(action==='wrapSlide');
      if(selectedNodes.length!==1)return notify(uiText('canvas.selectOne'));
      const board=dataRef.current;
      commit({...board,metadata:{...board.metadata,version:board.metadata?.version??'1.0-1.0',startNode:selectedNodes[0].id}});
      lastSlides.current=undefined;
      return;
    }
    if(action==='syncEdges') return void syncEdges(true);
    if(action==='pullIncoming'||action==='pullOutgoing') return void pullNotes(action);
    if(action==='group') return createGroup();
    if(action==='collapse') {
      const group=selectedNodes.find(n=>n.type==='group');
      return group?toggleGroup(group.id):notify(uiText('canvas.selectGroup'));
    }
    if(action==='palette'){
      if(!sel.nodes.size&&!sel.edges.size)return notify(uiText('canvas.select'));
      setShowStyle(false);setShowDir(false);setShowColors(true);
      return;
    }
    if(action==='style') {
      if(!canStyle || !sel.nodes.size && !sel.edges.size) return notify(uiText('canvas.select'));
      setShowColors(false);setShowDir(false);setShowStyle(true);
      return;
    }
    if(action==='swap'||action==='flipX'||action==='flipY') {
      const next=transformSelection(data,sel.nodes,action);
      if(next) commit(next);
      else notify(uiText(action==='swap'?'canvas.selectTwo':'canvas.select'));
      return;
    }
    const source=selectedNodes[0];
    if(!source || selectedNodes.length!==1 || source.type==='group') return notify(uiText('canvas.selectOne'));
    const direction=action.split('-')[1] as 'up'|'down'|'left'|'right';
    if(action.startsWith('expand-')) {
      updateNodes(n=>n.id===source.id?resizeInDirection(n,direction,20):n);
    } else if(action.startsWith('clone-')) {
      const clone:TextNode={id:newId(),type:'text',text:'',width:source.width,height:source.height,
        x:source.x+(source.width+20)*(direction==='right'?1:direction==='left'?-1:0),
        y:source.y+(source.height+20)*(direction==='down'?1:direction==='up'?-1:0),
        color:source.color,styleAttributes:source.styleAttributes};
      commit({...data,nodes:[...data.nodes,clone]});
      setSel({nodes:new Set([clone.id]),edges:new Set()});
      zoomBounds(clone);
    }
  };

  useEffect(()=>{
    const listener=(e:Event)=>command((e as CustomEvent<CanvasCommand>).detail);
    window.addEventListener('canvas-command',listener);
    return ()=>window.removeEventListener('canvas-command',listener);
  });
  const selBBoxScreen = (() => {
    const bb = selectionBBox();
    if (!bb) return null;
    return { left: bb.x * view.scale + view.tx, top: bb.y * view.scale + view.ty, width: bb.width * view.scale };
  })();
  const onlyEdges = sel.edges.size > 0 && sel.nodes.size === 0;
  const selEdgeHasLabel = onlyEdges && selectedEdges.some(e=>e.label);
  // Native Edit action applies to a single selected text card.
  const singleTextNode = sel.nodes.size === 1 && sel.edges.size === 0
    ? data.nodes.find((n) => sel.nodes.has(n.id) && n.type === 'text')
    : undefined;
  // Current color of the selection (first selected node/edge) → highlight its swatch.
  const selColor: string | undefined = (() => {
    const n = data.nodes.find((x) => sel.nodes.has(x.id));
    if (n) return n.color;
    const e = selectedEdges[0];
    return e?.color;
  })();
  const isCustomColor = !!selColor && selColor.startsWith('#');
  const curDir: 'non' | 'uni' | 'bi' = (() => {
    const e = selectedEdges[0];
    if (!e) return 'uni';
    const f = e.fromEnd ?? 'none', t = e.toEnd ?? 'arrow';
    if (f === 'arrow' && t === 'arrow') return 'bi';
    if (f === 'none' && t === 'none') return 'non';
    return 'uni';
  })();

  return (
    <div
      className={`canvas-view ${classes.join(' ')} ${presentation?'canvas-presenting':''} ${focused?'canvas-focus':''} ${readonly?'canvas-readonly':''}`}
      ref={vpRef}
      style={gridStyle}
      onPointerDown={onViewportPointerDown}
      onPointerMove={onViewportPointerMove}
      onPointerUp={onViewportPointerUp}
      onPointerCancel={cancelDrag}
      onWheel={onWheel}
      onDoubleClick={onBackgroundDoubleClick}
      onDrop={onDrop}
      onDragOver={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="canvas-world" style={worldStyle}>
        {/* Group nodes (behind everything) */}
        {visible.nodes.filter((n) => n.type === 'group').map((n) => {
          const appearance=nodeAppearance(n);
          const col=appearance.color;
          return (
            <div
              key={n.id}
              {...appearance.attributes}
              data-start={settings.presentations && !presentation && data.metadata?.startNode===n.id || undefined}
              className={`canvas-node canvas-group ${n.type==='group' && n.collapsed?'canvas-collapsed':''} ${sel.nodes.has(n.id) ? 'selected' : ''}`}
              style={{ left: n.x, top: n.y, width: n.width, height: n.height, '--c': col ?? 'var(--text-faint)',borderWidth:appearance.width } as React.CSSProperties}
              onPointerDown={(e) => beginNodeDrag(e, n.id)}
              onPointerEnter={() => setHoverNode(n.id)}
              onPointerLeave={() => setHoverNode((h) => (h === n.id ? null : h))}
              onContextMenu={(e) => openNodeMenu(e, n)}
            >
              <div className="canvas-group-label">
                {!readonly && settings.groupTools && <button title={uiText(n.type==='group' && n.collapsed?'canvas.expandGroup':'canvas.collapseGroup')}
                  onPointerDown={e=>e.stopPropagation()} onClick={()=>toggleGroup(n.id)}>{n.type==='group' && n.collapsed?'＋':'−'}</button>}
                {rename===n.id && !readonly && n.type==='group' ? <input autoFocus defaultValue={n.label??''}
                  aria-label={uiText('canvas.renameGroup')} onPointerDown={e=>e.stopPropagation()}
                  onBlur={e=>{
                    const label=e.target.value.trim();
                    updateNodes(item=>item.id===n.id && item.type==='group'?{...item,label}:item);
                    setRename(undefined);
                  }}
                  onKeyDown={e=>{
                    if(e.key==='Enter') e.currentTarget.blur();
                    if(e.key==='Escape') {e.stopPropagation();setRename(undefined);}
                  }}/> : <span onDoubleClick={e=>{e.stopPropagation();if(!readonly && settings.groupTools)setRename(n.id);}}>
                    {n.type==='group' && n.label || uiText('plugins.bases.label-group')}
                  </span>}
              </div>
              {renderHandlesAndPorts(n, sel.nodes.has(n.id), hoverNode === n.id || sel.nodes.has(n.id))}
            </div>
          );
        })}

        {/* Edges */}
        <svg className="canvas-edges" style={{ overflow: 'visible', position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
          <defs>
            {/* auto-start-reverse → the `from` arrowhead points outward (back toward
                its node) and sits ON the line instead of hidden under the node. */}
            <marker id="cv-arrow" markerWidth="14" markerHeight="14" refX="10.4" refY="6.5" orient="auto-start-reverse" markerUnits="userSpaceOnUse" overflow="visible">
              <path d="M0,0 L10.4,6.5 L0,13 Z" fill="context-stroke" stroke="context-stroke" strokeLinejoin="round"/>
            </marker>
            {arrows.filter(arrow=>arrow!=='triangle').map(arrow=>{
              const {path,fill}=marker(arrow);
              return <marker key={arrow} id={`cv-${arrow}`} markerWidth="14" markerHeight="14" refX="11" refY="6" orient="auto-start-reverse" markerUnits="userSpaceOnUse" overflow="visible">
                <path d={path} fill={fill} stroke="context-stroke" strokeLinejoin="round"/>
              </marker>;
            })}
          </defs>
          {displayEdges.map((edge) => {
            const a = nodeById.get(edge.fromNode);
            const b = nodeById.get(edge.toNode);
            if (!a || !b) return null;
            const {from,to,d,mid} = routes.get(edge.id)!;
            const {arrow,dash} = lineStyle(edge);
            const markerId = arrow==='triangle'?'cv-arrow':`cv-${arrow}`;
            const highlighted = settings.connections && (sel.nodes.has(portalOwner(a.id)??a.id) || sel.nodes.has(portalOwner(b.id)??b.id));
            const appearance=appearanceOf(edge,edgeStyles,dark?'dark':'light');
            const col=appearance.color??colorFor(edge.color)??'var(--canvas-edge, #888)';
            const selected = sel.edges.has(edge.id);
            return (
              <g key={edge.id} className={highlighted||selected?'canvas-connected':''} style={{ color: col }}>
                <path
                  className="canvas-edge-hit"
                  d={d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={16 / view.scale}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    const edges = e.shiftKey ? new Set(sel.edges) : new Set<string>();
                    if (e.shiftKey && edges.has(edge.id)) edges.delete(edge.id);
                    else edges.add(edge.id);
                    setSel({ nodes: e.shiftKey?sel.nodes:new Set(), edges });
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if(!readonly) setEditingEdge(edge.id);
                  }}
                />
                <path
                  {...appearance.attributes}
                  className={`canvas-edge ${selected ? 'selected' : ''}`}
                  d={d}
                  fill="none"
                  stroke={col}
                  strokeDasharray={dash}
                  strokeWidth={((appearance.width??2)+(selected||highlighted?1:0))/view.scale}
                  markerEnd={(edge.toEnd ?? 'arrow') === 'arrow' ? `url(#${markerId})` : undefined}
                  markerStart={edge.fromEnd === 'arrow' ? `url(#${markerId})` : undefined}
                />
                {selected && !readonly && (
                  <>
                    {savedEdges.get(edge.id)?.fromNode===edge.fromNode && <circle
                      className="canvas-edge-endpoint"
                      cx={from.x} cy={from.y} r={6 / view.scale}
                      onPointerDown={(e) => beginReconnect(e, edge.id, 'from')}
                    />}
                    {savedEdges.get(edge.id)?.toNode===edge.toNode && <circle
                      className="canvas-edge-endpoint"
                      cx={to.x} cy={to.y} r={6 / view.scale}
                      onPointerDown={(e) => beginReconnect(e, edge.id, 'to')}
                    />}
                  </>
                )}
                {edge.label && editingEdge !== edge.id && (
                  <foreignObject x={mid.x - 100} y={mid.y - 16} width={200} height={32} style={{ overflow: 'visible' }}>
                    <div className="canvas-edge-label-wrap">
                      <div
                        className="canvas-edge-label"
                        onPointerDown={(e) => { e.stopPropagation(); setSel({ nodes: new Set(), edges: new Set([edge.id]) }); }}
                        onDoubleClick={(e) => { e.stopPropagation(); if(!readonly) setEditingEdge(edge.id); }}
                      >
                        {edge.label}
                      </div>
                    </div>
                  </foreignObject>
                )}
                {editingEdge === edge.id && (
                  <foreignObject x={mid.x - 100} y={mid.y - 16} width={200} height={32} style={{ overflow: 'visible' }}>
                    <div className="canvas-edge-label-wrap">
                    <input
                      className="canvas-edge-input"
                      autoFocus
                      defaultValue={edge.label ?? ''}
                      onPointerDown={(e) => e.stopPropagation()}
                      onBlur={(e) => {
                        const label = e.target.value.trim();
                        commit(changeEdges(dataRef.current,x=>x.id===edge.id?{...x,label:label||undefined}:x));
                        setEditingEdge(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                        if (e.key === 'Escape') setEditingEdge(null);
                      }}
                    />
                    </div>
                  </foreignObject>
                )}
              </g>
            );
          })}
          {/* connect / reconnect preview */}
          {connectTo && drag.current?.mode === 'connect' && (() => {
            const a = nodeById.get((drag.current as any).fromNode);
            if (!a) return null;
            const from = sideAnchor(a, (drag.current as any).fromSide);
            // Snap the preview end to the target node's nearest anchor.
            const to = connectTo.node && connectTo.side
              ? sideAnchor(nodeById.get(connectTo.node)!, connectTo.side)
              : connectTo;
            return <path d={`M ${from.x} ${from.y} L ${to.x} ${to.y}`} fill="none" stroke="var(--interactive-accent, #7b6cff)" strokeWidth={2 / view.scale} strokeDasharray={`${6 / view.scale}`} />;
          })()}
          {connectTo && drag.current?.mode === 'reconnect' && (() => {
            const dr = drag.current as any;
            const fixedId = fixedEndNode(dr.edgeId, dr.end);
            const a = fixedId ? nodeById.get(fixedId) : null;
            if (!a) return null;
            const from = centerOf(a);
            const to = connectTo.node && connectTo.side
              ? sideAnchor(nodeById.get(connectTo.node)!, connectTo.side)
              : connectTo;
            return <path d={`M ${from.x} ${from.y} L ${to.x} ${to.y}`} fill="none" stroke="var(--interactive-accent, #7b6cff)" strokeWidth={2 / view.scale} strokeDasharray={`${6 / view.scale}`} />;
          })()}
        </svg>

        {/* Text / file / link nodes */}
        {visible.nodes.filter(n=>n.type!=='group').sort((a,b)=>(a.zIndex??Infinity)-(b.zIndex??Infinity)).map((n) => {
          const form=outline(n);
          const shaped=form.shape!=='rectangle'||form.border!=='solid';
          const appearance=nodeAppearance(n);
          const col=appearance.color;
          const selected = sel.nodes.has(n.id);
          // While dragging a connection, reveal anchors on EVERY node (like Obsidian's
          // is-connecting mode) so you can aim at a specific anchor on the target.
          const showPorts = hoverNode === n.id || selected || connecting;
          const activeSide = connecting && connectTo?.node === n.id ? connectTo.side : undefined;
          return (
            <div
              key={n.id}
              {...appearance.attributes}
              data-start={settings.presentations && !presentation && data.metadata?.startNode===n.id || undefined}
              className={`canvas-node canvas-${n.type} ${settings.portals && isPortal(n)?'canvas-portal':''} ${isPdf(n) && pinned(n)?'canvas-pdf-pinned':''} ${selected ? 'selected' : ''} ${shaped?`canvas-shaped canvas-shape-${form.shape} canvas-border-${form.border}`:''}`}
              style={{ left: n.x, top: n.y, width: n.width, height: n.height, '--canvas-node-height': `${n.height}px`, '--canvas-style-width':appearance.width?appearance.width+'px':undefined,borderWidth:appearance.width, ...(col ? ({ '--c': col, borderColor: col } as React.CSSProperties) : {}) } as React.CSSProperties}
              onPointerDown={(e) => beginNodeDrag(e, n.id)}
              onPointerEnter={() => setHoverNode(n.id)}
              onPointerLeave={() => setHoverNode((h) => (h === n.id ? null : h))}
              onContextMenu={(e) => openNodeMenu(e, n)}
              onClickCapture={(e) => {
                // External links inside a card open in a new browser tab.
                const a = (e.target as HTMLElement).closest('a[href]');
                const href = a?.getAttribute('href');
                if (href && /^https?:\/\//i.test(href)) {
                  e.preventDefault();
                  e.stopPropagation();
                  window.open(href, '_blank', 'noopener');
                }
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                activateNode(n.id);
              }}
            >
              {shaped && <svg className="canvas-outline" aria-hidden="true" width="100%" height="100%">
                <path d={form.path} strokeDasharray={form.dash}/>
                {form.detail && <path d={form.detail} fill="none"/>}
              </svg>}
              {compact && !selected && <div className="canvas-summary">
                {n.type==='text'?n.text.slice(0,100):n.type==='file'?n.file.split('/').pop():n.type==='link'?n.url:''}
              </div>}
              {(!compact || selected) && n.type === 'text' && (
                editingNode === n.id ? (
                  <textarea
                    className="canvas-text-edit"
                    autoFocus
                    ref={(el) => { editTaRef.current = el; }}
                    defaultValue={(n as TextNode).text}
                    onPointerDown={(e) => e.stopPropagation()}
                    onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setTextMenu({ x: e.clientX, y: e.clientY }); }}
                    onBlur={(e) => {
                      // Keep editing while the link dropdown is open (it takes focus).
                      if (linkPicker) return;
                      // The format menu preventDefaults blur, so a real blur = done editing.
                      // (On Android the doc-level pointerdown listener also commits — both
                      // paths route through commitTextEdit, which is idempotent.)
                      commitTextEdit(e.target.value);
                    }}
                    onKeyDown={onTextKeyDown}
                    style={{ textAlign: alignment(n) }}
                  />
                ) : (
                  <div className="canvas-text-body" style={{ textAlign: alignment(n) }}>
                    {(n as TextNode).text.trim() ? <Preview source={(n as TextNode).text} fontSize={16} /> : <span className="canvas-placeholder">{uiText("webobsidian.empty-card-double-click-to-edit-e21e85")}</span>}
                  </div>
                )
              )}
              {(!compact || selected) && n.type==='file' && (
                settings.portals && isPortal(n)?<CanvasPortal node={n} scene={scene} open={openBoard} connect={readonly?undefined:beginConnect}/>:
                settings.pdfPages && isPdf(n)?<CanvasPdfPage node={n} scope={scope}
                  onPage={page=>pdfPosition.current.set(n.id,page)}
                  onPin={readonly?undefined:page=>void pdfAction(n,'pin',page)}
                  open={page=>void openFile(n.file,{pdfFragment:'page='+page})}/>:
                <FileNodeBody file={n.file}/>
              )}
              {(!compact || selected) && n.type === 'link' && (
                <a className="canvas-link-body" href={(n as any).url} target="_blank" rel="noopener" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.preventDefault()}>
                  <Icon name="globe" size={22} />
                  <span className="url">{(n as any).url}</span>
                </a>
              )}
              {renderHandlesAndPorts(n, selected, showPorts, activeSide)}
            </div>
          );
        })}

        {/* Marquee */}
        {marquee && (
          <div className="canvas-marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />
        )}

        {/* Alignment guides (Obsidian's canvas-snaps) — drawn while dragging nodes */}
        {snap && (snap.x || snap.y) && (
          <svg className="canvas-snaps" style={{ overflow: 'visible', position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
            {snap.x && <SnapLine g={snap.x} axis="x" scale={view.scale} />}
            {snap.y && <SnapLine g={snap.y} axis="y" scale={view.scale} />}
          </svg>
        )}
      </div>

      {/* Selection menu — parity with Obsidian Canvas (Remove / Set color /
          Zoom to selection / (edges:) Arrow direction / Edit label). */}
      {!readonly && (sel.nodes.size > 0 || sel.edges.size > 0) && selBBoxScreen && (
        <div
          className="canvas-menu"
          style={{ left: Math.max(150,Math.min((vpRef.current?.clientWidth??800)-150,selBBoxScreen.left + selBBoxScreen.width / 2)), top: Math.max(44,selBBoxScreen.top - 12) }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="canvas-menu-row">
            <button className="canvas-menu-btn" title={uiText("webobsidian.remove-e96390")} onClick={deleteSelection}>
              <Icon name="trash" size={16} />
            </button>
            {settings.portals && selectedNodes.length===1 && selectedNodes[0].type==='file' && /\.canvas$/i.test(selectedNodes[0].file) &&
              <button className="canvas-menu-btn" title={uiText(isPortal(selectedNodes[0])?'canvas.closePortal':'canvas.openPortal')}
                onClick={()=>command('portal')}><Icon name="panel-left" size={16}/></button>}
            {settings.pdfPages && selectedNodes.length===1 && isPdf(selectedNodes[0]) && <>
              <button className="canvas-menu-btn" title={uiText('canvas.layoutPages')} onClick={()=>command('layoutPages')}><Icon name="list" size={16}/></button>
              {pinned(selectedNodes[0]) && <button className="canvas-menu-btn" title={uiText('canvas.annotate')} onClick={()=>command('annotate')}><Icon name="pencil" size={16}/></button>}
            </>}
            {canStyle && <button className={`canvas-menu-btn ${showStyle?'active':''}`} title={uiText('canvas.style')}
              onClick={()=>{setShowStyle(!showStyle);setShowColors(false);setShowDir(false);}}>
              <Icon name="settings" size={16}/>
            </button>}
            <button className={`canvas-menu-btn ${showColors ? 'active' : ''}`} title={uiText("plugins.canvas.action-set-color")} onClick={() => {setShowStyle(false);setShowColors(v=>!v);}}>
              <Icon name="palette" size={16} />
            </button>
            <button className="canvas-menu-btn" title={uiText("plugins.canvas.action-zoom-to-selection")} onClick={zoomToSelection}>
              <Icon name="zoom-to-selection" size={16} />
            </button>
            {singleTextNode && (
              <button className="canvas-menu-btn" title={uiText("interface.menu.edit")} onClick={() => activateNode(singleTextNode.id)}>
                <Icon name="square-pen" size={16} />
              </button>
            )}
            {onlyEdges && (
              <>
                <span className="canvas-dir-wrap">
                  <button className={`canvas-menu-btn ${showDir ? 'active' : ''}`} title={uiText("webobsidian.arrow-direction-d8e9ea")} onClick={() => {setShowStyle(false);setShowColors(false);setShowDir(v=>!v);}}>
                    <Icon name={curDir === 'non' ? 'minus' : curDir === 'bi' ? 'arrow-left-right' : 'arrow-right'} size={16} />
                  </button>
                  {showDir && (
                    <div className="canvas-dir-menu">
                      {([['non', 'minus', 'Nondirectional'], ['uni', 'arrow-right', 'Unidirectional'], ['bi', 'arrow-left-right', 'Bidirectional']] as const).map(([k, ic, lbl]) => (
                        <button key={k} className="canvas-dir-item" onClick={() => setEdgeDirection(k)}>
                          <Icon name={ic} size={15} />
                          <span className="lbl">{lbl}</span>
                          {curDir === k && <Icon name="check" size={14} />}
                        </button>
                      ))}
                    </div>
                  )}
                </span>
                {selEdgeHasLabel && (
                  <button className="canvas-menu-btn" title={uiText("plugins.canvas.action-remove-label")} onClick={removeEdgeLabel}>
                    <Icon name="x" size={16} />
                  </button>
                )}
                <button
                  className="canvas-menu-btn"
                  title={uiText("plugins.canvas.action-edit-label")}
                  onClick={() => { const id = Array.from(sel.edges)[0]; if (id) setEditingEdge(id); }}
                >
                  <Icon name="pencil" size={16} />
                </button>
              </>
            )}
          </div>
          {showStyle && canStyle && <CanvasStyleMenu
            nodes={selectedNodes} edges={selectedEdges} selectEdges={selectEdges} classes={classes}
            changeNodes={fn=>updateNodes(n=>sel.nodes.has(n.id)?fn(n):n)}
            changeEdges={fn=>commit(changeEdges(data,e=>sel.edges.has(e.id)?fn(e):e))}
          />}
          {showColors && (
            <div className="canvas-menu-colors">
              <button
                className={`canvas-swatch canvas-swatch-default ${!selColor ? 'selected' : ''}`}
                title={uiText("webobsidian.default-color-60ea2b")}
                onClick={() => setColor(undefined)}
              />
              {Object.entries({...PRESET_COLORS,...Object.fromEntries(settings.colors.flatMap((c,i)=>c?[[i+7,c]]:[]))}).map(([k, hex]) => (
                <button
                  key={k}
                  className={`canvas-swatch ${selColor === k ? 'selected' : ''}`}
                  style={{ background: hex }}
                  title={uiText("webobsidian.color-value0-e68c76", {value0: k})+' · '+hex}
                  onClick={() => setColor(k)}
                />
              ))}
              <label className={`canvas-swatch canvas-swatch-custom ${isCustomColor ? 'selected' : ''}`} title={uiText("webobsidian.custom-color-856257")}>
                <input
                  type="color"
                  value={isCustomColor ? (selColor as string) : '#e93147'}
                  onPointerDown={(e) => e.stopPropagation()}
                  onChange={(e) => setColor(e.target.value)}
                />
              </label>
            </div>
          )}
        </div>
      )}

      {properties && <CanvasProperties readonly={readonly} properties={(data.metadata?.frontmatter??{}) as Record<string,unknown>}
        close={()=>setProperties(false)} save={frontmatter=>commit({...data,metadata:{...data.metadata,version:data.metadata?.version??'1.0-1.0',frontmatter}})}/>}
      {search && <CanvasSearch data={data} show={showMatch} close={closeSearch}/>}
      {presentation && <CanvasPresentation data={data} history={presentation.history} step={moveSlide}
        stop={stopPresentation} fullscreen={toggleFullscreen} directional={settings.directionalSlides}/>}
      {pdfBusy && <div className="canvas-pdf-loading" role="status">{uiText('canvas.loadingPages')}</div>}
      {extracting && activePath && <CanvasExtractDialog source={activePath} submit={extract}
        close={()=>setExtracting(false)} open={path=>{setExtracting(false);openBoard(path);}}/>}
      {exporting && <CanvasExportDialog data={data} path={activePath??''} selection={sel}
        colors={settings.colors} customStyles={settings.customStyles} selectedOnly={exporting==='selection'} close={()=>setExporting(null)}/>}
      {!presentation && <div className="canvas-toolbar canvas-modes" onPointerDown={e=>e.stopPropagation()}>
        {settings.portals && parent && <button title={uiText('canvas.parentBoard')} onClick={()=>openBoard(parent.file,parent.node)}>
          <Icon name="arrow-left" size={16}/>
        </button>}
        {settings.presentations && <button title={uiText('canvas.presentations')} onClick={e=>{
          const rect=e.currentTarget.getBoundingClientRect();
          const items:ContextMenuItem[]=[
            {label:uiText('canvas.startPresentation'),onClick:()=>command('startPresentation')},
            ...(lastSlides.current?[{label:uiText('canvas.continuePresentation'),onClick:()=>command('continuePresentation')}]:[]),
            ...(!readonly?[{label:uiText('canvas.addSlide'),onClick:()=>command('addSlide')},
              ...(selectedNodes.length?[{label:uiText('canvas.wrapSlide'),onClick:()=>command('wrapSlide')}]:[]),
              ...(selectedNodes.length===1?[{label:uiText('canvas.setStart'),onClick:()=>command('setStart')}]:[])]:[]),
          ];
          openContextMenu({x:rect.left,y:rect.bottom,items});
        }}><Icon name="play" size={16}/></button>}
        {settings.imageExport && <button title={uiText('canvas.exportImage')} onClick={()=>command('exportImage')}>
          <Icon name="download" size={16}/>
        </button>}
        <button title={uiText('canvas.properties')} aria-pressed={properties} onClick={()=>command('properties')}><Icon name="list" size={16}/></button>
        <button title={uiText('canvas.find')} onClick={openSearch}><Icon name="search" size={16}/></button>
        {settings.focusTools && <button title={uiText('canvas.focus')} aria-pressed={focused} onClick={()=>command('focus')}>
          <Icon name="zoom-to-selection" size={16}/>
        </button>}
        <button title={uiText('canvas.readonly')} aria-pressed={reading} onClick={()=>command('readonly')}>
          <Icon name={reading?'lock':'lock-open'} size={16}/>
        </button>
        {reading && <>
          <button title={uiText('canvas.lockPan')} aria-pressed={lockPan} onClick={()=>setLockPan(!lockPan)}>
            <Icon name="grip" size={16}/>
          </button>
          <button title={uiText('canvas.lockZoom')} aria-pressed={lockZoom} onClick={()=>setLockZoom(!lockZoom)}>
            <Icon name="zoom-in" size={16}/>
          </button>
        </>}
      </div>}
      {/* Zoom / control toolbar (bottom-left) */}
      {!presentation && <div className="canvas-toolbar canvas-toolbar-zoom" onPointerDown={(e) => e.stopPropagation()}>
        <button disabled={reading && lockZoom} title={uiText("commands.zoom-out")} onClick={() => zoomBy(1 / 1.2)}><Icon name="indent-decrease" size={16} /></button>
        <button disabled={reading && lockZoom} title={uiText("webobsidian.reset-zoom-100-8e1bda")} className="canvas-zoom-pct" onClick={resetZoom}>{Math.round(view.scale * 100)}%</button>
        <button disabled={reading && lockZoom} title={uiText("commands.zoom-in")} onClick={() => zoomBy(1.2)}><Icon name="indent-increase" size={16} /></button>
        <span className="canvas-tb-sep" />
        <button title={uiText("plugins.canvas.action-zoom-to-fit")} onClick={zoomFit}><Icon name="graph" size={16} /></button>
        <span className="canvas-tb-sep" />
        <button title={uiText("webobsidian.undo-z-b35df2")} disabled={readonly || undoStack.current.length === 0} onClick={undo}><Icon name="undo" size={16} /></button>
        <button title={uiText("webobsidian.redo-z-b09f9e")} disabled={readonly || redoStack.current.length === 0} onClick={redo}><Icon name="redo" size={16} /></button>
        <span style={{ display: 'none' }}>{histV}</span>
      </div>}

      {/* Add toolbar (bottom-center) — card / note / image, like Obsidian */}
      {!readonly && <div className="canvas-toolbar canvas-toolbar-add" onPointerDown={(e) => e.stopPropagation()}>
        <button title={uiText("webobsidian.add-card-or-double-click-canvas-c4198b")} onClick={() => { const c = viewCenter(); addTextNode(c.x, c.y); }}>
          <Icon name="file-plus" size={18} />
        </button>
        <button title={uiText("webobsidian.add-card-from-note-9e31f2")} onClick={() => { setNoteFilter(''); setNotePicker((v) => !v); }}>
          <Icon name="file-text" size={18} />
        </button>
        <button title={uiText("webobsidian.add-image-537563")} onClick={() => fileInputRef.current?.click()}>
          <Icon name="image" size={18} />
        </button>
        {settings.groupTools && <button title={uiText('canvas.group')} onClick={createGroup}><Icon name="layout-dashboard" size={18}/></button>}
      </div>}

      {/* Note picker popup (Add card from note) */}
      {notePicker && (
        <div className="canvas-notepicker" onPointerDown={(e) => e.stopPropagation()}>
          <input
            className="canvas-notepicker-input"
            autoFocus
            placeholder={uiText("webobsidian.search-notes-300225")}
            value={noteFilter}
            onChange={(e) => setNoteFilter(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setNotePicker(false)}
          />
          <div className="canvas-notepicker-list">
            {filteredNotes.length === 0 && <div className="canvas-notepicker-empty">{uiText("webobsidian.no-files-ccc17f")}</div>}
            {filteredNotes.map((f) => (
              <button
                key={f.path}
                className="canvas-notepicker-item"
                onClick={() => {
                  const pc = pendingConnect.current;
                  if (pc) {
                    addConnectedFileNode(f.path, pc.cx, pc.cy, pc.edgeId, pc.end);
                    pendingConnect.current = null;
                  } else {
                    const c = viewCenter();
                    addFileNode(f.path, c.x, c.y);
                  }
                  setNotePicker(false);
                }}
              >
                <Icon name={IMG_RE.test(f.name) ? 'image' : 'file-text'} size={14} />
                <span className="name">{f.name}</span>
                <span className="dir">{f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : ''}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Drop-an-edge-on-empty menu (Add card / Add note from vault), like Obsidian */}
      {edgeDrop && (
        <div
          className="canvas-dropmenu"
          style={{ left: Math.min(edgeDrop.sx, window.innerWidth - 200), top: Math.min(edgeDrop.sy, window.innerHeight - 90) }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            className="canvas-dropmenu-item"
            onClick={() => { addConnectedTextNode(edgeDrop.cx, edgeDrop.cy, edgeDrop.edgeId, edgeDrop.end); setEdgeDrop(null); }}
          >
            <Icon name="file-plus" size={15} /> {uiText("plugins.canvas.action-add-card")} </button>
          <button
            className="canvas-dropmenu-item"
            onClick={() => {
              pendingConnect.current = { edgeId: edgeDrop.edgeId, end: edgeDrop.end, cx: edgeDrop.cx, cy: edgeDrop.cy };
              setNoteFilter('');
              setNotePicker(true);
              setEdgeDrop(null);
            }}
          >
            <Icon name="file-text" size={15} /> {uiText("plugins.canvas.action-add-note")} </button>
        </div>
      )}

      {/* Text-card formatting menu (right-click inside an editing card) — Obsidian parity */}
      {textMenu && (
        <TextFormatMenu items={textMenuItems()} x={textMenu.x} y={textMenu.y} onClose={() => setTextMenu(null)} />
      )}

      {/* "Add link" note-search dropdown */}
      {linkPicker && (
        <div
          className="canvas-notepicker canvas-linkpicker"
          style={{ left: Math.min(linkPicker.x, window.innerWidth - 380), top: linkPicker.y }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <input
            className="canvas-notepicker-input"
            autoFocus
            placeholder={uiText("webobsidian.link-to-note-ac6487")}
            value={linkFilter}
            onChange={(e) => setLinkFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { setLinkPicker(null); editTaRef.current?.focus(); }
              else if (e.key === 'Enter' && filteredLinks[0]) insertWikilink(filteredLinks[0].path, filteredLinks[0].name);
            }}
          />
          <div className="canvas-notepicker-list">
            {filteredLinks.length === 0 && <div className="canvas-notepicker-empty">{uiText("webobsidian.no-files-ccc17f")}</div>}
            {filteredLinks.map((f) => (
              <button
                key={f.path}
                className="canvas-notepicker-item"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertWikilink(f.path, f.name)}
              >
                <Icon name={IMG_RE.test(f.name) ? 'image' : 'file-text'} size={14} />
                <span className="name">{f.name.replace(/\.md$/i, '')}</span>
                <span className="dir">{f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : ''}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <input ref={fileInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={onImagePicked} />
    </div>
  );

  function renderHandlesAndPorts(n: CanvasNode, selected = false, showPorts = false, activeSide?: CanvasSide) {
    if(readonly) return null;
    const showGrip = isMobile || selected || hoverNode === n.id;
    return (
      <>
        {showGrip && (
          <div
            className="canvas-node-grip"
            title={uiText("webobsidian.drag-to-move-0d84b3")}
            onPointerDown={(e) => beginNodeDrag(e, n.id)}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <Icon name="grip" size={14} />
          </div>
        )}
        {showPorts &&
          SIDES.map((s) => {
            const cls = `canvas-port port-${s}${activeSide === s ? ' active' : ''}`;
            const point=sideAnchor(n,s);
            return <div key={s} className={cls} style={{left:point.x-n.x,top:point.y-n.y,right:'auto',bottom:'auto',transform:'translate(-50%, -50%)'}} onPointerDown={(e) => beginConnect(e, n.id, s)} />;
          })}
        {selected && !(n.type==='group' && n.collapsed) && (
          <>
            {/* edge resize strips (drag the border to resize; mid-edge port stays for connecting) */}
            {(['n', 's', 'e', 'w'] as const).map((h) => (
              <div key={h} className={`canvas-edge-resize resize-${h}`} onPointerDown={(e) => beginResize(e, n.id, h)} />
            ))}
            {/* corner handles (diagonal resize) */}
            {(['nw', 'ne', 'se', 'sw'] as const).map((h) => (
              <div key={h} className={`canvas-handle handle-${h}`} onPointerDown={(e) => beginResize(e, n.id, h)} />
            ))}
          </>
        )}
      </>
    );
  }
}

function centerOf(n: { x: number; y: number; width: number; height: number }) {
  return { x: n.x + n.width / 2, y: n.y + n.height / 2 };
}

/** One alignment guide line + endpoint dots (canvas coords; thickness kept
    constant on screen by dividing by scale). axis 'x' = vertical line. */
function SnapLine({ g, axis, scale }: { g: SnapGuide; axis: 'x' | 'y'; scale: number }) {
  const languageRevision = useLanguage().revision;

  const x1 = axis === 'x' ? g.coord : g.min;
  const y1 = axis === 'x' ? g.min : g.coord;
  const x2 = axis === 'x' ? g.coord : g.max;
  const y2 = axis === 'x' ? g.max : g.coord;
  const r = 2.5 / scale;
  return (
    <g className="canvas-snap-guide">
      <line x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth={1 / scale} />
      <circle cx={x1} cy={y1} r={r} />
      <circle cx={x2} cy={y2} r={r} />
    </g>
  );
}

/** Hierarchical text-card formatting menu (Obsidian parity). Buttons preventDefault
    on mousedown so the editing textarea keeps focus + selection. */
type FmtItem = { label?: string; act?: () => void; sub?: FmtItem[]; sep?: boolean };
function TextFormatMenu({ items, x, y, onClose }: { items: FmtItem[]; x: number; y: number; onClose: () => void }) {
  const languageRevision = useLanguage().revision;

  const [open, setOpen] = useState(-1);
  const ref = useRef<HTMLDivElement>(null);
  // Open at the cursor, then measure and nudge fully on-screen (shift up/left if it
  // would overflow the bottom/right edge). Runs before paint → no visible jump.
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const m = 8;
    const r = el.getBoundingClientRect();
    let left = x, top = y;
    if (left + r.width > window.innerWidth - m) left = window.innerWidth - r.width - m;
    if (top + r.height > window.innerHeight - m) top = window.innerHeight - r.height - m;
    setPos({ left: Math.max(m, left), top: Math.max(m, top) });
  }, [x, y]);
  return (
    <div
      ref={ref}
      className="canvas-textmenu"
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((it, i) =>
        it.sep ? (
          <div key={i} className="canvas-textmenu-sep" />
        ) : it.sub ? (
          <div
            key={i}
            className="canvas-textmenu-parent"
            onMouseEnter={() => setOpen(i)}
            onMouseLeave={() => setOpen((o) => (o === i ? -1 : o))}
          >
            <button className="canvas-textmenu-item has-sub">
              {it.label}
              <Icon name="chevron-right" size={13} />
            </button>
            {open === i && (
              <div className="canvas-textmenu canvas-textmenu-sub">
                {it.sub.map((s, j) =>
                  s.sep ? (
                    <div key={j} className="canvas-textmenu-sep" />
                  ) : (
                    <button key={j} className="canvas-textmenu-item" onClick={() => { s.act?.(); onClose(); }}>
                      {s.label}
                    </button>
                  ),
                )}
              </div>
            )}
          </div>
        ) : (
          <button key={i} className="canvas-textmenu-item" onClick={() => { it.act?.(); onClose(); }}>
            {it.label}
          </button>
        ),
      )}
    </div>
  );
}

/** Flatten the vault tree to a flat list of files (notes + images). */
function flattenFiles(node: TreeNode | null): { path: string; name: string }[] {
  if (!node) return [];
  const out: { path: string; name: string }[] = [];
  const walk = (n: TreeNode) => {
    if (n.type === 'file') out.push({ path: n.path, name: n.name });
    n.children?.forEach(walk);
  };
  node.children?.forEach(walk);
  return out;
}
