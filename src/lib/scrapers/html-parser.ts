import { parse, type DefaultTreeAdapterMap } from 'parse5';

export type HtmlDocument = DefaultTreeAdapterMap['document'];
export type HtmlElement = DefaultTreeAdapterMap['element'];
export type HtmlNode = DefaultTreeAdapterMap['node'];
export type HtmlParentNode = DefaultTreeAdapterMap['parentNode'];
export type HtmlTextNode = DefaultTreeAdapterMap['textNode'];

const NOISE_TAGS = new Set(['script', 'style', 'noscript']);

export function parseHtml(html: string): HtmlDocument {
  return parse(html);
}

export function isElement(node: HtmlNode | null | undefined): node is HtmlElement {
  return Boolean(node && 'tagName' in node && typeof node.tagName === 'string');
}

export function isTextNode(node: HtmlNode | null | undefined): node is HtmlTextNode {
  return Boolean(node && node.nodeName === '#text' && 'value' in node);
}

export function isParentNode(
  node: HtmlNode | null | undefined
): node is HtmlParentNode {
  return Boolean(node && 'childNodes' in node && Array.isArray(node.childNodes));
}

export function getTagName(el: HtmlElement): string {
  return el.tagName.toLowerCase();
}

export function getAttr(el: HtmlElement, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const attr of el.attrs) {
    if (attr.name.toLowerCase() === target) {
      return attr.value;
    }
  }
  return undefined;
}

export function hasAttr(el: HtmlElement, name: string): boolean {
  const target = name.toLowerCase();
  return el.attrs.some((attr) => attr.name.toLowerCase() === target);
}

export function hasClass(el: HtmlElement, className: string): boolean {
  const cls = getAttr(el, 'class');
  if (!cls) return false;
  return cls.split(/\s+/).includes(className);
}

export function getParent(node: HtmlNode): HtmlElement | null {
  const parent = 'parentNode' in node ? node.parentNode : null;
  return isElement(parent) ? parent : null;
}

export function getChildren(
  parent: HtmlParentNode,
  predicate?: (el: HtmlElement) => boolean
): HtmlElement[] {
  const out: HtmlElement[] = [];
  for (const child of parent.childNodes) {
    if (isElement(child) && (!predicate || predicate(child))) {
      out.push(child);
    }
  }
  return out;
}

/**
 * Iterative pre-order DFS traversal over element descendants.
 * Skips script/style/noscript subtrees by default when `skipNoise` is true.
 */
export function getDescendants(
  root: HtmlParentNode,
  predicate?: (el: HtmlElement) => boolean,
  options?: { skipNoise?: boolean }
): HtmlElement[] {
  const skipNoise = options?.skipNoise ?? false;
  const out: HtmlElement[] = [];
  const stack: HtmlNode[] = [];

  for (let i = root.childNodes.length - 1; i >= 0; i--) {
    stack.push(root.childNodes[i]);
  }

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!isElement(node)) continue;
    if (skipNoise && NOISE_TAGS.has(getTagName(node))) continue;

    if (!predicate || predicate(node)) {
      out.push(node);
    }
    for (let i = node.childNodes.length - 1; i >= 0; i--) {
      stack.push(node.childNodes[i]);
    }
  }

  return out;
}

export function findFirst(
  root: HtmlParentNode,
  predicate: (el: HtmlElement) => boolean,
  options?: { skipNoise?: boolean }
): HtmlElement | null {
  const skipNoise = options?.skipNoise ?? false;
  const stack: HtmlNode[] = [];

  for (let i = root.childNodes.length - 1; i >= 0; i--) {
    stack.push(root.childNodes[i]);
  }

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!isElement(node)) continue;
    if (skipNoise && NOISE_TAGS.has(getTagName(node))) continue;

    if (predicate(node)) {
      return node;
    }
    for (let i = node.childNodes.length - 1; i >= 0; i--) {
      stack.push(node.childNodes[i]);
    }
  }

  return null;
}

/**
 * Iterative text extraction with optional noise-tag stripping and <br> -> '\n'.
 */
export function getText(
  root: HtmlNode,
  options?: { stripNoise?: boolean; brToNewline?: boolean }
): string {
  const stripNoise = options?.stripNoise ?? false;
  const brToNewline = options?.brToNewline ?? false;
  const parts: string[] = [];
  const stack: HtmlNode[] = [root];

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (isTextNode(node)) {
      parts.push(node.value);
      continue;
    }
    if (isElement(node)) {
      const tag = getTagName(node);
      if (stripNoise && NOISE_TAGS.has(tag)) continue;
      if (brToNewline && tag === 'br') {
        parts.push('\n');
        continue;
      }
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        stack.push(node.childNodes[i]);
      }
    } else if (isParentNode(node)) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        stack.push(node.childNodes[i]);
      }
    }
  }

  return parts.join('');
}

export function getOwnText(el: HtmlElement): string {
  const parts: string[] = [];
  for (const child of el.childNodes) {
    if (isTextNode(child)) {
      parts.push(child.value);
    }
  }
  return parts.join('');
}

export function findAncestor(
  el: HtmlElement,
  predicate: (ancestor: HtmlElement) => boolean
): HtmlElement | null {
  let curr = getParent(el);
  while (curr) {
    if (predicate(curr)) return curr;
    curr = getParent(curr);
  }
  return null;
}

export function findClosest(
  el: HtmlElement,
  predicate: (node: HtmlElement) => boolean
): HtmlElement | null {
  let curr: HtmlElement | null = el;
  while (curr) {
    if (predicate(curr)) return curr;
    curr = getParent(curr);
  }
  return null;
}

export function findPrevSibling(
  el: HtmlElement,
  predicate: (sibling: HtmlElement) => boolean
): HtmlElement | null {
  const parent = 'parentNode' in el ? el.parentNode : null;
  if (!parent || !isParentNode(parent)) return null;
  const idx = parent.childNodes.indexOf(el);
  for (let i = idx - 1; i >= 0; i--) {
    const sib = parent.childNodes[i];
    if (isElement(sib) && predicate(sib)) {
      return sib;
    }
  }
  return null;
}
