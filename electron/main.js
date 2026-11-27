const { app, BrowserWindow, ipcMain, screen, desktopCapturer, nativeImage, globalShortcut } = require('electron');
const path = require('path');
const http = require('http');
const fs = require('fs');
const { spawn } = require('child_process');

let whisperProcess = null;

function startWhisperDaemon() {
  const rootDir = path.join(__dirname, '..');
  const scriptPath = path.join(rootDir, 'scripts', 'whisper_server.py');
  if (fs.existsSync(scriptPath)) {
    try {
      whisperProcess = spawn('py', ['-3.12', '-u', scriptPath], {
        cwd: rootDir,
        stdio: 'ignore',
        windowsHide: true
      });
      console.log('[Electron] Background Faster-Whisper daemon spawned (PID:', whisperProcess.pid, ')');
      whisperProcess.on('error', (err) => {
        console.warn('[Electron] Faster-Whisper daemon spawn error:', err.message);
      });
    } catch (e) {
      console.warn('[Electron] Could not launch Faster-Whisper daemon:', e.message);
    }
  }
}

let mainWindow = null;

// Screen-capture protection state (defaults to false or configured via env/CLI)
let isContentProtectionEnabled = process.env.PROTECT_SCREEN === 'true' || process.argv.includes('--protect-screen');

// Set dedicated user data directory to avoid cache lock issues
try {
  const tempUserData = path.join(app.getPath('temp'), 'echocopilot-electron-data');
  app.setPath('userData', tempUserData);
} catch {}

// Command line switches for audio capture & reliable GPU compositing
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

/**
 * Checks if the local Next.js server is ready
 */
function checkServerReady(url, maxRetries = 60, interval = 500) {
  return new Promise((resolve) => {
    let retries = 0;
    const check = () => {
      http.get(url, (res) => {
        if (res.statusCode >= 200 && res.statusCode < 400) {
          resolve(true);
        } else {
          retry();
        }
      }).on('error', () => {
        retry();
      });
    };

    const retry = () => {
      retries++;
      if (retries >= maxRetries) {
        // Resolve anyway so Electron can attempt load and auto-retry
        resolve(false);
      } else {
        setTimeout(check, interval);
      }
    };

    check();
  });
}

