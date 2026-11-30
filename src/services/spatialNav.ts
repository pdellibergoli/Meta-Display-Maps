/**
 * 2D directional focus traversal for the 600x600 HUD viewport.
 * Ensures arrow keys + Enter behave identically in desktop Chrome previews
 * and on Meta Ray-Ban Display's Neural Band / Touchpad directional input.
 */

type Direction = 'up' | 'down' | 'left' | 'right';

function isVisibleFocusable(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled')) return false;
  if (el.getAttribute('aria-hidden') === 'true') return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function getFocusableControls(root: HTMLElement): HTMLElement[] {
  const selector = 'button:not([disabled]), input:not([disabled]), [tabindex="0"]';
  const nodes = Array.from(root.querySelectorAll<HTMLElement>(selector));
  return nodes.filter(isVisibleFocusable);
}

export function focusInitialControl(root: HTMLElement): void {
  const preferred = root.querySelector<HTMLElement>('[data-initial-focus="true"]');
  if (preferred && isVisibleFocusable(preferred)) {
    preferred.focus({ preventScroll: false });
    return;
  }
  const controls = getFocusableControls(root);
  if (controls.length > 0) {
    controls[0].focus({ preventScroll: false });
  }
}

export function moveSpatialFocus(root: HTMLElement, direction: Direction): boolean {
  const candidates = getFocusableControls(root);
  if (candidates.length === 0) return false;

  const active = document.activeElement as HTMLElement | null;
  if (!active || !root.contains(active) || !candidates.includes(active)) {
    candidates[0].focus();
    return true;
  }

  const from = active.getBoundingClientRect();
  const fromCx = from.left + from.width / 2;
  const fromCy = from.top + from.height / 2;

  let best: HTMLElement | null = null;
  let bestScore = Infinity;

  for (const cand of candidates) {
    if (cand === active) continue;
    const rect = cand.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;

    const dx = cx - fromCx;
    const dy = cy - fromCy;

    let primary = 0;
    let secondary = 0;

    if (direction === 'up') {
      if (dy >= -4) continue;
      primary = -dy;
      secondary = Math.abs(dx);
    } else if (direction === 'down') {
      if (dy <= 4) continue;
      primary = dy;
      secondary = Math.abs(dx);
    } else if (direction === 'left') {
      if (dx >= -4) continue;
      primary = -dx;
      secondary = Math.abs(dy);
    } else {
      if (dx <= 4) continue;
      primary = dx;
      secondary = Math.abs(dy);
    }

    // Weight perpendicular misalignment slightly more so rows & columns feel crisp
    const score = primary + secondary * 2.2;
    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  if (best) {
    best.focus();
    best.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return true;
  }
  return false;
}

export function attachHudKeyboardNavigation(
  hudRoot: HTMLElement,
  onBack: () => void,
): () => void {
  const handler = (event: KeyboardEvent): void => {
    const active = document.activeElement as HTMLElement | null;
    const isTextInput =
      active instanceof HTMLInputElement &&
      (active.type === 'text' || active.type === 'search' || active.type === 'password');

    // Allow editing inside text inputs without hijacking left/right or Backspace
    if (isTextInput) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        moveSpatialFocus(hudRoot, 'down');
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        moveSpatialFocus(hudRoot, 'up');
      } else if (event.key === 'Escape') {
        event.preventDefault();
        active.blur();
        onBack();
      }
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveSpatialFocus(hudRoot, 'up');
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveSpatialFocus(hudRoot, 'down');
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      moveSpatialFocus(hudRoot, 'left');
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      moveSpatialFocus(hudRoot, 'right');
    } else if (event.key === 'Escape' || event.key === 'Backspace') {
      event.preventDefault();
      onBack();
    }
  };

  window.addEventListener('keydown', handler);
  return () => window.removeEventListener('keydown', handler);
}
