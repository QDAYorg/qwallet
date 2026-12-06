// Buffer is provided at runtime by polyfills.ts (the DeFi tracker's position providers use it). Typed loosely here:
// those files are type-checked strictly against Node types by the wallet root tsconfig.
declare global {
  const Buffer: any
  type Buffer = any
}
export {}