function createWindow() {
  const primaryDisplay = screen.getPrimaryDisplay();
  const { x: dispX, y: dispY, width: screenWidth, height: screenHeight } = primaryDisplay.workArea;

  // Start in Collapsed State (Option 1): small circular icon (72x72) floating on screen
  const defaultWidth = 72;
  const defaultHeight = 72;
  const initialX = Math.max(dispX + 10, dispX + screenWidth - 100);
  const initialY = Math.max(dispY + 10, dispY + 100);

  lastCollapsedPosition = { x: initialX, y: initialY };
  lastExpandedPosition = {
    x: Math.max(dispX + 20, Math.round(dispX + (screenWidth - 940) / 2)),
    y: Math.max(dispY + 20, Math.round(dispY + (screenHeight - 460) / 2))
  };

  mainWindow = new BrowserWindow({
    width: defaultWidth,
    height: defaultHeight,
    x: initialX,
    y: initialY,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    alwaysOnTop: true,
    resizable: true,
    skipTaskbar: false,
    show: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false // Keep STT & audio pipeline active in background
    }
  });

  // Make the floating window stay genuinely on top of Google Meet, Zoom, and other apps
  mainWindow.setAlwaysOnTop(true, 'screen-saver');
  mainWindow.show();
  mainWindow.focus();

  // Keep native window surface alpha at 1.0 so text and controls remain crisp,
  // while CSS dark glass rgba(10, 14, 23, alpha) provides true desktop see-through transparency
  mainWindow.setOpacity(1.0);

  // Screen-capture protection: applied specifically to the EchoCopilot window
  if (typeof mainWindow.setContentProtection === 'function') {
    try {
      mainWindow.setContentProtection(isContentProtectionEnabled);
      console.log(`[Electron] mainWindow initial setContentProtection(${isContentProtectionEnabled}) applied`);
    } catch (err) {
      console.warn('[Electron] setContentProtection not supported or failed on initial window setup:', err.message);
    }
  }

  // Auto-grant permissions for microphone and display capture
  const ses = mainWindow.webContents.session;
  ses.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(true);
  });

  if (ses.setPermissionCheckHandler) {
    ses.setPermissionCheckHandler(() => true);
  }

  if (ses.setDevicePermissionHandler) {
    ses.setDevicePermissionHandler(() => true);
  }

  // Handle getDisplayMedia requests for tab/device audio capture inside Electron
  if (ses.setDisplayMediaRequestHandler) {
    ses.setDisplayMediaRequestHandler((request, callback) => {
      desktopCapturer.getSources({ types: ['screen', 'window'] })
        .then((sources) => {
          if (sources && sources.length > 0) {
            callback({ video: sources[0], audio: 'loopback' });
          } else {
            callback(null);
          }
        })
        .catch((err) => {
          console.warn('[Electron] desktopCapturer error:', err);
          callback(null);
        });
    });
  }

  const startUrl = process.env.ELECTRON_START_URL || 'http://localhost:3000/floating';

  // Load URL immediately
  console.log(`[Electron] Loading ${startUrl}...`);
  mainWindow.loadURL(startUrl);

  // If initial load fails because Next.js is still compiling, auto-retry smoothly
  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
    console.log(`[Electron] did-fail-load (${errorDescription}). Retrying in 1s...`);
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadURL(startUrl);
      }
    }, 1000);
  });

  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    console.log(`[Renderer] ${message}`);
  });

  mainWindow.webContents.on('did-finish-load', () => {
    console.log('[Electron] mainWindow did-finish-load fired');
    mainWindow.webContents.insertCSS(`
      html, body {
        background: transparent !important;
        background-color: transparent !important;
        overflow: hidden !important;
      }
    `);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
      mainWindow.setAlwaysOnTop(true, 'screen-saver');
    }
  });

  mainWindow.on('close', (e) => {
    console.log('[Electron] mainWindow "close" event fired');
  });

  mainWindow.on('closed', () => {
    console.log('[Electron] mainWindow "closed" event fired');
    mainWindow = null;
  });
}

// -------------------------------------------------------------
// Native Desktop Window IPC Handlers
// -------------------------------------------------------------
function getTargetWin(event) {
  return (event && event.sender ? BrowserWindow.fromWebContents(event.sender) : null) || mainWindow;
}

ipcMain.on('set-opacity', (event, opacity) => {
  const win = getTargetWin(event);
  if (win && !win.isDestroyed()) {
    const clamped = Math.max(0.15, Math.min(1.0, Number(opacity)));
    win.setOpacity(clamped);
  }
});

ipcMain.on('set-always-on-top', (event, flag) => {
  const win = getTargetWin(event);
  if (win && !win.isDestroyed()) {
    win.setAlwaysOnTop(Boolean(flag), 'screen-saver');
  }
});

// Configurable screen-capture protection for the EchoCopilot window
ipcMain.handle('set-content-protection', (event, enable) => {
  const win = getTargetWin(event);
  if (!win || win.isDestroyed()) {
    return { success: false, error: 'Target window not available', enabled: false, supported: false };
  }
  if (typeof win.setContentProtection !== 'function') {
    return {
      success: false,
      error: 'setContentProtection is not supported on this platform or Electron build',
      enabled: false,
      supported: false
    };
  }
  try {
    const boolVal = Boolean(enable);
    win.setContentProtection(boolVal);
    isContentProtectionEnabled = boolVal;
    console.log(`[Electron] setContentProtection updated to: ${isContentProtectionEnabled}`);
    return {
      success: true,
      enabled: isContentProtectionEnabled,
      supported: true,
      disclaimer: 'Protected via OS display affinity (Windows WDA_EXCLUDEFROMCAPTURE / macOS NSWindowSharingNone). Standard screen shares (Zoom, Meet, Teams) cannot capture this window, but hardware capture cards or specialized mirror drivers may bypass OS affinity.'
    };
  } catch (err) {
    console.error('[Electron] Error executing setContentProtection:', err);
    return { success: false, error: err.message, enabled: isContentProtectionEnabled, supported: false };
  }
});

