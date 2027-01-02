import type { Content, TDocumentDefinitions } from "pdfmake/interfaces";
import type { briefSections } from "./meeting-brief";

export async function briefPdf(
  title: string,
  metadata: string,
  sections: ReturnType<typeof briefSections>
) {
  const [{ default: pdfMake }, { default: fonts }] = await Promise.all([
    import("pdfmake/build/pdfmake"),
    import("pdfmake/build/vfs_fonts"),
  ]);

  const content: Content[] = [
    { text: "MEETING BRIEF", style: "eyebrow", headlineLevel: 1 },
    { text: title, style: "title", headlineLevel: 1 },
    { text: metadata, style: "metadata", margin: [0, 0, 0, 4] },
  ];

  for (const { heading, items, prose } of sections) {
    content.push({ text: heading, style: "heading", headlineLevel: 1 });
    if (prose) {
      content.push({ text: items[0]?.label ?? "" });
      continue;
    }
    content.push({
      ul: items.map(({ label, detail, meta }) => ({
        margin: [0, 0, 0, 4],
        stack: [
          {
            text: [
              { text: label, bold: true },
              ...(meta ? [{ text: `   ${meta}`, style: "metadata" }] : []),
            ],
            headlineLevel: detail ? 1 : undefined,
          },
          ...(detail
            ? [
                {
                  text: detail,
                  margin: [0, 2, 0, 0] as [number, number, number, number],
                },
              ]
            : []),
        ],
      })),
    });
  }

  const layout: TDocumentDefinitions = {
    info: { title, subject: "Meeting brief", creator: "Larity" },
    pageSize: "A4",
    pageMargins: [54, 42, 54, 46],
    defaultStyle: { fontSize: 11, lineHeight: 1.16, color: "#172722" },
    styles: {
      eyebrow: {
        fontSize: 9,
        bold: true,
        characterSpacing: 1.25,
        color: "#286753",
      },
      title: { fontSize: 28, bold: true, margin: [0, 6, 0, 7] },
      heading: { fontSize: 14, bold: true, margin: [0, 8, 0, 4] },
      metadata: { fontSize: 9, color: "#53665E" },
    },
    footer: (page, count) => ({
      columns: [
        { text: "Larity", bold: true },
        { text: `${page} / ${count}`, alignment: "right" },
      ],
      style: "metadata",
      margin: [54, 15, 54, 0],
    }),
    pageBreakBefore: (node, next) =>
      node.headlineLevel === 1 && next.getFollowingNodesOnPage().length === 0,
    content,
  };
  pdfMake.addVirtualFileSystem(fonts);
  return pdfMake.createPdf(layout).getBuffer();
}
