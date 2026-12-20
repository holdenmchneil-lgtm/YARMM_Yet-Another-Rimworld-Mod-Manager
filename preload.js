'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Every main-process handler returns { data } or { error }; unwrap here so the UI can use try/catch.
async function call(channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (res && res.error) throw new Error(res.error);
  return res ? res.data : undefined;
}

contextBridge.exposeInMainWorld('api', {
  call,
  onLog: (fn) => ipcRenderer.on('dl:log', (_e, line) => fn(line)),
});
