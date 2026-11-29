/**
 * A tiny DOM builder. Docvue has no UI framework: pages are small, and plain DOM keeps the
 * extension fast to open and light on memory.
 */
export type Child = Node | string | number | null | undefined | false | Child[];

type Listeners = { [K in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[K]) => void };

export interface Props {
  class?: string;
  style?: string;
  dataset?: Record<string, string>;
  attrs?: Record<string, string | number | boolean | undefined>;
  on?: Listeners;
  [property: string]: unknown;
}

function append(parent: Node, child: Child): void {
  if (child === null || child === undefined || child === false) return;
  if (Array.isArray(child)) {
    child.forEach((item) => append(parent, item));
    return;
  }
  parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Props | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined) continue;
      switch (key) {
        case 'class':
          element.className = String(value);
          break;
        case 'style':
          element.style.cssText = String(value);
          break;
        case 'dataset':
          Object.assign(element.dataset, value);
          break;
        case 'attrs':
          for (const [name, attr] of Object.entries(value as Record<string, unknown>)) {
            if (attr === false || attr === undefined) continue;
            element.setAttribute(name, attr === true ? '' : String(attr));
          }
          break;
        case 'on':
          for (const [event, listener] of Object.entries(value as Record<string, EventListener>)) {
            element.addEventListener(event, listener);
          }
          break;
        default:
          (element as unknown as Record<string, unknown>)[key] = value;
      }
    }
  }
  children.forEach((child) => append(element, child));
  return element;
}

export function replaceChildren(parent: Element, ...children: Child[]): void {
  parent.replaceChildren();
  children.forEach((child) => append(parent, child));
}

export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`#${id} missing`);
  return element as T;
}

/** Runs `work` on the next frame at most once, however often it is asked. */
export function frameThrottle(work: () => void): () => void {
  let pending = false;
  return () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      work();
    });
  };
}

export function debounce<A extends unknown[]>(work: (...args: A) => void, wait: number): (...args: A) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: A) => {
    clearTimeout(timer);
    timer = setTimeout(() => work(...args), wait);
  };
}

/** True when a key press is typed into a field, so page shortcuts must not react. */
export function isTyping(event: KeyboardEvent): boolean {
  const target = event.target as HTMLElement | null;
  if (!target) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}
