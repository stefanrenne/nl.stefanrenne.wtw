/** eBUS byte stuffing: 0xA9 → A9 00, 0xAA (SYN) → A9 01. Unescaping lives in the telegram tokenizer. */

export const SYN = 0xaa;
export const ESC = 0xa9;

export const escape = (bytes: readonly number[]): number[] =>
  bytes.flatMap((b) => (b === ESC ? [ESC, 0x00] : b === SYN ? [ESC, 0x01] : [b]));

export const hex = (b: number): string => b.toString(16).padStart(2, '0').toUpperCase();
export const hexs = (bytes: readonly number[]): string => bytes.map(hex).join(' ');
