import { describe, expect, it, vi } from 'vitest';
import { Document } from '@langchain/core/documents';
import { KnowledgeService } from './knowledge.service';

/**
 * What an operator is told when a document yields no text.
 *
 * Four scanned PDFs were uploaded, all four failed, and the only thing recorded was "Document
 * extraction produced no chunks" — which appeared in the dashboard as the word FAILED and nothing
 * else. The file was not corrupt and nothing was broken: every page was a picture, and this
 * pipeline does no OCR. So the message has to say that, and say that retrying is pointless,
 * because the remedy is entirely upstream of the application.
 */
describe('knowledge extraction diagnosis', () => {
  const row = (overrides: Record<string, unknown> = {}) => ({
    id: 'doc-1', chatbot_id: 'bot-1', chatbot_code: 'INTEGRA_DEFAULT', status: 'ACTIVE',
    bucket: 'ai-rag', object_key: 'k', mime_type: 'application/pdf', original_filename: 'scan.pdf',
    title: 'Hasil scan', category: null, department: null, language: null, ...overrides,
  });

  const harness = (pages: Document[], overrides: Record<string, unknown> = {}) => {
    const stored = row(overrides);
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const database = {
      query: vi.fn(async (sql: string, values: unknown[] = []) => {
        statements.push({ sql, values });
        return { rows: sql.startsWith('SELECT') ? [stored] : [], rowCount: 0 };
      }),
      transaction: vi.fn(),
    };
    const minio = { get: vi.fn(async () => (async function* () { yield Buffer.from('%PDF-1.7'); })()) };
    const loader = { load: vi.fn().mockResolvedValue(pages) };
    const splitter = { split: vi.fn().mockResolvedValue([]) };
    const embedding = { embedDocuments: vi.fn() };
    const vectors = { deleteByDocument: vi.fn(), addVectors: vi.fn() };
    const service = new KnowledgeService(
      database as never, minio as never, loader as never, splitter as never,
      embedding as never, vectors as never, { add: vi.fn() } as never,
    );
    vi.spyOn((service as unknown as { logger: { error: () => void } }).logger, 'error').mockImplementation(() => {});
    const failure = () => statements.find((entry) => entry.sql.includes("processing_status='FAILED'"));
    return { service, statements, failure, embedding, splitter };
  };

  it('blames the print driver, not the scanner, when a virtual printer produced the file', async () => {
    // The real case: "[ITG-A] Lain Lain.pdf" had 3.4 MB of vector paths, no fonts and no images.
    // Sending its owner off to OCR it would be wrong advice — the source document was fine.
    const { service, failure, splitter, embedding } = harness([
      new Document({ pageContent: '', metadata: { producer: 'Microsoft: Print To PDF' } }),
    ]);

    await expect(service.process('doc-1')).rejects.toThrow(/print to PDF/i);

    const recorded = String(failure()!.values[1]);
    expect(recorded).toContain('Microsoft: Print To PDF');
    expect(recorded).toMatch(/jangan lewat menu Print/);
    expect(recorded).toMatch(/tidak akan menolong/);
    // And it must not send them scanning for a scanner that was never involved.
    expect(recorded).not.toMatch(/scan/i);
    // Nothing downstream is attempted, so no embedding bill for a file with no words in it.
    expect(splitter.split).not.toHaveBeenCalled();
    expect(embedding.embedDocuments).not.toHaveBeenCalled();
  });

  it('falls back to the scan explanation when nothing identifies the producer', async () => {
    const { service } = harness([new Document({ pageContent: '', metadata: {} })]);
    await expect(service.process('doc-1')).rejects.toThrow(/hasil scan/);
  });

  it('counts whitespace as nothing, since a page of blank lines carries no text either', async () => {
    const { service } = harness([new Document({ pageContent: '\n \n\t\n', metadata: { producer: 'Acrobat' } })]);
    await expect(service.process('doc-1')).rejects.toThrow(/tidak punya lapisan teks/);
  });

  it('does not blame a scanner for a file type that has no pages', async () => {
    // An empty .txt gets the plain explanation. Telling someone to OCR a text file would send them
    // looking for a problem that is not there.
    const { service } = harness(
      [new Document({ pageContent: '', metadata: {} })],
      { mime_type: 'text/plain', original_filename: 'kosong.txt' },
    );
    await expect(service.process('doc-1')).rejects.toThrow(/kosong\.txt.*Berkasnya kosong atau isinya bukan teks/s);
  });

  it('separates "no text at all" from "text that would not split"', async () => {
    const { service } = harness([new Document({ pageContent: 'Integra memproduksi plywood.', metadata: {} })]);
    // The splitter returning nothing from real text is a different problem and says so, rather
    // than sending someone off to OCR a file that was read perfectly well.
    await expect(service.process('doc-1')).rejects.toThrow(/Teks berhasil dibaca \(28 karakter\)/);
  });
});
