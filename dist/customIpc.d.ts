/** Addon-owned channels only; vendor desktop APIs are left intact. */
import { BrowserWindow } from 'electron';
type NativeFrontendWindow = Pick<ReturnType<typeof BrowserWindow.getAllWindows>[number], 'isDestroyed' | 'webContents'>;
export type NativeFrontendWindows = () => NativeFrontendWindow[];
export declare function registerCustomModelHandlers(getNativeWindows?: NativeFrontendWindows): void;
export {};
//# sourceMappingURL=customIpc.d.ts.map