const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('selectorAPI', {
  complete: (region) => ipcRenderer.send('selector-complete', region),
  cancel: () => ipcRenderer.send('selector-cancel')
});

