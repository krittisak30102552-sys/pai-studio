export const MAX_SCRIPT_FILE_BYTES = 1_000_000;

export function stripUtf8Bom(value: string): string {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}
