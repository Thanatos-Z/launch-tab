import { prefersCalmMotion } from './prefs.js';

function reorderIcons(list, id, target, after) {
  const entry = list.find(item => item.id === id);
  if (!entry || !list.some(item => item.id === target && item.folderId === entry.folderId)) throw new Error('入口已在另一个标签页修改。');
  const next = list.filter(item => item.id !== id);
  next.splice(next.findIndex(item => item.id === target) + Number(after), 0, entry);
  return next;
}

function withoutFolder({ folderId, ...entry }) {
  return entry;
}

function groupIcons(list, sourceId, targetId) {
  const source = list.find(entry => entry.id === sourceId);
  const target = list.find(entry => entry.id === targetId);
  if (!source?.url || !target || target.folderId || source === target || !(target.url || target.folder)) {
    throw new Error('图标位置已变化，请重试。');
  }
  const cleanSource = withoutFolder(source);
  if (target.folder) return list.map(entry => entry === source ? { ...cleanSource, folderId: target.id } : entry);
  const folder = { id: crypto.randomUUID(), name: '新建文件夹', folder: true };
  return list.filter(entry => entry !== source).flatMap(entry => entry === target
    ? [folder, { ...target, folderId: folder.id }, { ...cleanSource, folderId: folder.id }]
    : [entry]);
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

export function pinToDock(dockIds, id, targetId, after = true) {
  if (!id || id === 'settings') return dockIds;
  if (targetId === id && dockIds.includes(id)) return dockIds;
  const next = dockIds.filter(item => item !== id);
  if (targetId) {
    const index = next.indexOf(targetId);
    if (index >= 0) {
      next.splice(index + Number(after), 0, id);
      return next;
    }
  }
  next.push(id);
  return next;
}

export function unpinFromDock(dockIds, id) {
  return dockIds.filter(item => item !== id);
}

export function reorderDock(dockIds, id, targetId, after) {
  if (!dockIds.includes(id) || !dockIds.includes(targetId)) {
    throw new Error('Dock 入口已在另一个标签页修改。');
  }
  const next = dockIds.filter(item => item !== id);
  next.splice(next.indexOf(targetId) + Number(after), 0, id);
  return next;
}

export function moveOutRelative(list, id, target, after) {
  const entry = list.find(item => item.id === id && item.url);
  const targetEntry = list.find(item => item.id === target);
  if (!entry || !targetEntry || targetEntry.folderId) throw new Error('图标位置已变化，请重试。');
  const next = list.filter(item => item.id !== id);
  next.splice(next.findIndex(item => item.id === target) + Number(after), 0, withoutFolder(entry));
  return next;
}

export function moveOutInto(list, id, folderId) {
  const entry = list.find(item => item.id === id && item.url);
  if (!entry || !list.some(item => item.id === folderId && item.folder)) {
    throw new Error('目标文件夹已不存在，请重试。');
  }
  return list.map(item => item.id === id ? { ...withoutFolder(item), folderId } : item);
}

export function moveOutToEnd(list, id) {
  const entry = list.find(item => item.id === id && item.url);
  if (!entry) throw new Error('入口已在另一个标签页修改。');
  const next = list.filter(item => item.id !== id);
  const gearIndex = next.findIndex(item => item.id === 'settings' && !item.url);
  next.splice(gearIndex < 0 ? next.length : gearIndex, 0, withoutFolder(entry));
  return next;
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

export function bindDrag(grid, { dock, dockShell, canDock, pinToDock: dockPin, unpinFromDock: dockUnpin, reorderDock: dockReorder, locked, canGroup, move, group, folderExit, moveOut, flipPage, crossPage, refresh, pageSize, isInFolder, shouldExitFolder, exitFolder, isFolder, folderOf, settle, moveOutRelative, moveOutInto, moveOutToEnd, onError }) {
  let gridRect = null;
  let hoverRect = null;
  const invalidateRects = () => {
    gridRect = null;
    hoverRect = null;
  };
  const isPageFlipping = () => grid.classList.contains('page-next') || grid.classList.contains('page-prev');
  window.addEventListener('resize', invalidateRects, { passive: true });

  const edgeAt = x => {
    const flipping = isPageFlipping();
    if (flipping) gridRect = null;
    const box = flipping ? grid.getBoundingClientRect() : (gridRect ??= grid.getBoundingClientRect());
    const zone = Math.min(110, box.width * .14);
    return x < box.left + zone ? -1 : x > box.right - zone ? 1 : 0;
  };

  const shiftAnims = new WeakMap();

  // 空位换位置时，让其他图标从旧位置平滑滑到新位置。
  function shiftLayout(container, mutate) {
    hoverRect = null;
    if (prefersCalmMotion()) {
      mutate();
      return;
    }
    const draggingTile = session?.tile;
    const tiles = [];
    const before = [];
    for (const tile of container.querySelectorAll('.tile[data-tile]')) {
      if (tile === draggingTile) continue;
      tiles.push(tile);
      before.push(tile.getBoundingClientRect());
    }
    mutate();
    // 连续换位时先收掉上一次位移，再按布局位置重新计算，从当前视觉位置接着滑。
    for (const tile of tiles) {
      const running = shiftAnims.get(tile);
      if (running) {
        shiftAnims.delete(tile);
        running.cancel();
      }
    }
    // 读写分离：先集中测量所有新位置，再集中触发动画，避免循环内交替读写触发布局抖动。
    const moves = [];
    for (let i = 0; i < tiles.length; i++) {
      const tile = tiles[i];
      const previous = before[i];
      const next = tile.getBoundingClientRect();
      const x = previous.left - next.left;
      const y = previous.top - next.top;
      if (Math.abs(x) > 0.5 || Math.abs(y) > 0.5) moves.push([tile, x, y]);
    }
    for (const [tile, x, y] of moves) {
      const animation = tile.animate?.(
        [{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }],
        { duration: 420, easing: 'cubic-bezier(.4, 0, .2, 1)' }
      );
      if (animation) {
        animation.id = 'shift';
        shiftAnims.set(tile, animation);
        const clear = () => {
          if (shiftAnims.get(tile) === animation) shiftAnims.delete(tile);
        };
        animation.onfinish = clear;
        animation.oncancel = clear;
      }
    }
  }

  let session = null;
  let hoverTile = null;
  let hoverBackdrop = false;
  let hoverDock = false;
  let mergeTimer = 0;
  let flipTimer = 0;
  let flipDirection = 0;
  let suppressClick = false;

  function clearDockHover() {
    if (hoverDock && dockShell) delete dockShell.dataset.drop;
    hoverDock = false;
  }

  function clearHover() {
    if (hoverTile) delete hoverTile.dataset.drop;
    hoverTile = null;
    hoverRect = null;
    clearTimeout(mergeTimer);
    mergeTimer = 0;
    if (hoverBackdrop) delete folderExit.dataset.drop;
    hoverBackdrop = false;
    clearDockHover();
  }

  function clearFlip() {
    clearTimeout(flipTimer);
    flipTimer = 0;
    flipDirection = 0;
    if (session?.slotTimer) {
      clearTimeout(session.slotTimer);
      session.slotTimer = 0;
    }
  }

  function endSession() {
    invalidateRects();
    if (!session) return;
    if (session.frame) {
      cancelAnimationFrame(session.frame);
      session.frame = 0;
    }
    session.ghost?.remove();
    session.tile.classList.remove('dragging');
    session.tile.closest('li')?.classList.remove('drag-source');
    session.li?.classList.remove('drag-source');
    if (session.pushed) session.pushed.style.visibility = '';
    if (session.li?.classList.contains('drag-slot')) {
      session.li.remove();
    } else if (!session.dropped && session.li?.isConnected) {
      const parent = session.li.parentElement;
      if (parent) {
        if (session.originNext?.isConnected && session.originNext.parentElement === parent) {
          parent.insertBefore(session.li, session.originNext);
        } else if (session.originNext === null) {
          parent.append(session.li);
        }
      }
    }
    document.body.classList.remove('dragging-icon');
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
    clearHover();
    clearFlip();
    session = null;
  }

  function onPointerCancel() {
    if (!session) return;
    const shouldRefresh = Boolean(session.flipped);
    session.dropped = false;
    endSession();
    if (shouldRefresh) refresh?.();
  }

  function onPointerMove(event) {
    if (!session) return;
    if (session.moved) event.preventDefault();
    session.px = event.clientX;
    session.py = event.clientY;
    if (session.frame) return;
    session.frame = requestAnimationFrame(() => {
      session.frame = 0;
      updateDrag();
    });
  }

  function updateDrag() {
    if (!session) return;
    const { tile, x, y, px, py } = session;
    if (!session.moved) {
      if (Math.hypot(px - x, py - y) < 6) return;
      session.moved = true;
      session.id = tile.dataset.tile;
      tile.classList.add('dragging');
      session.ghost = tile.cloneNode(true);
      if (session.fromDock || !tile.closest('#launch')?.classList.contains('show-names')) {
        session.ghost.querySelector('.tile-name')?.remove();
      }
      session.ghost.classList.add('ghost');
      document.body.append(session.ghost);
      document.body.classList.add('dragging-icon');
      session.li = tile.closest('li');
      session.originNext = session.li?.nextElementSibling ?? null;
      session.li?.classList.add('drag-source');
    } else if (px === session.lastPx && py === session.lastPy) {
      return;
    }
    session.lastPx = px;
    session.lastPy = py;

    if (session.fromFolder && !session.exited && shouldExitFolder?.(px, py)) {
      const result = exitFolder?.();
      if (result !== false) {
        session.exited = true;
        session.li = null;
        clearHover();
        if (result?.then) {
          const currentSession = session;
          session.exitPromise = result;
          result.finally(() => {
            if (session !== currentSession) return;
            session.exitPromise = null;
            invalidateRects();
            session.lastPx = NaN;
            updateDrag();
          });
        } else {
          session.exitPromise = null;
          invalidateRects();
        }
      }
    }
    if (session.exitPromise) {
      session.ghost.style.transform = `translate3d(${px}px, ${py}px, 0) translate(-50%, -50%) scale(.92)`;
      return;
    }

    const hit = document.elementFromPoint(px, py);
    const overDock = Boolean(canDock?.() && dockShell && !dockShell.hidden && !isInFolder?.() && hit?.closest?.('#dock-shell'));
    const direction = (overDock || session.fromDock) ? 0 : edgeAt(px);
    if (!direction) {
      clearFlip();
    } else if (direction !== flipDirection) {
      clearFlip();
      flipDirection = direction;
      flipTimer = setTimeout(() => {
        flipTimer = 0;
        if (!session?.moved) return;
        if (!flipPage(direction)) return;
        invalidateRects();
        session.flipped = true;
        session.flipDirection = direction;
        clearHover();
        const attachSlot = () => {
          if (!session?.moved) return;
          let slot = grid.querySelector(`[data-tile="${CSS.escape(session.id)}"]`)?.closest('li') ?? null;
          if (!slot) {
            slot = document.createElement('li');
            slot.className = 'drag-slot';
            grid.insertBefore(slot, grid.firstElementChild);
            const limit = pageSize?.() ?? Infinity;
            if (grid.children.length > limit) {
              session.pushed = [...grid.children].filter(item => item !== slot).at(-1) ?? null;
              if (session.pushed) session.pushed.style.visibility = 'hidden';
            }
          }
          slot.classList.add('drag-source');
          session.li = slot;
          session.originNext = slot.nextElementSibling;
        };
        const existing = grid.querySelector(`[data-tile="${CSS.escape(session.id)}"]`)?.closest('li');
        const full = grid.children.length >= (pageSize?.() ?? Infinity);
        if (existing || !full) attachSlot();
        else {
          session.li = null;
          session.slotTimer = setTimeout(attachSlot, 800);
        }
      }, 380);
    }

    if (overDock && !session.fromDock) {
      hoverDock = true;
      dockShell.dataset.drop = 'dock';
    } else {
      clearDockHover();
    }

    const target = hit?.closest?.('.tile');
    const targetInDock = Boolean(dock && target?.closest?.('#dock'));
    if (target && target.dataset.tile && target.dataset.tile !== session.id) {
      if (hoverBackdrop) {
        delete folderExit.dataset.drop;
        hoverBackdrop = false;
      }
      if (target !== hoverTile) {
        if (hoverTile) delete hoverTile.dataset.drop;
        hoverTile = target;
        hoverRect = null;
        clearTimeout(mergeTimer);
        mergeTimer = 0;
      }
      const lockedInto = target.dataset.drop === 'into';
      if (!lockedInto) {
        const animating = isPageFlipping() || shiftAnims.has(target);
        if (animating) hoverRect = null;
        const box = animating ? target.getBoundingClientRect() : (hoverRect ??= target.getBoundingClientRect());
        const ratio = (px - box.left) / box.width;
        const targetIsFolder = Boolean(isFolder?.(target.dataset.tile));
        const inZone = targetIsFolder ? ratio > .2 && ratio < .8 : ratio > .3 && ratio < .7;
        const center = !session.fromDock && !targetInDock && inZone && canGroup(session.id, target.dataset.tile);
        const targetLi = target.closest?.('li');
        const sameContainer = session.fromDock === targetInDock && (!session.fromFolder || !session.exited);
        const container = targetInDock ? dock : grid;
        if (sameContainer && session.li && targetLi && targetLi !== session.li) {
          if (ratio >= .5) {
            if (session.li.previousElementSibling !== targetLi) shiftLayout(container, () => targetLi.after(session.li));
          } else if (session.li.nextElementSibling !== targetLi) {
            shiftLayout(container, () => targetLi.before(session.li));
          }
        }
        if (center) {
          if (!mergeTimer) {
            mergeTimer = setTimeout(() => {
              mergeTimer = 0;
              if (hoverTile === target) target.dataset.drop = 'into';
            }, targetIsFolder ? 180 : 240);
          }
        } else {
          clearTimeout(mergeTimer);
          mergeTimer = 0;
        }
      }
    } else if (hit?.closest?.('#folder-backdrop') && !folderExit.closest('[hidden]')) {
      clearHover();
      hoverBackdrop = true;
      folderExit.dataset.drop = 'out';
    } else {
      if (hoverTile) delete hoverTile.dataset.drop;
      hoverTile = null;
      hoverRect = null;
      clearTimeout(mergeTimer);
      mergeTimer = 0;
      if (hoverBackdrop) delete folderExit.dataset.drop;
      hoverBackdrop = false;
    }
    session.ghost.style.transform = `translate3d(${px}px, ${py}px, 0) translate(-50%, -50%) scale(.92)`;
  }

  async function onPointerUp(event) {
    if (!session) return;
    if (session.frame) {
      cancelAnimationFrame(session.frame);
      session.frame = 0;
      updateDrag();
    }
    if (session.exitPromise) {
      try {
        await session.exitPromise;
      } catch {
        // 关闭动画失败时仍然继续处理落点
      }
      session.exitPromise = null;
      session.li = null;
      clearHover();
    }
    const moved = session.moved;
    const id = session.id;
    const fromDock = Boolean(session.fromDock);
    if (!moved) {
      endSession();
      return;
    }
    event.preventDefault();
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    const hitDock = Boolean(canDock?.() && dockShell && !dockShell.hidden && !isInFolder?.() && hit?.closest?.('#dock-shell'));
    const target = hit?.closest?.('.tile');
    const targetInDock = Boolean(dock && target?.closest?.('#dock'));
    const intoTarget = (fromDock || targetInDock) ? null
      : hoverTile?.dataset.drop === 'into' ? hoverTile
        : target?.dataset.drop === 'into' ? target : null;
    let targetId = intoTarget?.dataset.tile ?? target?.dataset.tile;
    let drop = intoTarget ? 'into' : undefined;
    let after = false;
    if (!drop && target) {
      const box = target.getBoundingClientRect();
      after = (event.clientX - box.left) / box.width >= .5;
    }
    const edgeDir = (target || hitDock || fromDock) ? 0 : edgeAt(event.clientX);
    const crossContainer = (fromDock && !hitDock && !targetInDock) || (!fromDock && (hitDock || targetInDock));
    if (session.li && !crossContainer && drop !== 'into' && !edgeDir) {
      const previous = session.li.previousElementSibling?.querySelector?.('.tile');
      const next = session.li.nextElementSibling?.querySelector?.('.tile');
      if (previous) {
        targetId = previous.dataset.tile;
        after = true;
      } else if (next) {
        targetId = next.dataset.tile;
        after = false;
      } else {
        targetId = undefined;
      }
      // 往前翻时，移除原图标会把后一页首个图标拉回当前页；用“插到它后面”抵消这一格。
      if (!fromDock && session.flipped && session.flipDirection > 0 && previous) {
        after = true;
      } else if (!fromDock && session.flipped && session.flipDirection > 0 && next) {
        targetId = next.dataset.tile;
        after = true;
      }
    }
    // 只要在文件夹面板和标题之外松手，就算拖出，不依赖拖动过程中是否命中了遮罩。
    const outsidePanel = hoverBackdrop || (hit && !hit.closest?.('#folder-shell') && !hit.closest?.('#folder-bar'));
    const droppedOut = Boolean(!folderExit.closest('[hidden]') && outsidePanel);
    const crossed = !targetId && !droppedOut && !fromDock && !hitDock ? edgeDir : 0;
    const fromFolder = Boolean(session.fromFolder && session.exited);
    const sourceFolder = session.sourceFolder;
    const intoFolder = Boolean(targetId && isFolder?.(targetId));
    const point = { x: event.clientX, y: event.clientY };
    const pinningToDock = !fromDock && (hitDock || targetInDock);
    session.dropped = !pinningToDock && Boolean((targetId && targetId !== id) || droppedOut || crossed || fromFolder || crossContainer);
    endSession();
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 400);
    let acted = false;
    let settleInDock = false;
    let shouldSettle = true;
    try {
      if (fromDock) {
        if (!hitDock && !targetInDock) {
          await dockUnpin?.(id);
          acted = true;
          shouldSettle = false;
        } else if (targetId && targetId !== id) {
          await dockReorder?.(id, targetId, after);
          acted = true;
          settleInDock = true;
        }
      } else if (hitDock || targetInDock) {
        await dockPin?.(id, targetInDock ? targetId : undefined, after);
        acted = true;
        settleInDock = true;
      } else if (fromFolder && targetId === sourceFolder) {
        await moveOutInto?.(id, targetId);
        acted = true;
      } else if (fromFolder) {
        if (drop === 'into' && targetId && intoFolder) {
          await moveOutInto?.(id, targetId);
          acted = true;
        } else if (drop === 'into' && targetId && targetId !== id) {
          await group(id, targetId);
          acted = true;
        } else if (targetId && targetId !== id) {
          await moveOutRelative?.(id, targetId, after);
          acted = true;
        } else {
          await moveOutToEnd?.(id);
          acted = true;
        }
      } else if (drop === 'into' && targetId && targetId !== id) {
        await group(id, targetId);
        acted = true;
      } else if (targetId && targetId !== id) {
        await move(id, targetId, after);
        acted = true;
      } else if (droppedOut) {
        await moveOut(id, point);
        acted = true;
        shouldSettle = false;
      } else if (crossed) {
        acted = await crossPage?.(id, crossed) ?? false;
        if (!acted) refresh?.();
      }
      if (acted && shouldSettle) settle?.(id, point, settleInDock);
    } catch {
      refresh?.();
      onError();
    }
  }

  function bindContainer(container, inDock) {
    if (!container) return;
    container.addEventListener('dragstart', event => event.preventDefault());
    container.addEventListener('pointerdown', event => {
      if (locked?.() || event.button !== 0 || event.target.closest('input, textarea, [contenteditable="true"]')) return;
      const tile = event.target.closest('.tile');
      if (!tile || !tile.dataset.tile) return;
      if (session) endSession();
      session = {
        tile,
        x: event.clientX,
        y: event.clientY,
        moved: false,
        ghost: null,
        id: tile.dataset.tile,
        fromDock: inDock,
        fromFolder: !inDock && Boolean(isInFolder?.()),
        sourceFolder: folderOf?.(tile.dataset.tile) ?? null
      };
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
    }, { passive: true });
    container.addEventListener('click', event => {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    }, true);
  }

  bindContainer(grid, false);
  bindContainer(dock, true);
}

export { groupIcons, reorderIcons, withoutFolder };
