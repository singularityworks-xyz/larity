import type { briefPdf } from "./brief-pdf";

export function renderBriefPdf(
  title: string,
  metadata: string,
  sections: Parameters<typeof briefPdf>[2]
) {
  return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
    const worker = new Worker(
      new URL("./brief-pdf.worker.ts", import.meta.url),
      { type: "module" }
    );
    worker.onmessage = ({
      data,
    }: {
      data: { pdf?: Uint8Array<ArrayBuffer>; error?: string };
    }) => {
      worker.terminate();
      if (data.pdf) {
        resolve(data.pdf);
      } else {
        reject(new Error(data.error ?? "PDF generation failed"));
      }
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(event.message));
    };
    worker.postMessage({ title, metadata, sections });
  });
}
