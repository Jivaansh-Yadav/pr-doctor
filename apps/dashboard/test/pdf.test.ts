import { describe, expect, it } from "vitest";
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { mockReport } from "../src/mock.js";
import { buildReport } from "../src/model.js";
import { buildReportPdf, pdfFileName } from "../src/pdf/report.js";

const report = buildReport(mockReport("northwind/payments-api"));

/** pdf-lib cannot read text back, so decode the page content streams and pull the Tj strings. */
function decodeText(stream: string): string {
  const parts: string[] = [];
  for (const match of stream.matchAll(/<([0-9A-Fa-f\s]+)>\s*Tj/g)) {
    const hex = match[1]!.replace(/\s+/g, "");
    let out = "";
    for (let index = 0; index < hex.length; index += 2) out += String.fromCharCode(Number.parseInt(hex.slice(index, index + 2), 16));
    parts.push(out);
  }
  for (const match of stream.matchAll(/\(((?:\\.|[^\\()])*)\)\s*Tj/g)) parts.push(match[1]!);
  return parts.join("\n");
}

function pageTexts(doc: PDFDocument): string[] {
  return doc.getPages().map((page) => {
    const contents = page.node.Contents();
    const refs = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
    const streams = refs
      .map((ref) => doc.context.lookup(ref))
      .filter((object): object is PDFRawStream => object instanceof PDFRawStream);
    return streams
      .map((stream) => decodeText(new TextDecoder("latin1").decode(decodePDFRawStream(stream).decode())))
      .join("\n");
  });
}

describe("analysis PDF", () => {
  it("builds a real, multi-page document", async () => {
    const bytes = await buildReportPdf(report);

    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(4);
    expect(doc.getPageCount()).toBeLessThan(40);
    expect(doc.getTitle()).toContain("northwind/payments-api");
  });

  it("names the file after the repository and the day it was generated", () => {
    expect(pdfFileName(report)).toBe(`repo-doctor-northwind-payments-api-${report.generatedAt.slice(0, 10)}.pdf`);
  });

  it("carries every open finding and every prescription", async () => {
    const doc = await PDFDocument.load(await buildReportPdf(report));
    const all = pageTexts(doc).join("\n");

    expect(report.ledger.length).toBeGreaterThan(0);
    for (const finding of report.ledger) expect(all).toContain(finding.rule);
    for (const item of report.prescriptions) expect(all).toContain(item.rule);
    expect(all).toContain("PAGE 1 OF");
  });

  it("still emits a document when the estate is empty", async () => {
    const empty = buildReport({ ...mockReport("northwind/empty"), reviews: [] } as never);
    const doc = await PDFDocument.load(await buildReportPdf(empty));
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
  });
});
