// Small DOM helpers for the panel. Everything user-controlled is rendered with
// textContent or DOM nodes; innerHTML is used only for the static icon set.

export type Child = Node | string | number | null | undefined | false;

type Props = {
  class?: string;
  text?: string;
  html?: string;
  id?: string;
  title?: string;
  role?: string;
  type?: string;
  value?: string;
  placeholder?: string;
  alt?: string;
  disabled?: boolean;
  hidden?: boolean;
  readOnly?: boolean;
  draggable?: boolean;
  multiple?: boolean;
  maxLength?: number;
  rows?: number;
  spellcheck?: boolean;
  autocomplete?: string;
  tabIndex?: number;
  htmlFor?: string;
  'aria-label'?: string;
  'aria-modal'?: 'true' | 'false';
  'aria-hidden'?: 'true' | 'false';
  'aria-expanded'?: 'true' | 'false';
  'aria-checked'?: 'true' | 'false';
  'aria-invalid'?: 'true' | 'false';
  'aria-busy'?: 'true' | 'false';
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-haspopup'?: string;
  'aria-controls'?: string;
  'aria-live'?: string;
  'aria-current'?: string;
  'data-tooltip'?: string;
  onClick?: (event: MouseEvent) => void;
  onInput?: (event: Event) => void;
  onChange?: (event: Event) => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  onPaste?: (event: ClipboardEvent) => void;
  onSubmit?: (event: SubmitEvent) => void;
  onBlur?: (event: FocusEvent) => void;
  onFocus?: (event: FocusEvent) => void;
  onPointerDown?: (event: PointerEvent) => void;
  onDragStart?: (event: DragEvent) => void;
  onDragEnd?: (event: DragEvent) => void;
  onDragOver?: (event: DragEvent) => void;
  onDragLeave?: (event: DragEvent) => void;
  onDrop?: (event: DragEvent) => void;
  [key: `data-${string}`]: string | undefined;
};

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props | null = null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null) continue;
      if (key === 'class') node.className = String(value);
      else if (key === 'text') node.textContent = String(value);
      else if (key === 'html') node.innerHTML = String(value);
      else if (key === 'onClick') node.addEventListener('click', value as EventListener);
      else if (key === 'onInput') node.addEventListener('input', value as EventListener);
      else if (key === 'onChange') node.addEventListener('change', value as EventListener);
      else if (key === 'onKeyDown') node.addEventListener('keydown', value as EventListener);
      else if (key === 'onPaste') node.addEventListener('paste', value as EventListener);
      else if (key === 'onSubmit') node.addEventListener('submit', value as EventListener);
      else if (key === 'onBlur') node.addEventListener('blur', value as EventListener);
      else if (key === 'onFocus') node.addEventListener('focus', value as EventListener);
      else if (key === 'onPointerDown') node.addEventListener('pointerdown', value as EventListener);
      else if (key === 'onDragStart') node.addEventListener('dragstart', value as EventListener);
      else if (key === 'onDragEnd') node.addEventListener('dragend', value as EventListener);
      else if (key === 'onDragOver') node.addEventListener('dragover', value as EventListener);
      else if (key === 'onDragLeave') node.addEventListener('dragleave', value as EventListener);
      else if (key === 'onDrop') node.addEventListener('drop', value as EventListener);
      else if (key === 'disabled' || key === 'hidden' || key === 'readOnly' || key === 'spellcheck' || key === 'draggable' || key === 'multiple') {
        (node as unknown as Record<string, unknown>)[key] = Boolean(value);
      } else if (key === 'value') (node as HTMLInputElement).value = String(value);
      else if (key === 'maxLength' || key === 'rows' || key === 'tabIndex') {
        (node as unknown as Record<string, unknown>)[key] = Number(value);
      } else if (key === 'htmlFor') (node as HTMLLabelElement).htmlFor = String(value);
      else node.setAttribute(key, value === true ? '' : String(value));
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return node;
}

export function clear(node: Element): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

