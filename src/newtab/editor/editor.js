import { askAction, bindBackdropClose, loadDialog } from '../dialog.js';
import { requestIconAccess } from '../icons.js';

function parseAddress(input) {
  const value = input.trim();
  if (!value || /[\s\\]/u.test(value)) throw new Error('请输入有效的网址。');
  const explicit = /^[a-z][a-z\d+.-]*:/i.test(value);
  const hostWithPort = /^[^/:?#]+:\d+(?:[/?#]|$)/.test(value);
  const url = new URL(!explicit || hostWithPort ? `https://${value}` : value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) {
    throw new Error('只接受不含账号密码的 HTTP 或 HTTPS 网址。');
  }
  return url;
}

export function createEditor({ getEntries, getFolderId, changeEntries, getIcon, launchStatus }) {
  let ready;

  async function mount() {
    const editorDialog = await loadDialog(import.meta.url, 'editor');
    const byId = id => editorDialog.querySelector('#'+id);
    const address = byId('address');
    const nameInput = byId('name');
    const editorStatus = byId('editor-status');
    let editing;
    let destinationFolder;
    let initialAddress = '';
    let initialName = '';
    let confirmingClose = false;
    const isDirty = () => address.value.trim() !== initialAddress.trim() || nameInput.value.trim() !== initialName.trim();

    async function requestClose() {
      if (byId('save').disabled || confirmingClose) return;
      if (!isDirty()) {
        editorDialog.close();
        return;
      }
      confirmingClose = true;
      try {
        if (await askAction({
          title: '放弃未保存的修改？',
          message: '关闭后，刚填写的内容不会保存。',
          accept: '放弃修改',
          destructive: true
        })) {
          editorDialog.close();
        }
      } finally {
        confirmingClose = false;
      }
    }

    byId('editor').onsubmit = async event => {
      event.preventDefault();
      if (byId('save').disabled) return;
      const id = editing;
      let url;
      try {
        url = parseAddress(address.value);
      } catch {
        editorStatus.textContent = '请输入有效的 HTTP 或 HTTPS 网址，且不要包含账号密码。';
        address.focus();
        return;
      }
      const entry = { id: id ?? crypto.randomUUID(), name: nameInput.value.trim() || url.hostname, url: url.href };
      const old = getEntries().find(item => item.id === id);
      const needsIcon = !old || new URL(old.url).origin !== url.origin;
      // Chrome requires asking for permission before leaving the submit gesture.
      const iconAccess = needsIcon ? requestIconAccess().catch(() => false) : undefined;
      byId('save').disabled = true;
      try {
        editorStatus.textContent = '';
        await changeEntries(list => {
          if (!id) {
            if (!destinationFolder) return [...list, entry];
            if (!list.some(item => item.id === destinationFolder && item.folder)) {
              throw new Error('目标文件夹已不存在，请返回启动台后重试。');
            }
            return [...list, { ...entry, folderId: destinationFolder }];
          }
          if (!list.some(item => item.id === id)) throw new Error('这个入口已在另一个标签页删除。');
          return list.map(item => item.id === id ? { ...item, ...entry } : item);
        }, old && new URL(old.url).origin);
        editorDialog.close();
        if (id) launchStatus.textContent ||= '修改已保存。';
        else launchStatus.textContent = '网站已添加。';
      } catch (error) {
        editorStatus.textContent = `未保存：${error.message || '请重试。'}`;
        return;
      } finally {
        byId('save').disabled = false;
      }
      if (iconAccess) {
        try {
          await getIcon(entry, iconAccess, true);
        } catch {
          launchStatus.textContent = '网址已保存，但未能获取图标。可右键点按该图标重试。';
        }
      }
    };
    bindBackdropClose(editorDialog, requestClose);
    editorDialog.addEventListener('cancel', event => {
      event.preventDefault();
      requestClose();
    });

    function openEditor(entry, parent) {
      editing = entry?.id;
      destinationFolder = parent;
      initialAddress = entry?.url ?? '';
      initialName = entry?.name ?? '';
      address.value = initialAddress;
      nameInput.value = initialName;
      const folder = getEntries().find(item => item.id === parent && item.folder);
      byId('editor-heading').textContent = entry ? '编辑图标' : folder ? `添加图标到「${folder.name}」` : '添加图标';
      byId('save').textContent = entry ? '保存修改' : '添加图标';
      editorStatus.textContent = '';
      editorDialog.showModal();
      address.focus();
    }
    return openEditor;
  }

  return async (entry, parent = getFolderId()) => {
    ready ??= mount().catch(error => { ready = undefined; throw error; });
    const open = await ready;
    open(entry, parent);
  };
}
