import { Capacitor, registerPlugin } from '@capacitor/core';

export const isOwnerApp = import.meta.env.VITE_OWNER_APP === 'true';
export const isAndroidOwnerApp = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
export type DeviceAccess = { serverUrl: string; token: string };
interface OwnerAccessPlugin {
  get(): Promise<Partial<DeviceAccess>>;
  save(data: DeviceAccess): Promise<void>;
  clear(): Promise<void>;
}
export const OwnerAccess = registerPlugin<OwnerAccessPlugin>('OwnerAccess');

export function normalizeServerUrl(value: string): string {
  const url = new URL(value.trim());
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Informe somente o endereço HTTPS do servidor, sem caminho.');
  }
  return url.origin;
}
export const validDeviceToken = (value: unknown): value is string => typeof value === 'string' && /^bl_device_[A-Za-z0-9_-]{43}$/.test(value);