export const ICONS = {
  board: '<rect x="3.5" y="4" width="17" height="16" rx="3"/><path d="M9 4v16M15 4v16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  chat: '<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.5V16A1.5 1.5 0 0 1 4 14.5v-9Z"/>',
  folder: '<path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 19 18H5a1.5 1.5 0 0 1-1.5-1.5v-9Z"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  lock: '<rect x="5.5" y="10.5" width="13" height="9" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  alert: '<path d="M12 4 3.5 19h17L12 4Zm0 6v4.5m0 2.8v.2"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5m0-8.2v.2"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.35-5.65M20 4v4.5h-4.5"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.8h5V7m-7.5 0 .8 12h8.4l.8-12M10 11v5M14 11v5"/>',
  edit: '<path d="M4 20h4l10.5-10.5-4-4L4 16v4Zm9.5-13 4 4"/>',
  open: '<path d="M13 5h6v6M19 5l-8 8M11 5H6.5A1.5 1.5 0 0 0 5 6.5v11A1.5 1.5 0 0 0 6.5 19h11a1.5 1.5 0 0 0 1.5-1.5V13"/>',
  listChecks: '<path d="m4 7 1.6 1.6L8.4 5.5M4 13.4l1.6 1.6 2.8-3.1M12 7.2h8M12 13.6h8"/>',
  activity: '<path d="M3.5 12h4l2.2-5.2 4.6 10.4 2.2-5.2h4"/>',
  eye: '<path d="M3 12s3.3-6 9-6 9 6 9 6-3.3 6-9 6-9-6-9-6Z"/><circle cx="12" cy="12" r="2.5"/>',
  circleCheck: '<circle cx="12" cy="12" r="8.5"/><path d="m8.1 12.2 2.6 2.6 5.2-5.6"/>',
  arrowUpRight: '<path d="M7 17 17 7M8.5 7H17v8.5"/>',
  arrowRight: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  arrowLeft: '<path d="M19 12H5m6-6-6 6 6 6"/>',
  play: '<path d="M8 5.5v13l10-6.5-10-6.5Z"/>',
  retry: '<path d="M4 12a8 8 0 0 1 13.65-5.65L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 0 1-13.65 5.65L4 15.5M4 20v-4.5h4.5"/>',
  question: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.3a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.2.9-1.2 1.7v.4m0 2.6v.2"/>',
  mic: '<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5v3M8.5 20.5h7"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" stroke="none"/>',
  attachment: '<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  file: '<path d="M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8L14 3.5Z"/><path d="M14 3.5V8h4.5"/>',
} as const;

export type IconName = keyof typeof ICONS;

