import { IPC, type MoveBounds, type PetApi, type PetCommand } from '@xpet/contracts';

export type { PetApi, PetCommand, MoveBounds };

/** 主进程注册 handler / 渲染端调用前，可以用它防止拼错通道名。 */
export const ALL_CHANNELS = [...IPC.send, ...IPC.invoke, ...IPC.on] as const;

export const CHANNEL_COUNTS = {
  send: IPC.send.length,
  invoke: IPC.invoke.length,
  on: IPC.on.length,
} as const;

export const isKnownChannel = (channel: string): boolean =>
  (ALL_CHANNELS as readonly string[]).includes(channel);
