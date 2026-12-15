const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("cashiActivation", {
  generate: deviceId => ipcRenderer.invoke("activation-generate", deviceId),
  copy: deviceId => ipcRenderer.invoke("activation-copy", deviceId),
});