export function icon(name: IconName, size = 14, className = ''): HTMLSpanElement {
  const node = h('span', {
    class: `icon ${className}`.trim(),
    html: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name]}</svg>`,
    'aria-hidden': 'true',
  });
  node.style.width = `${size}px`;
  node.style.height = `${size}px`;
  return node;
}

// ---------------------------------------------------------------------------
// Anchored dropdown menu (used by project chips)
// ---------------------------------------------------------------------------

export type MenuItem = {
  id: string;
  label: string;
  icon?: IconName;
  dotColor?: string;
  checked?: boolean;
  disabled?: boolean;
  hint?: string;
};

export type MenuOptions = {
  label?: string;
  ariaLabel?: string;
  onPick: (id: string) => void;
};

type ActiveMenu = { close: (restoreFocus?: boolean) => void };
let activeMenu: ActiveMenu | null = null;
let activeAnchor: HTMLButtonElement | null = null;

export function closeActiveMenu(restoreFocus = false): boolean {
  if (!activeMenu) return false;
  activeMenu.close(restoreFocus);
  return true;
}

export function toggleAnchoredMenu(anchor: HTMLButtonElement, items: readonly MenuItem[], options: MenuOptions): void {
  if (activeMenu && activeAnchor === anchor) {
    closeActiveMenu();
    return;
  }
  openAnchoredMenu(anchor, items, options);
}

export function openAnchoredMenu(anchor: HTMLButtonElement, items: readonly MenuItem[], options: MenuOptions): void {
  closeActiveMenu();

  const menuRoot = document.querySelector<HTMLElement>('#menu-root') ?? document.body;
  const menu = h('div', {
    class: 'kb-menu',
    role: 'menu',
    'aria-label': options.ariaLabel ?? options.label ?? 'Options',
  });
  if (options.label) menu.append(h('div', { class: 'kb-menu-label', text: options.label }));

  const buttons: HTMLButtonElement[] = [];
  for (const item of items) {
    let lead: HTMLElement | null = null;
    if (item.dotColor) {
      lead = h('span', { class: 'kb-menu-dot', 'aria-hidden': 'true' });
      lead.style.background = item.dotColor;
    } else if (item.icon) {
      lead = icon(item.icon, 14, 'kb-menu-item-icon');
    }
    const button = h(
      'button',
      {
        class: 'kb-menu-item',
        type: 'button',
        role: 'menuitemradio',
        'aria-checked': item.checked ? 'true' : 'false',
        disabled: item.disabled,
        title: item.hint,
        onClick: () => {
          if (item.disabled) return;
          close(false);
          options.onPick(item.id);
        },
      },
      lead,
      h('span', { class: 'kb-menu-item-label', text: item.label }),
      item.checked ? icon('check', 14, 'kb-menu-check') : null,
    );
    buttons.push(button);
    menu.append(button);
  }

  menuRoot.append(menu);
  anchor.setAttribute('aria-expanded', 'true');

  // Position under the anchor, flipping above when there is no room below.
  menu.style.visibility = 'hidden';
  menu.style.left = '0px';
  menu.style.top = '0px';
  const rect = anchor.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  const margin = 8;
  const left = Math.min(Math.max(rect.left, margin), Math.max(margin, window.innerWidth - menuRect.width - margin));
  let top = rect.bottom + 4;
  if (top + menuRect.height > window.innerHeight - margin) {
    top = Math.max(margin, rect.top - menuRect.height - 4);
  }
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
  menu.style.visibility = '';

  let closed = false;
  const close = (restoreFocus = false): void => {
    if (closed) return;
    closed = true;
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onResize);
    menu.removeEventListener('keydown', onKeyDown);
    anchor.removeEventListener('keydown', onAnchorKeyDown);
    if (anchor.isConnected) anchor.setAttribute('aria-expanded', 'false');
    menu.remove();
    if (activeMenu === handle) activeMenu = null;
    if (activeAnchor === anchor) activeAnchor = null;
    if (restoreFocus && anchor.isConnected) anchor.focus();
  };
  const handle: ActiveMenu = { close };

  const onPointerDown = (event: PointerEvent): void => {
    const target = event.target;
    if (target instanceof Node && (menu.contains(target) || anchor.contains(target))) return;
    close(false);
  };
  const onScroll = (event: Event): void => {
    const target = event.target;
    if (target instanceof Node && menu.contains(target)) return;
    close(false);
  };
  const onResize = (): void => close(false);
  const enabledButtons = (): HTMLButtonElement[] => buttons.filter((button) => !button.disabled);
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === 'Tab') {
      close(true);
      return;
    }
    const itemsNow = enabledButtons();
    if (itemsNow.length === 0) return;
    const current = itemsNow.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      itemsNow[(current + 1 + itemsNow.length) % itemsNow.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      itemsNow[(current - 1 + itemsNow.length) % itemsNow.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      itemsNow[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      itemsNow[itemsNow.length - 1]?.focus();
    }
  };
  const onAnchorKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') close(true);
  };

  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onResize);
  menu.addEventListener('keydown', onKeyDown);
  anchor.addEventListener('keydown', onAnchorKeyDown);
  activeMenu = handle;
  activeAnchor = anchor;

  const initial = buttons.find((button) => button.getAttribute('aria-checked') === 'true' && !button.disabled)
    ?? enabledButtons()[0];
  initial?.focus();
}

// ---------------------------------------------------------------------------
// Time formatting
// ---------------------------------------------------------------------------

export function formatRelative(timestamp: number, now = Date.now()): string {
  const diff = Math.max(0, now - timestamp);
  if (diff < 45_000) return 'just now';
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const date = new Date(timestamp);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatFull(timestamp: number): string {
  return new Date(timestamp).toLocaleString();
}

export function errorText(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  return 'Something went wrong.';
}
