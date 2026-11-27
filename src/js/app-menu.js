// 标题栏应用菜单；版本号直接读取当前 Tauri 程序，随构建自动递增。
export function initAppMenu() {
  const wrap = document.querySelector('.app-menu-wrap');
  const button = document.getElementById('app-menu-button');
  const menu = document.getElementById('app-menu');
  const about = document.getElementById('app-about');
  const dialog = document.getElementById('app-about-dialog');
  const version = document.getElementById('app-about-version');

  function closeMenu(restoreFocus = false) {
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (restoreFocus) button.focus();
  }

  function openMenu() {
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    about.focus();
  }

  // 菜单位于标题栏的 deep 拖拽区内，阻止鼠标事件被当作窗口拖动。
  for (const type of ['mousedown', 'dblclick']) {
    wrap.addEventListener(type, (event) => event.stopPropagation());
  }
  button.addEventListener('click', () => menu.hidden ? openMenu() : closeMenu(true));
  button.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      openMenu();
    }
  });
  document.addEventListener('pointerdown', (event) => {
    if (!wrap.contains(event.target)) closeMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (menu.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu(true);
    } else if (event.key === 'Tab') {
      closeMenu();
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      about.focus();
    }
  });
  window.addEventListener('blur', () => closeMenu());
  about.addEventListener('click', async () => {
    closeMenu();
    version.textContent = '正在读取版本号…';
    if (!dialog.open) dialog.showModal();
    try {
      const app = window.__TAURI__?.app;
      version.textContent = app ? `版本 ${await app.getVersion()}` : '浏览器预览（版本号请在桌面版查看）';
    } catch (error) {
      console.error('读取应用版本失败', error);
      version.textContent = '版本号读取失败，请重新打开关于窗口';
    }
  });
  dialog.addEventListener('close', () => button.focus());
}
