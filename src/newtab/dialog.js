export async function loadDialog(moduleURL, name) {
  const url = new URL(name + '.html', moduleURL);
  const response = await fetch(url);
  if (!response.ok) throw new Error('未能打开界面，请重试。');
  const template = document.createElement('template');
  // This source is a bundled extension file, never user-provided HTML.
  template.innerHTML = await response.text();
  const dialog = template.content.querySelector('dialog');
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = new URL(name + '.css', moduleURL);
  await new Promise((resolve, reject) => {
    stylesheet.onload = resolve;
    stylesheet.onerror = () => {
      stylesheet.remove();
      reject(new Error('未能加载界面样式，请重试。'));
    };
    document.head.append(stylesheet);
  });
  document.body.append(dialog);
  return dialog;
}

let actionDialog;

export async function askAction({ title, message = '', accept, value, icon, destructive = false }) {
  actionDialog ??= loadDialog(import.meta.url, 'action-dialog').catch(error => {
    actionDialog = undefined;
    throw error;
  });
  const dialog = await actionDialog;
  if (dialog.open) return null;
  const heading = dialog.querySelector('#action-title');
  const description = dialog.querySelector('#action-message');
  const input = dialog.querySelector('#action-input');
  const submit = dialog.querySelector('#action-submit');
  dialog.querySelector('#action-cancel').onclick = () => dialog.close('cancel');
  const isInput = value !== undefined;
  const preview = dialog.querySelector('#action-preview');
  preview.replaceChildren(...(icon ? [icon.cloneNode(true)] : []));
  preview.hidden = !icon;
  heading.textContent = title;
  description.textContent = message;
  description.hidden = !message;
  if (message) dialog.setAttribute('aria-describedby', description.id);
  else dialog.removeAttribute('aria-describedby');
  input.parentElement.hidden = !isInput;
  input.disabled = !isInput;
  input.required = isInput;
  input.value = value ?? '';
  submit.textContent = accept;
  submit.classList.toggle('destructive', destructive);
  dialog.returnValue = '';
  dialog.showModal();
  if (isInput) {
    input.focus();
    input.select();
  }
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'accept' ? (isInput ? input.value.trim() : true) : null);
    }, { once: true });
  });
}
