export class PluginInstallError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'PluginInstallError';
    this.code = code;
  }
}
