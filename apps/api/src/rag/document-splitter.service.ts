import { Injectable } from '@nestjs/common';
import type { Document } from '@langchain/core/documents';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';

@Injectable()
export class DocumentSplitterService {
  split(documents: Document[], options: { chunkSize?: number; chunkOverlap?: number } = {}) {
    const splitter = new RecursiveCharacterTextSplitter({
      chunkSize: options.chunkSize ?? 1000,
      chunkOverlap: options.chunkOverlap ?? 180,
      separators: ['\n\n', '\n', ' ', '.', ',', '\u200b', '\uff0c', '\u3001', '\uff0e', '\u3002', ''],
    });
    return splitter.splitDocuments(documents);
  }
}
