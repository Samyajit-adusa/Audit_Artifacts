declare module 'archiver' {
  import { Transform } from 'stream';

  interface ArchiverInstance extends Transform {
    file(filename: string, data?: { name?: string }): this;
    append(source: string | Buffer, data?: { name?: string }): this;
    pipe(destination: NodeJS.WritableStream): this;
    finalize(): Promise<void>;
    on(event: 'error' | string, listener: (...args: any[]) => void): this;
  }

  function archiver(format: string, options?: Record<string, unknown>): ArchiverInstance;

  export = archiver;
}
