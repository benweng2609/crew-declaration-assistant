declare module '@cornerstonejs/codec-openjpeg/decodewasmjs' {
  const factory: (opts: { locateFile: () => string }) => Promise<unknown>
  export default factory
}
