const workspace = document.querySelector('#content');
const canHover = matchMedia('(hover: hover) and (pointer: fine)').matches;

if (workspace) {
  const layer = document.createElement('div');
  layer.className = 'ambient-boxes';
  layer.setAttribute('aria-hidden', 'true');
  workspace.prepend(layer);

  let boxes = [];
  let columns = 0;
  let rows = 0;
  let activeBox = null;
  let pointer = null;
  let frame = 0;

  function buildGrid() {
    const rect = workspace.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const nextColumns = Math.max(2, Math.ceil((rect.width - 20) / 136));
    const nextRows = Math.max(2, Math.ceil((rect.height - 20) / 112));
    if (nextColumns === columns && nextRows === rows) return;

    columns = nextColumns;
    rows = nextRows;
    layer.style.setProperty('--ambient-columns', columns);
    layer.style.setProperty('--ambient-rows', rows);
    boxes = Array.from({ length: columns * rows }, () => {
      const box = document.createElement('div');
      box.className = 'ambient-box';
      return box;
    });
    layer.replaceChildren(...boxes);
    activeBox = null;
  }

  function clearActiveBox() {
    pointer = null;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    activeBox?.classList.remove('is-lit');
    activeBox = null;
  }

  function highlightPointerBox() {
    frame = 0;
    if (!pointer || !workspace.classList.contains('workspace-active')) {
      clearActiveBox();
      return;
    }

    const rect = workspace.getBoundingClientRect();
    buildGrid();
    if (!columns || !rows || !rect.width || !rect.height) return;

    const padding = 10;
    const usableWidth = Math.max(1, rect.width - padding * 2);
    const usableHeight = Math.max(1, rect.height - padding * 2);
    const x = Math.min(usableWidth - 1, Math.max(0, pointer.x - rect.left - padding));
    const y = Math.min(usableHeight - 1, Math.max(0, pointer.y - rect.top - padding));
    const column = Math.min(columns - 1, Math.floor(x / usableWidth * columns));
    const row = Math.min(rows - 1, Math.floor(y / usableHeight * rows));
    const nextBox = boxes[row * columns + column];

    if (nextBox !== activeBox) {
      activeBox?.classList.remove('is-lit');
      activeBox = nextBox;
      activeBox?.classList.add('is-lit');
    }
  }

  buildGrid();
  window.addEventListener('resize', buildGrid, { passive: true });

  if (canHover) {
    workspace.addEventListener('pointermove', event => {
      if (!workspace.classList.contains('workspace-active')) {
        clearActiveBox();
        return;
      }
      pointer = { x: event.clientX, y: event.clientY };
      if (!frame) frame = requestAnimationFrame(highlightPointerBox);
    });

    workspace.addEventListener('pointerleave', clearActiveBox);
    workspace.addEventListener('pointercancel', clearActiveBox);
  }
}
