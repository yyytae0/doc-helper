import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Api } from '../shared/api'

const call = (name: string) => (...args: unknown[]) => ipcRenderer.invoke(name, ...args)
const listen = (name: string) => (fn: (value: unknown) => void) => {
  const handler = (_: unknown, value: unknown) => fn(value)
  ipcRenderer.on(name, handler)
  return () => ipcRenderer.removeListener(name, handler)
}
const calls = ['setup', 'chooseModelFolder', 'installModel', 'cancelInstall', 'removeModel', 'aiStatus', 'restartAi', 'openFile', 'openSaved', 'readSheet', 'closeFile', 'ask', 'answerToSheet', 'forgetChat', 'applyFixes', 'save', 'saveText', 'showSaved', 'cancelAi', 'copyText'] as const

contextBridge.exposeInMainWorld('api', {
  ...Object.fromEntries(calls.map((name) => [name, call(name)])),
  openDropped: (file: File) => ipcRenderer.invoke('openPath', webUtils.getPathForFile(file)),
  onAiStatus: listen('ai-status'),
  onInstallProgress: listen('install-progress'),
  onReading: listen('reading'),
  onChatText: listen('chat-text')
} as unknown as Api)