ipcMain.handle('get-content-protection', (event) => {
  const win = getTargetWin(event);
  const supported = Boolean(win && !win.isDestroyed() && typeof win.setContentProtection === 'function');
  return {
    supported,
    enabled: isContentProtectionEnabled,
    platform: process.platform,
    disclaimer: 'Protected via OS display affinity. Note that specialized capture tools or hardware devices may bypass OS display affinity.'
  };
});

// Enumerate displays for Read Screen multi-display selection
ipcMain.handle('get-displays', () => {
  try {
    const primary = screen.getPrimaryDisplay();
    const displays = screen.getAllDisplays();
    return displays.map((d, idx) => ({
      id: String(d.id),
      label: d.label ? `${d.label} (${d.size.width}x${d.size.height})` : `Display ${idx + 1} (${d.size.width}x${d.size.height})`,
      bounds: d.bounds,
      scaleFactor: d.scaleFactor || 1,
      isPrimary: d.id === primary.id
    }));
  } catch (err) {
    console.error('[Electron] Error enumerating displays:', err);
    return [];
  }
});

// Helper: capture targetDisplay (optionally cropped to logical `region` within display bounds) in memory
async function captureDisplayInMemory(win, targetDisplay, displayIndex, region) {
  const startedAt = Date.now();
  const scaleFactor = targetDisplay.scaleFactor || 1;
  const maxW = 3840;
  const maxH = 2160;
  const rawW = Math.round((targetDisplay.size?.width || targetDisplay.bounds.width) * scaleFactor);
  const rawH = Math.round((targetDisplay.size?.height || targetDisplay.bounds.height) * scaleFactor);
  const scaleDown = Math.min(1, maxW / Math.max(1, rawW), maxH / Math.max(1, rawH));
  const thumbW = Math.max(1, Math.round(rawW * scaleDown));
  const thumbH = Math.max(1, Math.round(rawH * scaleDown));

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: thumbW, height: thumbH }
  });

  if (!sources || sources.length === 0) {
    return {
      success: false,
      error: 'No screen sources returned by OS capture API. Check OS screen recording permissions.'
    };
  }

  let source = sources.find((s) => String(s.display_id) === String(targetDisplay.id));
  if (!source) {
    source = sources[displayIndex] || sources[0];
  }

  if (!source || !source.thumbnail || source.thumbnail.isEmpty()) {
    return {
      success: false,
      error: 'Screen capture returned an empty frame. Check OS screen recording permissions.'
    };
  }

  let capturedImage = source.thumbnail;
  const imgSize = capturedImage.getSize();
  let overlayExcludedMethod = isContentProtectionEnabled ? 'os_content_protection' : 'none';

  // When Screen-Capture Privacy is OFF, mask out the EchoCopilot window bounds in memory
  // without altering HUD visibility, opacity, or setContentProtection state.
  if (!isContentProtectionEnabled && win && !win.isDestroyed() && win.isVisible()) {
    const winBounds = win.getBounds();
    const dispBounds = targetDisplay.bounds;

    const ix1 = Math.max(winBounds.x, dispBounds.x);
    const iy1 = Math.max(winBounds.y, dispBounds.y);
    const ix2 = Math.min(winBounds.x + winBounds.width, dispBounds.x + dispBounds.width);
    const iy2 = Math.min(winBounds.y + winBounds.height, dispBounds.y + dispBounds.height);

    if (ix2 > ix1 && iy2 > iy1 && dispBounds.width > 0 && dispBounds.height > 0) {
      const scaleX = imgSize.width / dispBounds.width;
      const scaleY = imgSize.height / dispBounds.height;
      const px1 = Math.max(0, Math.floor((ix1 - dispBounds.x) * scaleX));
      const py1 = Math.max(0, Math.floor((iy1 - dispBounds.y) * scaleY));
      const px2 = Math.min(imgSize.width, Math.ceil((ix2 - dispBounds.x) * scaleX));
      const py2 = Math.min(imgSize.height, Math.ceil((iy2 - dispBounds.y) * scaleY));

      const bitmap = capturedImage.toBitmap();
      if (bitmap && bitmap.length === imgSize.width * imgSize.height * 4) {
        const masked = Buffer.from(bitmap);
        for (let y = py1; y < py2; y++) {
          const rowOffset = y * imgSize.width * 4;
          for (let x = px1; x < px2; x++) {
            const idx = rowOffset + x * 4;
            masked[idx] = 20;     // B
            masked[idx + 1] = 20; // G
            masked[idx + 2] = 24; // R
            masked[idx + 3] = 255; // A
          }
        }
        capturedImage = nativeImage.createFromBitmap(masked, {
          width: imgSize.width,
          height: imgSize.height
        });
        overlayExcludedMethod = 'in_memory_bounds_mask';
      }
    }
  }

  // Crop strictly to user-selected region in pixel coordinates if supplied (DPI-independent via viewport dimensions)
  if (region && region.width > 0 && region.height > 0 && targetDisplay.bounds.width > 0 && targetDisplay.bounds.height > 0) {
    const refW = region.viewportW && region.viewportW > 0 ? region.viewportW : targetDisplay.bounds.width;
    const refH = region.viewportH && region.viewportH > 0 ? region.viewportH : targetDisplay.bounds.height;
    const scaleX = imgSize.width / refW;
    const scaleY = imgSize.height / refH;
    const cropX = Math.max(0, Math.min(imgSize.width - 1, Math.floor(region.x * scaleX)));
    const cropY = Math.max(0, Math.min(imgSize.height - 1, Math.floor(region.y * scaleY)));
    const cropW = Math.max(1, Math.min(imgSize.width - cropX, Math.round(region.width * scaleX)));
    const cropH = Math.max(1, Math.min(imgSize.height - cropY, Math.round(region.height * scaleY)));
    capturedImage = capturedImage.crop({ x: cropX, y: cropY, width: cropW, height: cropH });
  }

  let finalSize = capturedImage.getSize();
  // Upscale small-text regions 2x cleanly so small IDE/web fonts read accurately in local OCR
  if (region && finalSize.width > 0 && finalSize.width < 1600 && finalSize.height > 0 && finalSize.height < 950) {
    try {
      capturedImage = capturedImage.resize({
        width: finalSize.width * 2,
        height: finalSize.height * 2,
        quality: 'best'
      });
      finalSize = capturedImage.getSize();
    } catch {}
  }

  const pngBuffer = capturedImage.toPNG();
  const imageBase64 = pngBuffer.toString('base64');
  const captureTimeMs = Date.now() - startedAt;

  return {
    success: true,
    cancelled: false,
    imageBase64,
    mimeType: 'image/png',
    width: finalSize.width,
    height: finalSize.height,
    region: region || undefined,
    displayId: String(targetDisplay.id),
    displayName: targetDisplay.label || source.name || `Display ${displayIndex + 1}`,
    overlayExcludedMethod,
    captureTimeMs
  };
}

