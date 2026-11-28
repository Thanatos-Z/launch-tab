function reorderIcons(list, id, target, after) {
  const entry = list.find(item => item.id === id);
  if (!entry || !list.some(item => item.id === target && item.folderId === entry.folderId)) throw new Error('入口已在另一个标签页修改。');
  const next = list.filter(item => item.id !== id);
  next.splice(next.findIndex(item => item.id === target) + Number(after), 0, entry);
  return next;
}

function groupIcons(list, sourceId, targetId) {
  const source = list.find(entry => entry.id === sourceId);
  const target = list.find(entry => entry.id === targetId);
  if (!source?.url || source.folderId || !target || target.folderId || source === target || !(target.url || target.folder)) {
    throw new Error('图标位置已变化，请重试。');
  }
  if (target.folder) return list.map(entry => entry === source ? { ...source, folderId: target.id } : entry);
  const folder = { id: crypto.randomUUID(), name: '新建文件夹', folder: true };
  return list.filter(entry => entry !== source).flatMap(entry => entry === target
    ? [folder, { ...target, folderId: folder.id }, { ...source, folderId: folder.id }]
    : [entry]);
}

function withoutFolder({ folderId, ...entry }) {
  return entry;
}

export function collapseSmallFolders(list) {
  const children = new Map();
  for (const entry of list) {
    if (!entry.folderId) continue;
    if (!children.has(entry.folderId)) children.set(entry.folderId, []);
    children.get(entry.folderId).push(entry);
  }
  const collapsed = new Set(list.filter(entry => entry.folder && (children.get(entry.id)?.length ?? 0) < 2).map(entry => entry.id));
  if (!collapsed.size) return list;
  return list.flatMap(entry => {
    if (collapsed.has(entry.folderId)) return [];
    if (!collapsed.has(entry.id)) return [entry];
    const remaining = children.get(entry.id)?.[0];
    return remaining ? [withoutFolder(remaining)] : [];
  });
}

export function moveOutOfFolder(list, id, folderId) {
  const entry = list.find(item => item.id === id && item.url && item.folderId === folderId);
  if (!folderId || !entry || !list.some(item => item.id === folderId && item.folder)) {
    throw new Error('图标位置已变化，请重试。');
  }
  const next = list.filter(item => item.id !== id);
  next.splice(next.findIndex(item => item.id === folderId) + 1, 0, withoutFolder(entry));
  return next;
}

export function bindDrag(grid, { canGroup, move, group, folderExit, moveOut, onError }) {
  let dragged, draggedTile, dropTarget, mergeStarted = 0;
  let dragImage;

  function clearDrop() {
    if (dropTarget) delete dropTarget.dataset.drop;
    dropTarget = undefined;
    mergeStarted = 0;
  }

  function endDrag() {
    draggedTile?.classList.remove('dragging');
    draggedTile = undefined;
    dragged = undefined;
    dragImage?.remove();
    dragImage = undefined;
    clearDrop();
  }

  function emptyPreview() {
    // 透明占位图替换 Chrome 自带的灰色拖动残影，拖动反馈交给图标自身。
    if (!dragImage) {
      dragImage = document.createElement('span');
      dragImage.style.cssText = 'position:fixed;top:-100px;left:-100px;width:1px;height:1px;pointer-events:none';
      document.body.append(dragImage);
    }
    return dragImage;
  }

  grid.ondragstart = event => {
    const tile = event.target.closest('.tile');
    if (!tile) return;
    draggedTile = tile;
    dragged = tile.dataset.tile;
    tile.classList.add('dragging');
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', dragged);
    event.dataTransfer.setDragImage(emptyPreview(), 0, 0);
  };
  grid.ondragover = event => {
    const target = event.target.closest('.tile');
    if (!dragged || !target || target.dataset.tile === dragged) {
      clearDrop();
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const rect = target.getBoundingClientRect();
    if (target !== dropTarget) clearDrop();
    dropTarget = target;
    const position = (event.clientX - rect.left) / rect.width;
    const center = position > .3 && position < .7 && canGroup(dragged, target.dataset.tile);
    if (center) mergeStarted ||= performance.now();
    else mergeStarted = 0;
    target.dataset.drop = center && performance.now() - mergeStarted >= 350 ? 'into' : position >= .5 ? 'after' : 'before';
  };
  grid.ondrop = async event => {
    if (!dragged || !dropTarget || event.target.closest('.tile') !== dropTarget) return;
    event.preventDefault();
    const id = dragged;
    const { tile: target, drop } = dropTarget.dataset;
    endDrag();
    try {
      if (drop === 'into') await group(id, target);
      else await move(id, target, drop === 'after');
    } catch {
      onError();
    }
  };
  folderExit.ondragover = event => {
    if (!dragged || folderExit.closest('[hidden]')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dropTarget !== folderExit) clearDrop();
    dropTarget = folderExit;
    folderExit.dataset.drop = 'out';
  };
  folderExit.ondragleave = event => {
    if (dropTarget === folderExit && !folderExit.contains(event.relatedTarget)) clearDrop();
  };
  folderExit.ondrop = async event => {
    if (!dragged || dropTarget !== folderExit) return;
    event.preventDefault();
    const id = dragged;
    endDrag();
    try {
      await moveOut(id);
    } catch {
      onError();
    }
  };
  document.addEventListener('dragend', endDrag);
}

export { groupIcons, reorderIcons, withoutFolder };
