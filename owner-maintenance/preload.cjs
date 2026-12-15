const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("cashiOwner", {
  command: (action, values) => ipcRenderer.invoke("owner-command", action, values),
  savePublicTrust: url => ipcRenderer.invoke("owner-public-trust", "save", url),
  copyPublicTrust: url => ipcRenderer.invoke("owner-public-trust", "copy", url),
});