let activeRegionSelectorWin = null;

function buildRegionSelectorHtml() {
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0; padding: 0; width: 100vw; height: 100vh;
    /* Keep minimal alpha (0.01) for reliable mouse hit-testing without dimming the screen */
    overflow: hidden; background: rgba(0, 0, 0, 0.01);
    cursor: crosshair; user-select: none; -webkit-user-select: none;
    font-family: system-ui, -apple-system, sans-serif;
  }
  #banner {
    position: fixed; top: 16px; left: 50%; transform: translateX(-50%);
    background: rgba(10, 14, 24, 0.88); color: #e2e8f0;
    border: 1px solid rgba(99, 102, 241, 0.55); border-radius: 999px;
    padding: 5px 12px; font-size: 11.5px; font-weight: 600;
    box-shadow: 0 6px 18px rgba(0,0,0,0.35);
    display: flex; align-items: center; gap: 10px; z-index: 20;
  }
  #cancelBtn {
    background: rgba(244, 63, 94, 0.25); color: #fecdd3;
    border: 1px solid rgba(244, 63, 94, 0.5); border-radius: 999px;
    padding: 2px 10px; font-size: 11px; font-weight: 700; cursor: pointer;
  }
  #cancelBtn:hover { background: rgba(244, 63, 94, 0.4); }
  #box {
    position: fixed; display: none;
    border: 2px solid #38bdf8;
    background: rgba(56, 189, 248, 0.04);
    pointer-events: none; z-index: 10;
  }
  #dims {
    position: fixed; display: none;
    background: rgba(15, 23, 42, 0.94); color: #7dd3fc;
    border: 1px solid rgba(56, 189, 248, 0.5); border-radius: 4px;
    padding: 2px 6px; font-size: 11px; font-family: monospace; font-weight: 700;
    pointer-events: none; z-index: 15;
  }
