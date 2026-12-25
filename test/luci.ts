/**
 * Runs a module of the LuCI app (openwrt/luci-app-routelink/htdocs/...) under Jest: LuCI compiles a module
 * into a function whose parameters are its `'require x as name'` imports, so the source runs here the same
 * way with stubs for baseclass, E(), document and _(), plus the imports the test passes in `deps`.
 * Nodes are plain objects; event handlers stay in `attrs` (call `attrs.click()` to click).
 */
import fs from 'fs';
import path from 'path';

export interface LuciNode {
  tag: string;
  attrs: Record<string, any>;
  children: LuciNode[];
  textContent?: string;
  value?: string;
  setAttribute(k: string, v: unknown): void;
  getAttribute(k: string): unknown;
  appendChild(c: LuciNode): void;
  replaceChildren(...c: LuciNode[]): void;
  addEventListener(type: string, fn: (...a: unknown[]) => void): void;
}

const ROOT = path.join(__dirname, '..');
export const LUCI_RESOURCES = path.join(ROOT, 'openwrt/luci-app-routelink/htdocs/luci-static/resources');

const isNode = (v: unknown): v is LuciNode => typeof v === 'object' && v !== null && 'tag' in v;

export function luciNode(tag: string, attrs: Record<string, unknown> = {}, children: unknown = []): LuciNode {
  const n: LuciNode = {
    tag,
    attrs: {},
    children: [],
    setAttribute: (k, v) => {
      n.attrs[k] = v;
    },
    getAttribute: (k) => n.attrs[k],
    appendChild: (c) => {
      n.children.push(c);
    },
    replaceChildren: (...c) => {
      n.children = c.map(wrap);
    },
    addEventListener: (type, fn) => {
      n.attrs[type] = fn;
    },
  };
  for (const [k, v] of Object.entries(attrs)) if (v != null) n.attrs[k] = v;
  if (n.attrs.value != null) n.value = String(n.attrs.value);
  const list = Array.isArray(children) ? children : [children];
  for (const c of list) if (c != null && c !== '') n.children.push(wrap(c));
  return n;
}

function wrap(c: unknown): LuciNode {
  return isNode(c) ? c : ({ tag: '#text', textContent: String(c), attrs: {}, children: [] } as unknown as LuciNode);
}

/** LuCI's E(tag, attrs?, children?) and E([children]) for a fragment. */
export function E(tag: unknown, attrs?: unknown, children?: unknown): LuciNode {
  if (Array.isArray(tag)) return luciNode('#fragment', {}, tag);
  if (attrs != null && (Array.isArray(attrs) || typeof attrs !== 'object' || isNode(attrs)))
    return luciNode(String(tag), {}, attrs);
  return luciNode(String(tag), (attrs as Record<string, unknown>) ?? {}, children);
}

/** LuCI's String.prototype.format, for the %d / %s the RouteLink strings use. */
function installFormat() {
  const proto = String.prototype as unknown as { format?: (...a: unknown[]) => string };
  if (proto.format) return;
  proto.format = function format(this: string, ...args: unknown[]) {
    let i = 0;
    return this.replace(/%%|%(\d*\.?\d*)([dsf])/g, (m, _w, type: string) => {
      if (m === '%%') return '%';
      const v = args[i++];
      return type === 'd' ? String(Math.trunc(Number(v))) : String(v);
    });
  };
}

/** Loads htdocs/luci-static/resources/<rel> with the given imports. */
export function loadLuci(rel: string, deps: Record<string, unknown> = {}): any {
  installFormat();
  const source = fs.readFileSync(path.join(LUCI_RESOURCES, rel), 'utf8');
  const document = {
    createElementNS: (_ns: string, tag: string) => luciNode(tag),
    documentElement: { getAttribute: () => 'en' },
  };
  const base = {
    baseclass: { extend: (o: object) => o },
    view: { extend: (o: object) => o },
    E,
    document,
    _: (s: string) => s,
    ...deps,
  };
  return new Function(...Object.keys(base), source)(...Object.values(base));
}

/** Every node below (and including) n that matches. */
export function findAll(n: LuciNode, match: (n: LuciNode) => boolean): LuciNode[] {
  const out: LuciNode[] = [];
  const walk = (x: LuciNode) => {
    if (match(x)) out.push(x);
    (x.children ?? []).forEach(walk);
  };
  walk(n);
  return out;
}

/** The text of a node tree. */
export function textOf(n: LuciNode): string {
  if (n.tag === '#text') return n.textContent ?? '';
  return (n.textContent ?? '') + (n.children ?? []).map(textOf).join('');
}
