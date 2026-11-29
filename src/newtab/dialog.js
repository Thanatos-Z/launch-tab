export async function loadDialog(moduleURL, name) {
  const htmlUrl = new URL(name + '.html', moduleURL);
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = new URL(name + '.css', moduleURL);
  const cssReady = new Promise((resolve, reject) => {
    stylesheet.onload = resolve;
    stylesheet.onerror = () => {
      stylesheet.remove();
      reject(new Error('未能加载界面样式，请重试。'));
    };
    document.head.append(stylesheet);
  });
  let html;
  try {
    const [response] = await Promise.all([fetch(htmlUrl), cssReady]);
    if (!response.ok) throw new Error('未能打开界面，请重试。');
    html = await response.text();
  } catch (error) {
    stylesheet.remove();
    throw error;
  }
  const template = document.createElement('template');
  // This source is a bundled extension file, never user-provided HTML.
  template.innerHTML = html;
  const dialog = template.content.querySelector('dialog');
  document.body.append(dialog);
  return dialog;
}

export function bindBackdropClose(dialog, onRequestClose = () => dialog.close()) {
  const isOutside = event => {
    if (event.target !== dialog) return false;
    const rect = dialog.getBoundingClientRect();
    return event.clientX < rect.left || event.clientX > rect.right
      || event.clientY < rect.top || event.clientY > rect.bottom;
  };
  let startedOutside = false;
  dialog.addEventListener('pointerdown', event => {
    startedOutside = event.button === 0 && isOutside(event);
  });
  dialog.addEventListener('click', event => {
    const outside = startedOutside && isOutside(event);
    startedOutside = false;
    if (outside) onRequestClose();
  });
}

let actionDialog;

export async function askAction({ title, message = '', accept, icon, destructive = false }) {
  actionDialog ??= loadDialog(import.meta.url, 'action-dialog').catch(error => {
    actionDialog = undefined;
    throw error;
  });
  const dialog = await actionDialog;
  if (dialog.open) return null;
  const heading = dialog.querySelector('#action-title');
  const description = dialog.querySelector('#action-message');
  const submit = dialog.querySelector('#action-submit');
  dialog.querySelector('#action-cancel').onclick = () => dialog.close('cancel');
  const preview = dialog.querySelector('#action-preview');
  preview.replaceChildren(...(icon ? [icon.cloneNode(true)] : []));
  preview.hidden = !icon;
  heading.textContent = title;
  description.textContent = message;
  description.hidden = !message;
  if (message) dialog.setAttribute('aria-describedby', description.id);
  else dialog.removeAttribute('aria-describedby');
  submit.textContent = accept;
  submit.classList.toggle('destructive', destructive);
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'accept');
    }, { once: true });
  });
}