</style>
</head>
<body>
  <div id="banner">
    <span id="msg">Drag to select capture area &bull; Release to capture &bull; Esc to cancel</span>
    <button id="cancelBtn" type="button">Cancel (Esc)</button>
  </div>
  <div id="box"></div>
  <div id="dims"></div>
  <script>
    (function () {
      var dragging = false, sx = 0, sy = 0, cx = 0, cy = 0;
      var box = document.getElementById('box');
      var dims = document.getElementById('dims');
      var msg = document.getElementById('msg');
      var cancelBtn = document.getElementById('cancelBtn');

      function doCancel() {
        dragging = false;
        if (window.selectorAPI) window.selectorAPI.cancel();
      }

      cancelBtn.addEventListener('mousedown', function (e) { e.stopPropagation(); });
      cancelBtn.addEventListener('click', function (e) { e.stopPropagation(); doCancel(); });

      function updateBox() {
        var x = Math.min(sx, cx), y = Math.min(sy, cy);
        var w = Math.abs(cx - sx), h = Math.abs(cy - sy);
        box.style.left = x + 'px'; box.style.top = y + 'px';
        box.style.width = w + 'px'; box.style.height = h + 'px';
        dims.textContent = Math.round(w) + ' x ' + Math.round(h) + ' px';
        dims.style.left = Math.min(window.innerWidth - 110, Math.max(6, x)) + 'px';
        dims.style.top = (y > 28 ? y - 24 : y + h + 6) + 'px';
      }

      window.addEventListener('mousedown', function (e) {
        if (e.button === 2) {
          doCancel();
          return;
        }
        if (e.button !== 0) return;
        dragging = true;
        sx = cx = e.clientX; sy = cy = e.clientY;
        box.style.display = 'block';
        dims.style.display = 'block';
        updateBox();
      });

      window.addEventListener('mousemove', function (e) {
        if (!dragging) return;
        cx = e.clientX; cy = e.clientY;
        updateBox();
      });

      window.addEventListener('mouseup', function (e) {
        if (!dragging) return;
        dragging = false;
        cx = e.clientX; cy = e.clientY;
        var x = Math.round(Math.min(sx, cx));
        var y = Math.round(Math.min(sy, cy));
        var w = Math.round(Math.abs(cx - sx));
        var h = Math.round(Math.abs(cy - sy));
        if (w < 12 || h < 12) {
          box.style.display = 'none';
          dims.style.display = 'none';
          msg.textContent = 'Selection too small (min 12x12 px). Drag again or press Esc to cancel.';
          return;
        }
        if (window.selectorAPI) {
          window.selectorAPI.complete({
            x: x,
            y: y,
            width: w,
            height: h,
            viewportW: window.innerWidth,
            viewportH: window.innerHeight
          });
        }
      });

      window.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
          doCancel();
        }
      });

      window.addEventListener('contextmenu', function (e) {
        e.preventDefault();
        doCancel();
      });
    })();
  </script>
