import { Injectable, UnsupportedMediaTypeException } from '@nestjs/common';
import { Document } from '@langchain/core/documents';
import mammoth from 'mammoth';
import pdf from 'pdf-parse';

export interface DocumentDescriptor {
  buffer: Buffer;
  mimeType: string;
  filename: string;
  metadata: Record<string, unknown>;
}

@Injectable()
export class DocumentLoaderService {
  async load(input: DocumentDescriptor): Promise<Document[]> {
    const metadata = { ...input.metadata, source: input.filename, mime_type: input.mimeType };
    if (['text/plain', 'text/markdown', 'text/x-markdown'].includes(input.mimeType) || /\.(txt|md)$/i.test(input.filename)) {
      return [new Document({ pageContent: input.buffer.toString('utf8'), metadata })];
    }
    if (input.mimeType === 'application/pdf' || /\.pdf$/i.test(input.filename)) {
      const result = await pdf(input.buffer);
      // The producer is carried through because it is usually the whole explanation when a PDF
      // yields no text: a virtual printer driver names itself here, and that is the difference
      // between "this needs OCR" and "this was exported the wrong way, do it again properly".
      const producer = (result.info as { Producer?: unknown } | undefined)?.Producer;
      return [new Document({
        pageContent: result.text,
        metadata: { ...metadata, pages: result.numpages, ...(typeof producer === 'string' && producer ? { producer } : {}) },
      })];
    }
    if (input.mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || /\.docx$/i.test(input.filename)) {
      const result = await mammoth.extractRawText({ buffer: input.buffer });
      return [new Document({ pageContent: result.value, metadata })];
    }
    throw new UnsupportedMediaTypeException(`Unsupported knowledge document type: ${input.mimeType}`);
  }
}
