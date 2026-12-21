/* ============================================================
   Block IR → 真 docx（OOXML）

   用 `docx` 包逐块生成 Word 原生元素（标题级别/表格/编号列表/底纹），
   不走 html-docx-js 那种「HTML 塞进 .doc 后缀」的伪 Word。

   docx 包体积大（~500KB）：必须 dynamic import，
   首屏不进包，第一次点导出才下载（见 vite manualChunks 注释）。
   ============================================================ */

import type { Block, InlineRun } from './core'
import type { FileChild, ParagraphChild } from 'docx'

/**
 * 把 Block IR 渲染成 docx Blob。
 * @param title 文档标题（进 Word 的大标题段）
 */
export async function blocksToDocxBlob(blocks: Block[], title: string): Promise<Blob> {
  const {
    Document,
    Packer,
    Paragraph,
    TextRun,
    HeadingLevel,
    Table,
    TableRow,
    TableCell,
    WidthType,
    ShadingType,
    BorderStyle,
    ExternalHyperlink,
    AlignmentType,
    LevelFormat,
  } = await import('docx')

  const CODE_FONT = 'Consolas'
  const CODE_FILL = 'F2F3F5'
  const QUOTE_FILL = 'FAFBFD'

  const runToText = (r: InlineRun) =>
    new TextRun({
      text: r.text,
      bold: r.bold,
      italics: r.italic,
      strike: r.strike,
      font: r.code ? CODE_FONT : undefined,
      shading: r.code ? { type: ShadingType.CLEAR, fill: CODE_FILL } : undefined,
    })

  /** InlineRun[] → docx children；带 link 的 run 包成超链接 */
  const runsToChildren = (runs: InlineRun[]): ParagraphChild[] => {
    const children: ParagraphChild[] = []
    for (const r of runs) {
      const tr = runToText(r)
      if (r.link) {
        children.push(
          new ExternalHyperlink({
            link: r.link,
            children: [
              new TextRun({
                text: r.text,
                bold: r.bold,
                italics: r.italic,
                strike: r.strike,
                style: 'Hyperlink',
              }),
            ],
          }),
        )
      } else {
        children.push(tr)
      }
    }
    return children
  }

  const blockToChildren = (b: Block): FileChild[] => {
    switch (b.kind) {
      case 'heading': {
        const level = ([
          HeadingLevel.HEADING_1,
          HeadingLevel.HEADING_2,
          HeadingLevel.HEADING_3,
          HeadingLevel.HEADING_4,
          HeadingLevel.HEADING_5,
          HeadingLevel.HEADING_6,
        ] as const)[Math.min(6, Math.max(1, b.level)) - 1]
        return [new Paragraph({ heading: level, children: runsToChildren(b.runs) })]
      }

      case 'para':
        return [new Paragraph({ children: runsToChildren(b.runs) })]

      case 'code': {
        const lines = b.text.split('\n')
        const out: FileChild[] = []
        if (b.lang) {
          out.push(
            new Paragraph({
              children: [new TextRun({ text: b.lang, italics: true, size: 18, color: '8A94A6' })],
              spacing: { before: 120, after: 0 },
            }),
          )
        }
        for (const line of lines) {
          out.push(
            new Paragraph({
              children: [new TextRun({ text: line || ' ', font: CODE_FONT, size: 20 })],
              shading: { type: ShadingType.CLEAR, fill: CODE_FILL },
              spacing: { before: 0, after: 0, line: 276 },
            }),
          )
        }
        out.push(new Paragraph({ children: [], spacing: { before: 0, after: 120 } }))
        return out
      }

      case 'list': {
        return b.items.map((item) =>
          new Paragraph({
            children: runsToChildren(item.runs),
            ...(b.ordered
              ? { numbering: { reference: 'md-ol', level: item.level } }
              : { bullet: { level: item.level } }),
            spacing: { after: 40 },
          }),
        )
      }

      case 'quote':
        return [
          new Paragraph({
            children: runsToChildren(b.runs),
            shading: { type: ShadingType.CLEAR, fill: QUOTE_FILL },
            border: {
              left: { style: BorderStyle.SINGLE, size: 12, color: '3B82F6', space: 8 },
            },
            indent: { left: 240 },
            spacing: { before: 80, after: 80 },
          }),
        ]

      case 'table': {
        const cellPara = (runs: InlineRun[], header: boolean) =>
          new Paragraph({ children: runs.map((r) => (header ? { ...r, bold: true } : r)).map(runToText) })
        const mkRow = (cells: InlineRun[][], header: boolean) =>
          new TableRow({
            tableHeader: header,
            children: cells.map(
              (c) =>
                new TableCell({
                  children: [cellPara(c, header)],
                  ...(header
                    ? { shading: { type: ShadingType.CLEAR, fill: 'E8EEF7' } }
                    : {}),
                }),
            ),
          })
        const rows = [mkRow(b.header, true), ...b.rows.map((r) => mkRow(r, false))]
        return [
          new Table({
            rows,
            width: { size: 100, type: WidthType.PERCENTAGE },
          }),
          new Paragraph({ children: [], spacing: { after: 120 } }),
        ]
      }

      case 'hr':
        return [
          new Paragraph({
            children: [],
            border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'B6C2D1' } },
            spacing: { after: 120 },
          }),
        ]

      case 'raw':
        return [
          new Paragraph({
            children: [new TextRun({ text: b.text, font: CODE_FONT, size: 18, color: '8A94A6' })],
          }),
        ]

      default:
        return []
    }
  }

  const children: FileChild[] = [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      children: [new TextRun({ text: title })],
      spacing: { after: 240 },
    }),
  ]
  for (const b of blocks) children.push(...blockToChildren(b))

  const doc = new Document({
    styles: {
      default: {
        document: { run: { font: 'Calibri', size: 22 } }, // 11pt
      },
    },
    numbering: {
      config: [
        {
          reference: 'md-ol',
          levels: [0, 1, 2, 3, 4].map((level) => ({
            level,
            format: LevelFormat.DECIMAL,
            text: `%${level + 1}.`,
            alignment: AlignmentType.START,
          })),
        },
      ],
    },
    sections: [{ properties: {}, children }],
  })

  return Packer.toBlob(doc)
}
