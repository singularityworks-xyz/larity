import { briefPdf } from "./brief-pdf";

self.onmessage = async ({
  data,
}: MessageEvent<{
  title: string;
  metadata: string;
  sections: Parameters<typeof briefPdf>[2];
}>) => {
  try {
    const pdf = Uint8Array.from(
      await briefPdf(data.title, data.metadata, data.sections)
    );
    self.postMessage({ pdf }, { transfer: [pdf.buffer] });
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : "PDF generation failed",
    });
  }
};
