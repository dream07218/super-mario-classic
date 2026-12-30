const { app, BrowserWindow, Menu, screen, shell } = require('electron');
const path = require('path');

app.setName('Super Mario Classic');

let win = null;

function createWindow() {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const height = Math.min(860, Math.max(640, Math.floor(area.height * 0.84)));
  // 画布 256×240（约 1.067:1），窗口按画布比例收敛，减少两侧黑边
  const width = Math.min(1280, Math.max(760, Math.floor((height - 108) * (256 / 240) + 64)));

  win = new BrowserWindow({
    width,
    height,
    minWidth: 720,
    minHeight: 540,
    title: '超级马里奥 · 经典版',
    icon: path.join(__dirname, 'icon.ico'),
    backgroundColor: '#0b1026',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  Menu.setApplicationMenu(null);
  win.on('page-title-updated', (event) => event.preventDefault());
  win.loadFile(path.join(__dirname, 'index.html'));

  win.once('ready-to-show', () => {
    win.show();
    win.focus();
  });

  // 站内只有单页游戏，禁止打开新窗口与跳转外部页面；如遇外链交给系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });

  // F11 / Alt+Enter 切换全屏，不干扰游戏内按键
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11' || (input.key === 'Enter' && input.alt)) {
      win.setFullScreen(!win.isFullScreen());
      event.preventDefault();
    }
  });

  win.on('closed', () => {
    win = null;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(() => {
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
