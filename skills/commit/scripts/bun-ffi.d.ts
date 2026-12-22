// Minimal declarations for the bun:ffi calls in private-files.ts (Windows only).
declare module "bun:ffi" {
  type FfiType = "ptr" | "u64" | "u32" | "i32";
  type FfiArgument = NodeJS.TypedArray | bigint | number | null;
  export function dlopen<Name extends string>(
    library: string,
    symbols: Record<Name, { args: readonly FfiType[]; returns: FfiType }>,
  ): {
    symbols: Record<Name, (...args: FfiArgument[]) => number | bigint>;
  };
  export function ptr(view: NodeJS.TypedArray): number;
  export const read: {
    u8(pointer: number, offset?: number): number;
    u16(pointer: number, offset?: number): number;
  };
}
