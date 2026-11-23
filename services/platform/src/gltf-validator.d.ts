declare module 'gltf-validator' {
  const validator: {
    version(): string;
    validateBytes(bytes: Uint8Array, options?: {
      uri?: string;
      maxIssues?: number;
      externalResourceFunction?: (uri: string) => Promise<Uint8Array>;
    }): Promise<unknown>;
  };
  export default validator;
}
