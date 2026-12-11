// pdfjs-dist har ingen typer for arbeideren. src/domain/pdf.ts laster den som modul og gir den videre til pdf.js.
declare module 'pdfjs-dist/legacy/build/pdf.worker.mjs' {
  export const WorkerMessageHandler: unknown;
}
