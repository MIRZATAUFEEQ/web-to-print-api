declare module "svg-to-pdfkit" {
  import type PDFDocument from "pdfkit";

  export interface SvgToPdfOptions {
    width?: number;
    height?: number;
    preserveAspectRatio?: string;
    assumePt?: boolean;
    precision?: number;
  }

  function SVGtoPDF(
    doc: InstanceType<typeof PDFDocument>,
    svg: string,
    x: number,
    y: number,
    options?: SvgToPdfOptions
  ): void;

  export default SVGtoPDF;
}
