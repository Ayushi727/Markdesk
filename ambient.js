const workspace = document.querySelector('#content');
const canHover = matchMedia('(hover: hover) and (pointer: fine)').matches;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

if (workspace && canHover && !reducedMotion) {
  let pointer = null;
  let frame = 0;

  const reset = () => {
    pointer = null;
    workspace.classList.remove('is-interacting');
    workspace.style.setProperty('--pointer-x', '50%');
    workspace.style.setProperty('--pointer-y', '38%');
  };

  workspace.addEventListener('pointermove', event => {
    if (!workspace.classList.contains('workspace-active')) return;
    pointer = { x: event.clientX, y: event.clientY };
    workspace.classList.add('is-interacting');
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!pointer) return;
      const rect = workspace.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = Math.min(1, Math.max(0, (pointer.x - rect.left) / rect.width));
      const y = Math.min(1, Math.max(0, (pointer.y - rect.top) / rect.height));
      workspace.style.setProperty('--pointer-x', `${(x * 100).toFixed(1)}%`);
      workspace.style.setProperty('--pointer-y', `${(y * 100).toFixed(1)}%`);
    });
  });

  workspace.addEventListener('pointerleave', reset);
  workspace.addEventListener('pointercancel', reset);
}
