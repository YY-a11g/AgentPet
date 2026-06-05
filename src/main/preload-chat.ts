// Preload script for pet chat windows.
// Exposes a minimal, safe API surface instead of full Node.js access.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('chatAPI', {
  onInit: (callback: (data: { petId: string; petName: string; petColor: string; petAvatar?: string }) => void) => {
    ipcRenderer.on('chat:init', (_event: any, data: any) => callback(data));
  },
  onResponse: (callback: (data: { text: string }) => void) => {
    ipcRenderer.on('chat:response', (_event: any, data: any) => callback(data));
  },
  onError: (callback: (data: { text: string }) => void) => {
    ipcRenderer.on('chat:error', (_event: any, data: any) => callback(data));
  },
  send: (petId: string, message: string) => {
    return ipcRenderer.invoke('chat:send', petId, message);
  },
  getHistory: (petId: string) => {
    return ipcRenderer.invoke('chat:history', petId);
  },
});