</body>
</html>`;
}

// Single in-memory screenshot capture for Read Screen (optionally cropped to region)
ipcMain.handle('capture-display', async (event, arg) => {
  const win = getTargetWin(event);
  try {
    const displays = screen.getAllDisplays();
    const defaultDisplay = (win && !win.isDestroyed())
      ? screen.getDisplayMatching(win.getBounds())
      : screen.getPrimaryDisplay();

    const requestedId = arg && arg.displayId ? String(arg.displayId) : String(defaultDisplay.id);
    let displayIndex = displays.findIndex((d) => String(d.id) === requestedId);
    if (displayIndex === -1) {
      displayIndex = displays.findIndex((d) => d.id === defaultDisplay.id);
      if (displayIndex === -1) displayIndex = 0;
    }

    const targetDisplay = displays[displayIndex] || defaultDisplay;
    return await captureDisplayInMemory(win, targetDisplay, displayIndex, arg?.region);
  } catch (err) {
    console.error('[Electron] capture-display failed:', err);
    return {
      success: false,
      error: err?.message || 'Screen capture failed.'
    };
  }
});

// Interactive region-selection capture for Read Screen (Capture Area workflow)
ipcMain.handle('capture-region', async (event, arg) => {
  const win = getTargetWin(event);
  const wasVisible = Boolean(win && !win.isDestroyed() && win.isVisible());

  const restoreMainWin = () => {
    if (wasVisible && win && !win.isDestroyed()) {
      try {
        if (typeof win.setContentProtection === 'function') {
          win.setContentProtection(isContentProtectionEnabled);
        }
        win.show();
        win.setAlwaysOnTop(true, 'screen-saver');
        win.focus();
      } catch {}
    }
  };

  try {
    if (activeRegionSelectorWin && !activeRegionSelectorWin.isDestroyed()) {
      try { activeRegionSelectorWin.destroy(); } catch {}
      activeRegionSelectorWin = null;
    }

    const displays = screen.getAllDisplays();
    const defaultDisplay = (win && !win.isDestroyed())
      ? screen.getDisplayMatching(win.getBounds())
      : screen.getPrimaryDisplay();

    const requestedId = arg && arg.displayId ? String(arg.displayId) : String(defaultDisplay.id);
    let displayIndex = displays.findIndex((d) => String(d.id) === requestedId);
    if (displayIndex === -1) {
      displayIndex = displays.findIndex((d) => d.id === defaultDisplay.id);
      if (displayIndex === -1) displayIndex = 0;
    }
    const targetDisplay = displays[displayIndex] || defaultDisplay;
    const b = targetDisplay.bounds;

    // Temporarily hide HUD window during the brief region drag so user can select anywhere freely
    if (wasVisible && win && !win.isDestroyed()) {
      try { win.hide(); } catch {}
    }

    const selection = await new Promise((resolve) => {
      let settled = false;
      let selectorWin = null;

      const cleanupListeners = () => {
        try { globalShortcut.unregister('Escape'); } catch {}
        ipcMain.removeListener('selector-complete', onComplete);
        ipcMain.removeListener('selector-cancel', onCancel);
        if (activeRegionSelectorWin === selectorWin) {
          activeRegionSelectorWin = null;
        }
        if (selectorWin && !selectorWin.isDestroyed()) {
          try { selectorWin.destroy(); } catch {}
        }
      };

      const finish = (val) => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        resolve(val);
      };

      selectorWin = new BrowserWindow({
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        hasShadow: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        resizable: false,
        movable: false,
        focusable: true,
        fullscreenable: false,
        webPreferences: {
          preload: path.join(__dirname, 'selectorPreload.js'),
          contextIsolation: true,
          nodeIntegration: false
        }
      });

      activeRegionSelectorWin = selectorWin;
      selectorWin.setAlwaysOnTop(true, 'screen-saver');
      // Exclude the temporary selection overlay from OS/Zoom/Meet screen shares via display affinity
      if (typeof selectorWin.setContentProtection === 'function') {
        try { selectorWin.setContentProtection(true); } catch {}
      }

      const onComplete = (ev, region) => {
        if (!selectorWin || selectorWin.isDestroyed() || ev.sender !== selectorWin.webContents) return;
        finish({ cancelled: false, region });
      };

      const onCancel = (ev) => {
        if (!selectorWin || selectorWin.isDestroyed() || ev.sender !== selectorWin.webContents) return;
        finish({ cancelled: true });
      };

      ipcMain.on('selector-complete', onComplete);
      ipcMain.on('selector-cancel', onCancel);

      // Catch Escape both inside selector webContents and globally while selector overlay is open
      try {
        globalShortcut.register('Escape', () => {
          finish({ cancelled: true });
        });
      } catch {}

      selectorWin.webContents.on('before-input-event', (_ev, input) => {
        if (input.key === 'Escape' || input.code === 'Escape') {
          finish({ cancelled: true });
        }
      });

      selectorWin.on('closed', () => {
        finish({ cancelled: true });
      });

      const htmlUrl = 'data:text/html;charset=utf-8,' + encodeURIComponent(buildRegionSelectorHtml());
      selectorWin.loadURL(htmlUrl);
      selectorWin.once('ready-to-show', () => {
        if (selectorWin && !selectorWin.isDestroyed()) {
          if (typeof selectorWin.setContentProtection === 'function') {
            try { selectorWin.setContentProtection(true); } catch {}
          }
          selectorWin.show();
          selectorWin.focus();
        }
      });
    });

    if (!selection || selection.cancelled || !selection.region) {
      restoreMainWin();
      return { success: true, cancelled: true };
    }

    // Allow compositor 80ms to remove selection overlay cleanly BEFORE capturing screen
    await new Promise((r) => setTimeout(r, 80));
    const captureResult = await captureDisplayInMemory(win, targetDisplay, displayIndex, selection.region);
    restoreMainWin();
    return captureResult;
  } catch (err) {
    console.error('[Electron] capture-region failed:', err);
    restoreMainWin();
    return {
      success: false,
      cancelled: false,
      error: err?.message || 'Region selection capture failed.'
    };
  }
});

ipcMain.on('minimize-window', (event) => {
  const win = getTargetWin(event);
  if (win && !win.isDestroyed()) {
    win.minimize();
  }
});

ipcMain.on('restore-window', (event) => {
  const win = getTargetWin(event);
  if (win && !win.isDestroyed()) {
    win.restore();
  }
});

ipcMain.on('maximize-window', (event) => {
  const win = getTargetWin(event);
  if (win && !win.isDestroyed()) {
    if (win.isMaximized()) {
      win.unmaximize();
    } else {
      win.maximize();
    }
  }
});

ipcMain.on('close-window', (event) => {
  console.log('[Electron] Received close-window IPC call!');
  const win = getTargetWin(event);
  if (win && !win.isDestroyed()) {
    win.close();
  }
});

ipcMain.on('set-window-size', (event, { width, height }) => {
  const win = getTargetWin(event);
  if (win && !win.isDestroyed()) {
    win.setSize(Math.round(width), Math.round(height));
  }
});

let lastExpandedPosition = null;
let lastCollapsedPosition = null;

ipcMain.on('expand-hud', (event, arg) => {
  console.log('[Electron] expand-hud received:', arg);
  const win = getTargetWin(event);
  if (win && !win.isDestroyed()) {
    const [currX, currY] = win.getPosition();
    const [w] = win.getSize();
    if (w <= 120) {
      lastCollapsedPosition = { x: currX, y: currY };
    }

    const width = (arg && typeof arg === 'object' && arg.width) ? Number(arg.width) : 940;
    const height = (arg && typeof arg === 'object' && arg.height) ? Number(arg.height) : 460;

    const display = screen.getDisplayMatching(win.getBounds());
    const { x: dispX, y: dispY, width: dispW, height: dispH } = display.workArea;
    const targetW = Math.round(width);
    const targetH = Math.round(height);

    let targetX = lastExpandedPosition ? lastExpandedPosition.x : Math.round(dispX + (dispW - targetW) / 2);
    let targetY = lastExpandedPosition ? lastExpandedPosition.y : Math.round(dispY + (dispH - targetH) / 2);

    // Keep expanded window within visible screen bounds
    if (targetX + targetW > dispX + dispW) {
      targetX = Math.max(dispX + 10, dispX + dispW - targetW - 20);
    }
    if (targetY + targetH > dispY + dispH) {
      targetY = Math.max(dispY + 10, dispY + dispH - targetH - 20);
    }
    win.setBounds({ x: targetX, y: targetY, width: targetW, height: targetH });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.show();
    win.focus();
  }
});

ipcMain.on('collapse-hud', (event, arg) => {
  console.log('[Electron] collapse-hud received:', arg);
  const win = getTargetWin(event);
  if (win && !win.isDestroyed()) {
    const [currX, currY] = win.getPosition();
    lastExpandedPosition = { x: currX, y: currY };

    const width = (arg && typeof arg === 'object' && arg.width) ? Number(arg.width) : 72;
    const height = (arg && typeof arg === 'object' && arg.height) ? Number(arg.height) : 72;

    const display = screen.getDisplayMatching(win.getBounds());
    const { x: dispX, y: dispY, width: dispW } = display.workArea;
    const iconX = lastCollapsedPosition ? lastCollapsedPosition.x : Math.max(dispX + 10, dispX + dispW - 90);
    const iconY = lastCollapsedPosition ? lastCollapsedPosition.y : Math.max(dispY + 10, 120);

    win.setBounds({ x: iconX, y: iconY, width: Math.round(width), height: Math.round(height) });
  }
});

ipcMain.on('move-window', (event, { deltaX, deltaY }) => {
  const win = getTargetWin(event);
  if (win && !win.isDestroyed()) {
    const [currentX, currentY] = win.getPosition();
    const newX = currentX + Math.round(deltaX);
    const newY = currentY + Math.round(deltaY);
    win.setPosition(newX, newY);

    const [w] = win.getSize();
    if (w <= 120) {
      lastCollapsedPosition = { x: newX, y: newY };
    } else {
      lastExpandedPosition = { x: newX, y: newY };
    }
  }
});

process.on('uncaughtException', (err) => {
  console.error('[Electron] uncaughtException:', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('[Electron] unhandledRejection:', reason);
});

app.on('before-quit', (e) => {
  console.log('[Electron] before-quit event');
});

app.on('will-quit', (e) => {
  console.log('[Electron] will-quit event');
  if (whisperProcess) {
    try { whisperProcess.kill(); } catch {}
    whisperProcess = null;
  }
});

// App lifecycle
app.whenReady().then(() => {
  console.log('[Electron] app.whenReady fired');
  startWhisperDaemon();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  console.log('[Electron] window-all-closed event');
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
