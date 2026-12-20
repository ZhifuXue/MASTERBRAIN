export type HostPlatform = 'darwin' | 'win32' | 'linux';

export function getHostPlatform(): HostPlatform {
  if (typeof window !== 'undefined') {
    const ov = (window as any).__MB_PLATFORM_OVERRIDE__;
    if (ov === 'darwin' || ov === 'win32' || ov === 'linux') {
      return ov;
    }
  }
  const bridged = window.jetlite?.platform;
  if (bridged === 'darwin' || bridged === 'win32' || bridged === 'linux') {
    return bridged;
  }
  const ua = typeof navigator !== 'undefined' ? `${navigator.platform} ${navigator.userAgent}`.toLowerCase() : '';
  if (ua.includes('mac')) return 'darwin';
  if (ua.includes('win')) return 'win32';
  return 'linux';
}

export function isMacPlatform(): boolean {
  return getHostPlatform() === 'darwin';
}

export function isWindowsPlatform(): boolean {
  return getHostPlatform() === 'win32';
}

export function defaultKeymapForPlatform(): string {
  return isWindowsPlatform() ? 'intellij-win' : 'intellij-mac';
}

/**
 * Formats macOS-notation shortcut glyphs (⌘, ⌥, ⇧, ⌃, ⌫, ⏎) into crisp
 * native Windows/Linux keycap labels ("Ctrl+Shift+F", "Alt+Enter") on non-macOS systems.
 */
export function fmtShortcut(macNotation: string, forcePlatform?: HostPlatform): string {
  const plat = forcePlatform || getHostPlatform();
  if (plat === 'darwin') {
    return macNotation;
  }
  if (macNotation === '⇧⇧') {
    return 'Shift×2';
  }
  // Handle compound alternatives like "⌘E / ⇧⇧" or "⌘B / F12"
  if (macNotation.includes(' / ')) {
    return macNotation
      .split(' / ')
      .map((part) => fmtShortcut(part.trim(), plat))
      .join(' / ');
  }

  let rest = macNotation.trim();
  const mods: string[] = [];

  // Extract leading modifier glyphs in standard Windows order: Ctrl + Alt + Shift
  let hasCtrl = false;
  let hasAlt = false;
  let hasShift = false;

  let changed = true;
  while (changed && rest.length > 0) {
    changed = false;
    if (rest.startsWith('⌘') || rest.startsWith('⌃')) {
      hasCtrl = true;
      rest = rest.slice(1).trim();
      changed = true;
    } else if (rest.startsWith('⌥')) {
      hasAlt = true;
      rest = rest.slice(1).trim();
      changed = true;
    } else if (rest.startsWith('⇧')) {
      hasShift = true;
      rest = rest.slice(1).trim();
      changed = true;
    }
  }

  if (hasCtrl) mods.push('Ctrl');
  if (hasAlt) mods.push('Alt');
  if (hasShift) mods.push('Shift');

  rest = rest
    .replace(/⌫/g, 'Backspace')
    .replace(/⏎/g, 'Enter')
    .replace(/↵/g, 'Enter')
    .replace(/↑/g, 'Up')
    .replace(/↓/g, 'Down')
    .replace(/←/g, 'Left')
    .replace(/→/g, 'Right');

  if (mods.length === 0) {
    return rest;
  }
  return rest ? `${mods.join('+')}+${rest}` : mods.join('+');
}
